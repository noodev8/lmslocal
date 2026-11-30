/*
=======================================================================================================================================
services/mdParty.js — Matchday Party rooms: rules, auth and state
=======================================================================================================================================
Purpose: Everything the party routes share. docs/matchday-party.md is the contract; the engine that
         plays the matches is services/mdPartyEngine.js and is not repeated here.

NOT A COMPETITION. Nothing here reads or writes competition, round, fixture, pick or prediction,
and no competition route reads the mdparty_* tables (§1). That separation is the point: neither game
can break the other.

WHO IS WHO (§3, §7):
  - The HOST is a signed-in LMSLocal user (JWT). Host-only actions check mdparty_room.host_user_id.
    The host is also a player, with a player row of their own.
  - PLAYERS are not users. Joining issues a random token for that room only, stored as a SHA-256
    hash. It opens nothing outside the room.
  - The TV reads the room's state by its code alone and can do nothing else.

THE SCORING RULE for a party lives here and nowhere else (mirrored for the reveal in
lmslocal-web/src/lib/mdpartyReveal.ts, which must agree). Kept apart from services/matchdayScoring.js
so changing one game's scoring can never change the other's by accident (§1).

SINCE 2026-11-25, A GAME OF SIX (§2):
  - Every game has six players. A human takes a seat; any seat no human has taken when the host
    starts becomes a computer player (2026-11-29: until then the lobby shows it empty). A computer
    player plays like a person and is marked as a computer on every screen (2026-11-29; it was
    unmarked from 2026-11-25).
  - Every player must pick a winner in every match: no blanks.
  - YOUR TEAM WINS: 3 points, plus 1 for every player who picked the OTHER team (2026-11-30; it was
    the 1-per-player part alone, so a correct prediction the whole room shared scored nothing, which
    felt wrong). With four others: 4. On your own: 8. All six: 3. Bravery still pays.
  - A DRAW: 1 point to the side fewer players picked; nothing to the larger side or to an even split.
  - YOUR TEAM LOSES: 0.
  - THE BANKER, once a round: doubles what its pick scores. No penalty. Since 2026-11-30 it is
    switched on on the match itself as it is predicted, and goes on the round's last match by itself
    if it has not been used (mdparty_prediction.is_banker).
Replaced (same day): the flat 3 / 1 / 0, the brave-few and on-their-own bonuses, the banker's -3.

ONE MATCH AT A TIME (2026-11-30, §5): a round's six fixtures are drawn when it opens, then shown and
played one by one. A match takes predictions once the one before it has finished on screen, and
kicks off by itself when the last person has predicted it (or the host kicks off without them). It
is played at that moment and never earlier (mdparty_fixture.locked_at, play_seed).

ROOM STATES (§5): lobby -> open (the round's matches being predicted and played) -> revealing (its
last match has kicked off) -> (open ...) -> finished. 'table' is from an older flow. Every change
bumps mdparty_room.version, which is what lets a poll that is already up to date skip building the
state; the reveal itself runs on the clock, so it needs no change to the room.
=======================================================================================================================================
*/

const crypto = require('crypto');
const { transaction, query } = require('../database');
const { pickTeams, drawFixtures, playFixture, playWarmup, lastFive, teamTable, ENGINE } = require('./mdPartyEngine');

/*
How long one match takes on screen, from its kick-off: the countdown and the match itself. Mirrors
lmslocal-web/src/lib/mdpartyReveal.ts (PREROLL_MS + MATCH_MS), which must agree. The next match takes
predictions only once this has run, as every screen shows it then; a little early is allowed for
clocks that disagree.
*/
const REVEAL_MS = 3000 + 4500 + 5500 + 2000 + 5500 + 5500;
const REVEAL_EARLY_MS = 2000;

/*
IN PREVIEW (2026-11-24): only these users may host. Launching is setting this to null, in a commit of
its own - the same pattern as MATCHDAY_PREVIEW_ORGANISER_IDS in services/gameType.js. Joining a room
is never gated: a player only ever reaches one through a host who could create it.
*/
const PARTY_PREVIEW_HOST_IDS = [50];

