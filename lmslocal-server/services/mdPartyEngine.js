/*
=======================================================================================================================================
services/mdPartyEngine.js — the Matchday Party match engine
=======================================================================================================================================
Purpose: Plays Matchday Party's matches: picks the game's teams, draws each round's fixtures, plays
         the five warm-up rounds when a game starts, and plays each match when it kicks off.
         docs/matchday-party.md §4 is the contract; this file is the only place the engine lives.

PURE: no database, no clock, no Math.random. Everything comes in as arguments and the only source
of chance is the seeded generator, so the same seed always plays the same match (§4.5). That makes
a disputed result checkable and lets scripts/mdparty-engine-sim.js tune the engine without a game.

MADE-UP TEAMS, AND NOTHING HIDDEN (2026-11-30, replacing the real clubs and their hidden ratings):
  Every team has an ATTACK and a DEFENCE out of five - its character, the same every game - and its
  FORM: its last five results. All three are on the card, and they are all the engine uses, with home
  advantage. Before this, a club's rating was hidden and the W/D/L strip only recorded luck, so no
  amount of studying the card helped (a coin did as well as knowing the hidden ratings exactly).

THE MATCH, AS A PAPER GAME (§4.2):
  A match is 9 blocks of ten minutes. In each block both teams roll a number from 0 to 100; a roll
  inside the team's window is a goal, at a minute inside that block. Both can score in the same
  block, so a draw is simply level counts.

  A team's window = 11 + 2.5 x (its attack - the other team's defence), as a percentage, kept
  between 1 and 30. Attack and defence here include:
    - HOME: the home side gets +0.5 on both its attack and its defence.
    - FORM: +0.2 on both for every win in its last five, -0.2 for every defeat. Five wins in a row
      is a whole extra dot on each; five defeats cost one. Draws count nothing.
  So 5 attack against 1 defence is a 21% window (about 1.9 goals); 1 against 5 is 1%.

  Tuned 2026-11-30 with the twelve (scratch simulation, 20,000 three-round games): about 2.0 goals a
  match, home 42% / draw 28% / away 30%, the stronger side (attack + defence, home counted) wins 51%
  and loses 21%, much as the real-club engine did (49% / 22%). Against five computer players, with the
  scoring of docs/matchday-party.md §2 (3 a win, 1 a draw), a coin wins 8% of games, always going
  with more dots 50%, always going with the better form 42%, weighing everything perfectly 57%.

WARM-UP (§4.3): when a game starts, five rounds are played among its teams before round 1, which
nobody predicts or watches. They give every team a last five on the very first card, and form starts
doing its job from the first match.
=======================================================================================================================================
*/

const BLOCKS = 9;
const BASE_WINDOW = 11;   // % chance a block brings a goal, between an attack and a defence of the same
const STEP = 2.5;         // % per dot of attack over the other side's defence
const MIN_WINDOW = 1;
const MAX_WINDOW = 30;
const HOME_DOTS = 0.5;    // on the home side's attack and on its defence
const FORM_DOTS = 0.2;    // on attack and on defence, per win (minus per defeat) in the last five
const FORM_LENGTH = 5;
const WARMUP_ROUNDS = 5;
// Twelve teams a game: six matches a round, every team in each. With twelve made-up teams in the
// pool (2026-11-30) every game has all of them; pickTeams still copes with a bigger pool.
const TEAMS_PER_GAME = 12;

/**
 * Seeded random numbers in [0, 1). mulberry32: tiny, fast, and good enough for dice. Not for
 * anything secret - room codes and player tokens use crypto, not this.
 */
