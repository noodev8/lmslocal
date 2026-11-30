/*
=======================================================================================================================================
Script: mdparty-engine-sim.js   (Matchday Party engine — NO DATABASE, nothing written anywhere)
=======================================================================================================================================
Purpose: Tune the Matchday Party engine (services/mdPartyEngine.js, docs/matchday-party.md §4) without a
         game. Plays it thousands of times and reports what a room would feel: goals, draws, home and
         away, how often the stronger side wins, how often a game's story turns over.

The twelve teams below must match mdparty_team (db/migrations/2026-11-30-mdparty-made-up-teams.sql):
the database is what the game plays; this copy is only for tuning.

Usage (from lmslocal-server/):
    node scripts/mdparty-engine-sim.js                 the summary
    node scripts/mdparty-engine-sim.js game [rounds]   one whole game (default 3 rounds), warm-up first
    node scripts/mdparty-engine-sim.js game 3 --seed 42    the same game again
=======================================================================================================================================
*/

const { pickTeams, drawFixtures, playFixture, playWarmup, playMatch, teamTable, seededRandom, ENGINE } = require('../services/mdPartyEngine');

const TEAMS = [
  ['Thundermere', 5, 5], ['Kettle City', 5, 4], ['Rocketby', 5, 3], ['Ironbury', 3, 5], ['Biscuit Town', 4, 4],
  ['Grumbleton', 4, 3], ['Drizzleford', 3, 4], ['Wobbleton', 5, 1], ['Puddlecombe', 3, 3], ['Snoozeby', 2, 4],
  ['Fogbottom', 2, 3], ['Little Muddle', 2, 2]
].map(([name, attack, defence], i) => ({ id: i + 1, name, attack, defence }));

const pct = (n, of) => `${Math.round((100 * n) / of)}%`.padStart(4);
const dots = (t) => t.attack + t.defence;

function matchups() {
  const N = 100000;
  const rand = seededRandom(1);
  const t = (name, form = []) => ({ ...TEAMS.find((x) => x.name === name), form });
  const pairs = [
    ['Strongest v weakest, at home', t('Thundermere'), t('Little Muddle')],
    ['Weakest v strongest, at home', t('Little Muddle'), t('Thundermere')],
    ['All attack v all defence', t('Wobbleton'), t('Ironbury')],
    ['Evenly matched', t('Grumbleton'), t('Drizzleford')],
    ['Strongest on five defeats v weakest on five wins, away', t('Thundermere', ['L', 'L', 'L', 'L', 'L']), t('Little Muddle', ['W', 'W', 'W', 'W', 'W'])]
  ];
  console.log(`\nSingle matches, ${N.toLocaleString()} each                                       home  draw  away  goals`);
  for (const [label, h, a] of pairs) {
    let w = 0, d = 0, l = 0, g = 0;
    for (let i = 0; i < N; i++) {
      const m = playMatch(h, a, rand);
      g += m.home_goals + m.away_goals;
      if (m.home_goals > m.away_goals) w++; else if (m.home_goals === m.away_goals) d++; else l++;
    }
    console.log(`  ${`${label} (${h.name} v ${a.name})`.padEnd(78)}${pct(w, N)}  ${pct(d, N)}  ${pct(l, N)}  ${(g / N).toFixed(2)}`);
  }
}

function playGame(rounds, seed) {
  const rand = seededRandom(seed);
  const teams = pickTeams(TEAMS, Math.floor(rand() * 2 ** 32));
  const warmup = playWarmup(teams, Math.floor(rand() * 2 ** 32));
  const results = warmup.flatMap((r) => r.fixtures);
  const byRound = [];
  for (let r = 1; r <= rounds; r++) {
    const played = [];
    for (const f of drawFixtures(teams, Math.floor(rand() * 2 ** 32))) {
      played.push(playFixture({ teams, fixture: f, results, seed: Math.floor(rand() * 2 ** 32) }));
    }
    results.push(...played);
    byRound.push(played);
  }
  return { teams, warmup, byRound };
}

function summary() {
  matchups();
  const GAMES = 20000;
  console.log(`\n${GAMES.toLocaleString()} games of each length (the warm-up counts for form, not for the table)`);
  console.log('  rounds  goals/match  home  draw  away  stronger wins  upsets | strongest bottom half  weakest top half');
  for (const rounds of [2, 3, 4]) {
    let m = 0, goals = 0, hw = 0, dr = 0, fav = 0, ups = 0, bestBottom = 0, worstTop = 0;
    for (let g = 0; g < GAMES; g++) {
      const { teams, byRound } = playGame(rounds, g + 1);
      const played = byRound.flat();
      for (const f of played) {
        m++; goals += f.home_goals + f.away_goals;
        const h = TEAMS[f.home_id - 1], a = TEAMS[f.away_id - 1];
        const r = Math.sign(f.home_goals - f.away_goals);
        if (r > 0) hw++; else if (r === 0) dr++;
        const favHome = dots(h) + 1 >= dots(a);
        if (r === (favHome ? 1 : -1)) fav++;
        if (r === (favHome ? -1 : 1)) ups++;
      }
      const table = teamTable(teams, played);
      const byDots = [...teams].sort((x, y) => dots(y) - dots(x));
      const pos = (id) => table.find((t) => t.id === id).position;
      if (pos(byDots[0].id) > teams.length / 2) bestBottom++;
      if (pos(byDots[byDots.length - 1].id) <= teams.length / 2) worstTop++;
    }
    console.log(`  ${String(rounds).padStart(6)}  ${(goals / m).toFixed(2).padStart(11)}  ${pct(hw, m)}  ${pct(dr, m)}  ${pct(m - hw - dr, m)}  ${pct(fav, m).padStart(13)}  ${pct(ups, m).padStart(6)} | ${pct(bestBottom, GAMES).padStart(21)}  ${pct(worstTop, GAMES).padStart(16)}`);
  }
  console.log(`\nEngine: ${JSON.stringify(ENGINE)}`);
}

function oneGame(rounds, seed) {
  const name = (id) => TEAMS[id - 1].name.toUpperCase();
  const { teams, warmup, byRound } = playGame(rounds, seed);
  const all = [...warmup.map((w) => w.fixtures), ...byRound];
  all.forEach((fixtures, i) => {
    console.log(`\n${i < warmup.length ? `WARM-UP ${i + 1}` : `ROUND ${i - warmup.length + 1}`}`);
    for (const f of fixtures) {
      const scorers = f.goals.map((g) => `${g.side === 'home' ? 'H' : 'A'}${g.minute}'`).join(' ');
      console.log(`  ${name(f.home_id).padStart(14)} ${f.home_goals}  ${f.away_goals} ${name(f.away_id).padEnd(14)} (windows ${f.home_window.toFixed(1)} v ${f.away_window.toFixed(1)})  ${scorers}`);
    }
  });
  console.log('\nTABLE (the game only)');
  for (const t of teamTable(teams, byRound.flat())) {
    console.log(`  ${String(t.position).padStart(2)} ${t.name.padEnd(14)} P${t.played} W${t.won} D${t.drawn} L${t.lost}  GD ${String(t.gd).padStart(3)}  ${t.points} pts`);
  }
  console.log(`\nseed ${seed}`);
}

const [mode, roundsArg] = process.argv.slice(2);
if (mode === 'game') {
  const seedAt = process.argv.indexOf('--seed');
  const seed = seedAt > -1 ? Number(process.argv[seedAt + 1]) : Math.floor(Math.random() * 1e6);
  oneGame(Number(roundsArg) > 0 ? Number(roundsArg) : 3, seed);
} else {
  summary();
}