const ROUND_OPTIONS = [2, 3, 4]; // 2026-11-27, with six-fixture rounds (§2); was 1, 2 or 3
// Six seats, always (2026-11-25): a human takes one, a bot fills any other at the start. The scoring
// counts players, so the game is always the same size.
const SEATS = 6;
const MAX_PLAYERS = SEATS;
// 1, so the host can play a game on their own (Andreas, 2026-11-24: play it alone first, to see
// how many points a game gives, before the TV and multiplayer are built).
const MIN_PLAYERS_TO_START = 1;
const NAME_MAX = 20;
const ROOM_LIFETIME_HOURS = 24;
// Ordinary names for the bots; every screen marks them as computer players (2026-11-29).
const BOT_NAMES = ['Nan', 'Grandad', 'Uncle Pete', 'Auntie Sue', 'Jack', 'Priya', 'Tom', 'Ellie', 'Mo', 'Hannah',
  'Leo', 'Dave', 'Sian', 'Raj', 'Megan', 'Ollie', 'Fran', 'Kofi', 'Beth', 'Sam'];

// No I, L, O or U, and no digits: nothing that reads as another character across a living room.
const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LENGTH = 5;

function canHostParty(userId) {
  return PARTY_PREVIEW_HOST_IDS === null || PARTY_PREVIEW_HOST_IDS.includes(userId);
}