function seededRandom(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A team's last five, oldest first, as 'W' | 'D' | 'L', from results in the order they were played.
 * @param results [{ home_id, away_id, home_goals, away_goals }] in playing order
 */
function lastFive(results, teamId) {
  const marks = [];
  for (const r of results) {
    if (r.home_id !== teamId && r.away_id !== teamId) continue;
    const mine = r.home_id === teamId ? r.home_goals : r.away_goals;
    const theirs = r.home_id === teamId ? r.away_goals : r.home_goals;
    marks.push(mine > theirs ? 'W' : mine < theirs ? 'L' : 'D');
  }
  return marks.slice(-FORM_LENGTH);
}

/** Wins minus defeats in a last five: what form adds, in steps of FORM_DOTS. */
function formScore(form) {
  return form.filter((m) => m === 'W').length - form.filter((m) => m === 'L').length;
}

/** The chance (in %) that `attacking` scores in a block against `defending`. */
function windowFor(attacking, defending) {
  const raw = BASE_WINDOW + STEP * (attacking - defending);
  return Math.max(MIN_WINDOW, Math.min(MAX_WINDOW, raw));
}

/**
 * Both windows for a match.
 * @param home { attack, defence, form: ['W'|'D'|'L'] }
 * @param away the same
 */
function windows(home, away) {
  const h = HOME_DOTS + FORM_DOTS * formScore(home.form || []);
  const a = FORM_DOTS * formScore(away.form || []);
  return {
    home: windowFor(home.attack + h, away.defence + a),
    away: windowFor(away.attack + a, home.defence + h)
  };
}

/**
 * Play one match.
 * @returns {{ home_goals, away_goals, goals: { side: 'home'|'away', minute }[], home_window, away_window }}
 *          goals in minute order, for the reveal (§4.4); the windows are for checking, never shown.
 */
function playMatch(home, away, rand) {
  const w = windows(home, away);
  const goals = [];
  for (let block = 0; block < BLOCKS; block++) {
    for (const side of ['home', 'away']) {
      if (rand() * 100 < w[side]) {
        goals.push({ side, minute: block * 10 + 1 + Math.floor(rand() * 10) });
      }
    }
  }
  goals.sort((x, y) => x.minute - y.minute);
  return {
    home_goals: goals.filter((g) => g.side === 'home').length,
    away_goals: goals.filter((g) => g.side === 'away').length,
    goals,
    home_window: w.home,
    away_window: w.away
  };
}

/**
 * The teams' table from the results so far: points, then goal difference, then goals scored, then
 * name, so every team has exactly one position. Not shown in the game; kept for checking.
 */
function teamTable(teams, results) {
  const rows = new Map(teams.map((t) => [t.id, { id: t.id, name: t.name, played: 0, won: 0, drawn: 0, lost: 0, gf: 0, ga: 0 }]));
  for (const r of results) {
    const h = rows.get(r.home_id);
    const a = rows.get(r.away_id);
    if (!h || !a) continue;
    h.played++; a.played++;
    h.gf += r.home_goals; h.ga += r.away_goals;
    a.gf += r.away_goals; a.ga += r.home_goals;
    if (r.home_goals > r.away_goals) { h.won++; a.lost++; }
    else if (r.home_goals < r.away_goals) { a.won++; h.lost++; }
    else { h.drawn++; a.drawn++; }
  }
  return [...rows.values()]
    .map((row) => ({ ...row, gd: row.gf - row.ga, points: row.won * 3 + row.drawn }))
    .sort((x, y) => y.points - x.points || y.gd - x.gd || y.gf - x.gf || x.name.localeCompare(y.name))
    .map((row, i) => ({ ...row, position: i + 1 }));
}

/**
 * Pick a game's teams: TEAMS_PER_GAME of the pool at random, once, when the game starts (§2).
 * @returns the chosen teams, in pool order
 */
function pickTeams(teams, seed, count = TEAMS_PER_GAME) {
  if (count > teams.length || count % 2 !== 0) throw new Error('partyEngine: bad team count');
  const rand = seededRandom(seed);
  const order = [...teams];
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const chosen = new Set(order.slice(0, count));
  return teams.filter((t) => chosen.has(t));
}

/**
 * Draw a round's fixtures: every team once, paired at random, home side at random (§2). Done when
 * the round opens; the matches are then shown and played one at a time (§5).
 * @returns [{ home_id, away_id }]
 */
function drawFixtures(teams, seed) {
  if (teams.length % 2 !== 0) throw new Error('partyEngine: needs an even number of teams');
  const rand = seededRandom(seed);
  const order = [...teams];
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const fixtures = [];
  for (let i = 0; i < order.length; i += 2) fixtures.push({ home_id: order[i].id, away_id: order[i + 1].id });
  return fixtures;
}

/**
 * Play one fixture when it kicks off, and never before (§4.5), with its own seed.
 * @param teams    [{ id, attack, defence }]
 * @param fixture  { home_id, away_id }
 * @param results  every result before this match, in playing order (warm-up first), for the form
 */
function playFixture({ teams, fixture, results, seed }) {
  const byId = new Map(teams.map((t) => [t.id, t]));
  const side = (id) => ({ attack: byId.get(id).attack, defence: byId.get(id).defence, form: lastFive(results, id) });
  return { ...fixture, ...playMatch(side(fixture.home_id), side(fixture.away_id), seededRandom(seed)) };
}

/**
 * The warm-up (§4.3): WARMUP_ROUNDS rounds among the game's teams, each drawn and played like a real
 * round, form building as they go. One seed plays the lot.
 * @returns [{ round_number, fixtures: [{ home_id, away_id, home_goals, away_goals, goals, ... }] }]
 *          round_number runs from -(WARMUP_ROUNDS - 1) up to 0, so the warm-up sorts before round 1.
 */
function playWarmup(teams, seed) {
  const rand = seededRandom(seed);
  const results = [];
  const rounds = [];
  for (let r = 0; r < WARMUP_ROUNDS; r++) {
    const fixtures = drawFixtures(teams, Math.floor(rand() * 2 ** 32)).map((f) =>
      playFixture({ teams, fixture: f, results, seed: Math.floor(rand() * 2 ** 32) }));
    results.push(...fixtures);
    rounds.push({ round_number: r - (WARMUP_ROUNDS - 1), fixtures });
  }
  return rounds;
}

module.exports = {
  pickTeams,
  drawFixtures,
  playFixture,
  playWarmup,
  playMatch,
  windows,
  lastFive,
  formScore,
  teamTable,
  seededRandom,
  ENGINE: { BLOCKS, BASE_WINDOW, STEP, MIN_WINDOW, MAX_WINDOW, HOME_DOTS, FORM_DOTS, FORM_LENGTH, WARMUP_ROUNDS, TEAMS_PER_GAME }
};