function newRoomCode() {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_LETTERS[crypto.randomInt(CODE_LETTERS.length)];
  return code;
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function newPlayerToken() {
  const token = crypto.randomBytes(24).toString('base64url');
  return { token, hash: hashToken(token) };
}

function newSeed() {
  return crypto.randomInt(0, 2 ** 32);
}

/** A display name as typed, tidied; null if there is nothing usable left. */
function normaliseName(raw) {
  if (typeof raw !== 'string') return null;
  const name = raw.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
  return name.length > 0 ? name : null;
}

function normaliseCode(raw) {
  return typeof raw === 'string' ? raw.trim().toUpperCase() : '';
}

/** A live (unexpired) room by its code. Pass forUpdate inside a transaction that will change it. */
async function findRoom(db, code, { forUpdate = false } = {}) {
  const result = await db.query(
    `SELECT * FROM mdparty_room WHERE code = $1 AND expires_at > NOW() ${forUpdate ? 'FOR UPDATE' : ''}`,
    [normaliseCode(code)]
  );
  return result.rows[0] || null;
}

/** The player holding this token in this room, or null. Removed players hold nothing. */
async function findPlayer(db, roomId, token) {
  if (!token) return null;
  const result = await db.query(
    `SELECT id, display_name, is_host FROM mdparty_player
     WHERE room_id = $1 AND token_hash = $2 AND removed_at IS NULL`,
    [roomId, hashToken(token)]
  );
  return result.rows[0] || null;
}

async function bumpVersion(db, roomId) {
  await db.query('UPDATE mdparty_room SET version = version + 1 WHERE id = $1', [roomId]);
}

async function activeTeams(db) {
  const result = await db.query(
    `SELECT id, name, short_name, attack, defence, shirt_primary, shirt_secondary, shirt_pattern
     FROM mdparty_team WHERE is_active ORDER BY id`
  );
  return result.rows;
}

/**
 * The game's twelve (§2, §4.5). Seeded from the room's id, so every call for a room gives the
 * same twelve with no column to store them in, and the twelve are fixed before round 1 is drawn.
 */
async function gameTeams(db, room) {
  return pickTeams(await activeTeams(db), Math.imul(room.id, 2654435761) >>> 0);
}

/**
 * Open a round: draw its fixtures (§4.5, first step) and move the room to 'open'. The results do
 * not exist yet and will not until the round locks.
 */
async function openRound(db, room, roundNumber) {
  const teams = await gameTeams(db, room);
  const drawSeed = newSeed();
  const fixtures = drawFixtures(teams, drawSeed);

  const round = await db.query(
    `INSERT INTO mdparty_round (room_id, round_number, draw_seed) VALUES ($1, $2, $3) RETURNING id`,
    [room.id, roundNumber, drawSeed]
  );
  const roundId = round.rows[0].id;

  const values = [];
  const params = [];
  fixtures.forEach((f, i) => {
    params.push(roundId, i + 1, f.home_id, f.away_id);
    values.push(`($${params.length - 3}, $${params.length - 2}, $${params.length - 1}, $${params.length})`);
  });
  const inserted = (await db.query(
    `INSERT INTO mdparty_fixture (round_id, sort_order, home_team_id, away_team_id) VALUES ${values.join(', ')}
     RETURNING id, home_team_id, away_team_id`,
    params
  )).rows;

  // The bots' predictions for all six go in as the round opens, so the room waits only for its
  // people (§2). Nobody sees them until each match kicks off.
  await botsPredict(db, room.id, teams, inserted, await resultsSoFar(db, room.id));

  await db.query(
    `UPDATE mdparty_room SET state = 'open', current_round = $2, version = version + 1 WHERE id = $1`,
    [room.id, roundNumber]
  );
}

/**
 * Seat bots until the room has SEATS players (§2). Ordinary names, none clashing with anyone in the
 * room. Bots hold a token like anyone, never handed to anyone, so they need no special case in auth.
 */
async function fillSeatsWithBots(db, roomId) {
  const present = (await db.query(
    'SELECT LOWER(display_name) AS name FROM mdparty_player WHERE room_id = $1 AND removed_at IS NULL',
    [roomId]
  )).rows.map((r) => r.name);
  const free = SEATS - present.length;
  if (free <= 0) return;
  const names = BOT_NAMES.filter((n) => !present.includes(n.toLowerCase())).sort(() => Math.random() - 0.5).slice(0, free);
  for (const name of names) {
    await db.query(
      'INSERT INTO mdparty_player (room_id, display_name, token_hash, is_bot) VALUES ($1, $2, $3, TRUE)',
      [roomId, name, newPlayerToken().hash]
    );
  }
}

/**
 * The bots predict all six as a round opens (§2). Each reads the card as a person would, in its own
 * way: it leans towards the side with more dots (attack + defence, home counted as one), and takes
 * form into account by its own measure - not at all, half, or fully, fixed by its seat - so the crowd
 * is a mix of "goes by the dots" and "goes by the form" rather than five copies of one view
 * (2026-11-30: computers that all ignored form were too easy to beat by following it). Enough chance
 * in it that bots disagree and sometimes go with the underdog. Most bank the match they feel surest
 * of; the rest leave the banker to fall on the round's last match, as a person's does.
 */
async function botsPredict(db, roomId, teams, fixtures, results) {
  const bots = (await db.query(
    'SELECT id FROM mdparty_player WHERE room_id = $1 AND is_bot AND removed_at IS NULL ORDER BY id',
    [roomId]
  )).rows;
  if (bots.length === 0) return;
  const byId = new Map(teams.map((t) => [t.id, t]));
  const dots = (id) => byId.get(id).attack + byId.get(id).defence;
  const form = (id) => { const f = lastFive(results, id); return f.filter((m) => m === 'W').length - f.filter((m) => m === 'L').length; };
  const params = [];
  const values = [];
  for (const bot of bots) {
    const formWeight = [0, 0.5, 1][bot.id % 3];
    const picks = fixtures.map((f) => {
      const gap = dots(f.home_team_id) + 1 - dots(f.away_team_id)
        + formWeight * 2 * ENGINE.FORM_DOTS * (form(f.home_team_id) - form(f.away_team_id));
      const homeChance = 1 / (1 + Math.exp(-gap / 3));
      const home = Math.random() < homeChance;
      return { fixture_id: f.id, team_id: home ? f.home_team_id : f.away_team_id, sureness: Math.abs(homeChance - 0.5) };
    });
    const surest = [...picks].sort((a, b) => b.sureness - a.sureness)[0];
    const bankerId = Math.random() < 0.7 ? surest.fixture_id : picks[picks.length - 1].fixture_id;
    for (const p of picks) {
      params.push(p.fixture_id, bot.id, p.team_id, p.fixture_id === bankerId);
      values.push(`($${params.length - 3}, $${params.length - 2}, $${params.length - 1}, $${params.length})`);
    }
  }
  await db.query(`INSERT INTO mdparty_prediction (fixture_id, player_id, team_id, is_banker) VALUES ${values.join(', ')}`, params);
}

/** Every played fixture in the room so far, warm-up first, in the order played: the form reads it. */
async function resultsSoFar(db, roomId) {
  const result = await db.query(
    `SELECT f.home_team_id AS home_id, f.away_team_id AS away_id, f.home_goals, f.away_goals
     FROM mdparty_fixture f JOIN mdparty_round r ON r.id = f.round_id
     WHERE r.room_id = $1 AND f.home_goals IS NOT NULL
     ORDER BY r.round_number, f.sort_order`,
    [roomId]
  );
  return result.rows;
}

/**
 * The warm-up (§4.3): five rounds played among the game's teams when it starts, stored as rounds -4
 * to 0 with no predictions, so every team has a last five on the first card. Nobody watches them.
 */
async function playWarmupRounds(db, room) {
  const teams = await gameTeams(db, room);
  const seed = newSeed();
  for (const wr of playWarmup(teams, seed)) {
    const roundId = (await db.query(
      `INSERT INTO mdparty_round (room_id, round_number, draw_seed, play_seed, locked_at) VALUES ($1, $2, $3, $3, NOW()) RETURNING id`,
      [room.id, wr.round_number, seed]
    )).rows[0].id;
    const params = [];
    const values = wr.fixtures.map((f, i) => {
      params.push(roundId, i + 1, f.home_id, f.away_id, f.home_goals, f.away_goals, JSON.stringify(f.goals));
      const n = params.length;
      return `($${n - 6}, $${n - 5}, $${n - 4}, $${n - 3}, $${n - 2}, $${n - 1}, $${n}::jsonb, NOW())`;
    });
    await db.query(
      `INSERT INTO mdparty_fixture (round_id, sort_order, home_team_id, away_team_id, home_goals, away_goals, goals, locked_at)
       VALUES ${values.join(', ')}`,
      params
    );
  }
}

/**
 * The match being played or predicted now in the room's current round (§5): the first that has not
 * kicked off. `opensAt` is when it starts taking predictions - once the match before it has finished
 * on screen - or null for the round's first. `fixture` is null once all six have kicked off.
 */
async function currentMatch(db, room) {
  const fixtures = (await db.query(
    `SELECT f.id, f.sort_order, f.home_team_id, f.away_team_id, f.locked_at
     FROM mdparty_fixture f JOIN mdparty_round r ON r.id = f.round_id
     WHERE r.room_id = $1 AND r.round_number = $2 ORDER BY f.sort_order`,
    [room.id, room.current_round]
  )).rows;
  const index = fixtures.findIndex((f) => f.locked_at === null);
  if (index === -1) return { fixtures, index: fixtures.length, fixture: null, opensAt: null };
  const previous = fixtures[index - 1];
  return {
    fixtures,
    index,
    fixture: fixtures[index],
    opensAt: previous ? new Date(new Date(previous.locked_at).getTime() + REVEAL_MS) : null
  };
}

/** True once a match takes predictions: the one before it has finished on screen (§5). */
function matchIsOpen(match, now = new Date()) {
  return match.fixture !== null && (match.opensAt === null || now.getTime() >= match.opensAt.getTime() - REVEAL_EARLY_MS);
}

/** True when every player still in the room has predicted this match. */
async function everyoneChose(db, room, fixtureId) {
  const result = await db.query(
    `SELECT COUNT(*)::int AS waiting
     FROM mdparty_player p
     WHERE p.room_id = $1 AND p.removed_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM mdparty_prediction pr WHERE pr.player_id = p.id AND pr.fixture_id = $2)`,
    [room.id, fixtureId]
  );
  return result.rows[0].waiting === 0;
}

/**
 * Kick off one match and play it (§4.5): the result exists from this moment and not before. After
 * the round's last match the room moves to 'revealing'. The caller holds the room row FOR UPDATE and
 * has checked the match is the current one, so it is played once.
 */
async function kickOffMatch(db, room, fixture) {
  const teams = await gameTeams(db, room);
  const playSeed = newSeed();
  const played = playFixture({
    teams,
    fixture: { home_id: fixture.home_team_id, away_id: fixture.away_team_id },
    results: await resultsSoFar(db, room.id),
    seed: playSeed
  });
  await db.query(
    `UPDATE mdparty_fixture SET home_goals = $2, away_goals = $3, goals = $4::jsonb, play_seed = $5,
            home_rating = $6, away_rating = $7, locked_at = NOW()
     WHERE id = $1`,
    [fixture.id, played.home_goals, played.away_goals, JSON.stringify(played.goals), playSeed,
      Math.round(played.home_window), Math.round(played.away_window)]
  );
  const left = (await db.query(
    'SELECT COUNT(*)::int AS n FROM mdparty_fixture WHERE round_id = (SELECT round_id FROM mdparty_fixture WHERE id = $1) AND locked_at IS NULL',
    [fixture.id]
  )).rows[0].n;
  if (left === 0) {
    await db.query(
      `UPDATE mdparty_round SET locked_at = NOW(), play_seed = $2 WHERE id = (SELECT round_id FROM mdparty_fixture WHERE id = $1)`,
      [fixture.id, playSeed]
    );
    await db.query(`UPDATE mdparty_room SET state = 'revealing', version = version + 1 WHERE id = $1`, [room.id]);
  } else {
    await bumpVersion(db, room.id);
  }
}

// What a correct prediction scores before the bonus for the players who went the other way (§2).
const WIN_POINTS = 3;

/**
 * Points for one prediction on a played fixture (§2). `homeCount` / `awayCount` are how many players
 * in the room picked each side; `banker` doubles.
 */
function pointsFor(prediction, { banker = false, homeCount = 0, awayCount = 0 } = {}) {
  const { team_id: team, home_team_id: home, away_team_id: away, home_goals: hg, away_goals: ag } = prediction;
  const mine = team === home ? homeCount : awayCount;
  const theirs = team === home ? awayCount : homeCount;
  let points = 0;
  if (hg !== ag && team === (hg > ag ? home : away)) points = WIN_POINTS + theirs; // won: 3, plus one per player on the other side
  else if (hg === ag && mine < theirs) points = 1;                          // drew, in the smaller group
  return banker ? points * 2 : points;
}

/**
 * The players' table (§2): points, then winning predictions, then predictions made. Players level
 * on all three share a position. round_points is the current round's, for the reveal.
 */
function playersTable(players, predictions, currentRound, bankers = new Set()) {
  const rows = new Map(players.map((p) => [p.id, {
    player_id: p.id, name: p.display_name, points: 0, wins: 0, predictions_made: 0, round_points: 0
  }]));
  // How many players picked each side of each fixture, among the players still in the room.
  const sides = new Map();
  for (const pr of predictions) {
    if (!rows.has(pr.player_id)) continue;
    if (!sides.has(pr.fixture_id)) sides.set(pr.fixture_id, { home: [], away: [] });
    sides.get(pr.fixture_id)[pr.team_id === pr.home_team_id ? 'home' : 'away'].push(pr.player_id);
  }
  for (const pr of predictions) {
    const row = rows.get(pr.player_id);
    if (!row || pr.home_goals === null) continue;
    const fixtureSides = sides.get(pr.fixture_id);
    const pts = pointsFor(pr, {
      banker: bankers.has(`${pr.player_id}:${pr.fixture_id}`),
      homeCount: fixtureSides.home.length,
      awayCount: fixtureSides.away.length
    });
    row.points += pts;
    row.predictions_made += 1;
    const won = pr.home_goals !== pr.away_goals
      && pr.team_id === (pr.home_goals > pr.away_goals ? pr.home_team_id : pr.away_team_id);
    if (won) row.wins += 1;
    if (pr.round_number === currentRound) row.round_points += pts;
  }
  const sorted = [...rows.values()].sort((a, b) =>
    b.points - a.points || b.wins - a.wins || b.predictions_made - a.predictions_made || a.name.localeCompare(b.name));
  let position = 0;
  return sorted.map((row, i) => {
    const prev = sorted[i - 1];
    if (!prev || prev.points !== row.points || prev.wins !== row.wins || prev.predictions_made !== row.predictions_made) {
      position = i + 1;
    }
    return { ...row, position };
  });
}

/**
 * The teams' table for the TV (§4.3), from played fixtures. The engine orders every team (it needs
 * one position each for the bonus); here teams level on points, goal difference and goals scored
 * share a position, so the TV never ranks two identical records by their names.
 */
function sharedTeamTable(teams, results) {
  const table = teamTable(teams, results);
  let position = 0;
  return table.map((row, i) => {
    const prev = table[i - 1];
    if (!prev || prev.points !== row.points || prev.gd !== row.gd || prev.gf !== row.gf) position = i + 1;
    const team = teams.find((t) => t.id === row.id);
    return {
      team_id: row.id, name: row.name, short_name: team.short_name, position,
      played: row.played, won: row.won, drawn: row.drawn, lost: row.lost, gf: row.gf, ga: row.ga, gd: row.gd, points: row.points
    };
  });
}

/** W / D / L for each team from played fixtures before this round, oldest first, last five. */
function formByTeam(results) {
  const form = new Map();
  const add = (id, mark) => form.set(id, [...(form.get(id) || []), mark].slice(-5));
  for (const r of results) {
    if (r.home_goals > r.away_goals) { add(r.home_id, 'W'); add(r.away_id, 'L'); }
    else if (r.home_goals < r.away_goals) { add(r.home_id, 'L'); add(r.away_id, 'W'); }
    else { add(r.home_id, 'D'); add(r.away_id, 'D'); }
  }
  return form;
}

/** Per fixture, the ids of the players still in the room who predicted each side. */
function crowdFor(fixtures, predictions, players, bankers) {
  const inRoom = new Set(players.map((p) => p.id));
  return fixtures.map((f) => {
    const onFixture = predictions.filter((pr) => pr.fixture_id === f.id && inRoom.has(pr.player_id));
    const crowd = {
      fixture_id: f.id,
      home: onFixture.filter((pr) => pr.team_id === f.home_team_id).map((pr) => pr.player_id),
      away: onFixture.filter((pr) => pr.team_id === f.away_team_id).map((pr) => pr.player_id),
      // Whose banker this match is.
      bankers: onFixture.filter((pr) => bankers.has(`${pr.player_id}:${f.id}`)).map((pr) => pr.player_id)
    };
    return crowd;
  });
}

/**
 * The room as one screen should see it. `player` is the caller's player row, or null for the TV.
 * Results appear only for a round that has been played; nothing is ever sent before it exists, and
 * effective ratings are never sent at all (§2).
 */
async function buildState(db, room, player) {
  const [teams, playersRes, roundsRes, predictionsRes, clockRes, bankersRes] = await Promise.all([
    gameTeams(db, room),
    db.query(
      // submitted: has predicted the match now taking predictions (one match at a time, §5).
      `SELECT p.id, p.display_name, p.is_host, p.is_bot,
              EXISTS (SELECT 1 FROM mdparty_prediction pr
                      WHERE pr.player_id = p.id AND pr.fixture_id = (
                        SELECT f.id FROM mdparty_fixture f JOIN mdparty_round r ON r.id = f.round_id
                        WHERE r.room_id = p.room_id AND r.round_number = $2 AND f.locked_at IS NULL
                        ORDER BY f.sort_order LIMIT 1)) AS submitted
       FROM mdparty_player p WHERE p.room_id = $1 AND p.removed_at IS NULL ORDER BY p.joined_at, p.id`,
      [room.id, room.current_round]
    ),
    db.query(
      `SELECT r.round_number, r.locked_at, f.id, f.sort_order, f.home_team_id, f.away_team_id,
              f.home_goals, f.away_goals, f.goals, f.locked_at AS fixture_locked_at
       FROM mdparty_round r JOIN mdparty_fixture f ON f.round_id = r.id
       WHERE r.room_id = $1 ORDER BY r.round_number, f.sort_order`,
      [room.id]
    ),
    db.query(
      `SELECT pr.player_id, pr.fixture_id, pr.team_id, pr.is_banker, r.round_number,
              f.home_team_id, f.away_team_id, f.home_goals, f.away_goals
       FROM mdparty_prediction pr
       JOIN mdparty_fixture f ON f.id = pr.fixture_id
       JOIN mdparty_round r ON r.id = f.round_id
       WHERE r.room_id = $1`,
      [room.id]
    ),
    // The database's clock, the same one that stamped locked_at, so every screen can work out the
    // reveal's minute from one clock whatever its own says (§6).
    db.query('SELECT NOW() AS now'),
    // Each coupon's banker, if it had one.
    db.query(
      `SELECT s.player_id, s.banker_fixture_id, r.round_number
       FROM mdparty_submission s JOIN mdparty_round r ON r.id = s.round_id
       WHERE r.room_id = $1 AND s.banker_fixture_id IS NOT NULL`,
      [room.id]
    )
  ]);
  // A banker is on the prediction itself since 2026-11-30; rooms played before kept it on the coupon.
  const bankers = new Set(bankersRes.rows.map((b) => `${b.player_id}:${b.banker_fixture_id}`));
  for (const pr of predictionsRes.rows) if (pr.is_banker) bankers.add(`${pr.player_id}:${pr.fixture_id}`);

  const teamById = new Map(teams.map((t) => [t.id, t]));
  const allFixtures = roundsRes.rows;
  const played = allFixtures
    .filter((f) => f.home_goals !== null)
    .map((f) => ({ home_id: f.home_team_id, away_id: f.away_team_id, home_goals: f.home_goals, away_goals: f.away_goals, round_number: f.round_number }));

  // Form shown beside a fixture is the form going into it: earlier rounds only, the warm-up included
  // (rounds -4 to 0), so round 1 has a last five. Each team plays once a round, so it is the same
  // for every match of the round.
  const form = formByTeam(played.filter((r) => r.round_number < room.current_round));
  const teamView = (id) => {
    const t = teamById.get(id);
    return {
      id, name: t.name, short_name: t.short_name, form: form.get(id) || [],
      attack: t.attack, defence: t.defence,
      shirt: { primary: t.shirt_primary, secondary: t.shirt_secondary, pattern: t.shirt_pattern }
    };
  };

  let round = null;
  if (room.current_round > 0) {
    const fixtures = allFixtures.filter((f) => f.round_number === room.current_round);
    const kickedOff = fixtures.filter((f) => f.fixture_locked_at !== null);
    const myPredictions = {};
    let myBanker = null;
    if (player) {
      for (const pr of predictionsRes.rows) {
        if (pr.player_id !== player.id || pr.round_number !== room.current_round) continue;
        myPredictions[pr.fixture_id] = pr.team_id;
        if (bankers.has(`${player.id}:${pr.fixture_id}`)) myBanker = pr.fixture_id;
      }
    }
    round = {
      number: room.current_round,
      locked: fixtures.length > 0 && kickedOff.length === fixtures.length,
      // When the round's last match kicked off (null until then).
      locked_at: fixtures.length > 0 ? fixtures[0].locked_at : null,
      // The match taking predictions or about to: the first not kicked off (6 once all have).
      current_index: kickedOff.length,
      fixtures: fixtures.map((f) => ({
        id: f.id,
        home: teamView(f.home_team_id),
        away: teamView(f.away_team_id),
        // When this match kicked off. Every screen plays it from this moment, so the TV and the
        // phones show a goal together (§6).
        locked_at: f.fixture_locked_at,
        result: f.home_goals === null ? null : { home_goals: f.home_goals, away_goals: f.away_goals, goals: f.goals }
      })),
      my_predictions: myPredictions,
      // This player's banker this round, a fixture id or null.
      my_banker: myBanker,
      // Who predicted what, per match - only once that match has kicked off, never while it takes
      // predictions (as in Matchday, docs/matchday.md §8.6). Removed players are left out.
      crowd: crowdFor(kickedOff, predictionsRes.rows, playersRes.rows, bankers)
    };
  }

  const players = playersRes.rows;
  return {
    room: {
      code: room.code,
      state: room.state,
      rounds_total: room.rounds_total,
      current_round: room.current_round,
      version: room.version,
      ended_early: room.ended_early,
      // How many seats a game has, so the screens draw the seat board from the rule, not a copy.
      seats: SEATS
    },
    me: player ? { player_id: player.id, name: player.display_name, is_host: player.is_host } : null,
    players: players.map((p) => ({ id: p.id, name: p.display_name, is_host: p.is_host, is_bot: p.is_bot, submitted: p.submitted })),
    round,
    server_now: clockRes.rows[0].now,
    players_table: playersTable(players, predictionsRes.rows, room.current_round, bankers),
    teams_table: played.length > 0 ? sharedTeamTable(teams, played) : []
  };
}

/**
 * The shape of every host control: in one transaction, find the room FOR UPDATE, check the caller
 * hosts it and it is in a state the action allows, then run the action. Returns the response body.
 *
 * @param userId    from the JWT (req.user.id)
 * @param code      the room code from the body
 * @param allowed   the room states this action may run in
 * @param action    async (client, room) => optional extra fields for the response
 */
async function hostAction(userId, code, allowed, action) {
  if (!code) return { return_code: 'MISSING_FIELDS', message: 'code is required' };
  return transaction(async (client) => {
    const room = await findRoom(client, code, { forUpdate: true });
    if (!room) return { return_code: 'PARTY_NOT_FOUND', message: 'No game with that code' };
    if (room.host_user_id !== userId) return { return_code: 'FORBIDDEN', message: 'Only the host can do that' };
    if (!allowed.includes(room.state)) {
      return { return_code: 'INVALID_STATE', message: `Not possible while the game is ${room.state}` };
    }
    const extra = (await action(client, room)) || {};
    if (extra.return_code) return extra;
    const after = (await client.query('SELECT state, current_round, version FROM mdparty_room WHERE id = $1', [room.id])).rows[0];
    return { return_code: 'SUCCESS', room: after, ...extra };
  });
}

/**
 * Room counts for the admin tool, and the prune itself. One DELETE: every mdparty_ table below
 * mdparty_room cascades from it, so a room takes everything under it. mdparty_team is never
 * touched. Used by scripts/prune-mdparty-rooms.js (nightly) and /admin/prune-mdparty-rooms (a button).
 */
async function roomCounts() {
  const r = await query(
    `SELECT COUNT(*) FILTER (WHERE expires_at > NOW())::int AS live,
            COUNT(*) FILTER (WHERE expires_at > NOW() AND state <> 'finished')::int AS in_play,
            COUNT(*) FILTER (WHERE expires_at <= NOW())::int AS expired
     FROM mdparty_room`
  );
  return r.rows[0];
}

async function pruneExpiredRooms() {
  const result = await query('DELETE FROM mdparty_room WHERE expires_at <= NOW()');
  return result.rowCount;
}

module.exports = {
  PARTY_PREVIEW_HOST_IDS,
  ROUND_OPTIONS,
  MAX_PLAYERS,
  MIN_PLAYERS_TO_START,
  NAME_MAX,
  ROOM_LIFETIME_HOURS,
  canHostParty,
  newRoomCode,
  newPlayerToken,
  hashToken,
  normaliseName,
  normaliseCode,
  findRoom,
  findPlayer,
  bumpVersion,
  openRound,
  playWarmupRounds,
  currentMatch,
  matchIsOpen,
  everyoneChose,
  kickOffMatch,
  buildState,
  hostAction,
  roomCounts,
  pruneExpiredRooms,
  // Exported for scripts and checks.
  playersTable,
  sharedTeamTable,
  formByTeam,
  pointsFor,
  fillSeatsWithBots,
  SEATS
};
