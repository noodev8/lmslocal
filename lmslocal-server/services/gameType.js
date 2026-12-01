/*
=======================================================================================================================================
services/gameType.js — which game a competition is, and which games a client can show
=======================================================================================================================================
Purpose: The one definition of competition.game_type for the server. Read docs/matchday.md first;
         this file implements its §3 (keeping the games apart) and §7 (clients).

Three things live here, and nowhere else:

  isLmsSql(alias)       - the SQL guard for every LMS-only query (emails above all). Composed like
                          notArchivedSql(), never written by hand.
  clientGameTypes(req)  - the games the calling client says it can show, from X-Game-Types.
  isLmsCompetition(ids) - the guard for LMS-only routes, from whichever id the route was given.

WHY GUARDS NAME THE GAME THEY ALLOW. Every guard here asks "is this LMS?", never "is this not
Matchday?". A third game is then kept out of LMS emails, LMS rules and the app by default, instead
of leaking into all of them until somebody remembers to add it to a list of exclusions.

WHY THE CLIENT HAS TO SAY. The Flutter app is live, has no forced-update gate, and no version of
it knows any game but LMS - so every version ever shipped stays in use, and none will be changed
for this. A client that sends nothing is therefore an LMS-only client, which is exactly what every
app in the wild is. The web sends the header from its axios client; a future app version opts in
the same way. The header also has to be in CORS allowedHeaders in server.js, or a browser's
preflight fails every request the web makes, not just this one.
=======================================================================================================================================
*/

const { query } = require('../database');

/*
Every game the server knows, with the name players see. The keys are the stored values of
competition.game_type and match its CHECK constraint; change the two together.

!! BEFORE ADDING A THIRD GAME - READ THIS (2026-12-01, Andreas) !!

The create gate below was written for exactly one optional game, and adding another the obvious
way will quietly take Matchday away from customers. Matchday is open to every organiser and must
stay open while a new game is hidden behind its own preview.

  - gamesUserCanCreate returns a two-way ternary: Matchday or nothing. Bolting a second game onto
    it (`newOpen ? ['lms','matchday','new'] : ['lms']`) makes Matchday depend on the NEW game's
    gate, and create-competition then refuses Matchday with FORBIDDEN for everyone outside it.
  - The web create wizard (lmslocal-web/src/app/competition/create/page.tsx) decides whether to
    ask "Which game?" from `can_create_games.includes('matchday')`, and draws its game buttons
    from a hard-coded ['lms', 'matchday'] rather than from can_create_games.
  - There is no test framework, so nothing would catch either mistake before a customer did.

Agreed then: do not patch it. Rebuild it when the new game starts - one gate per game in a table
(e.g. { matchday: null, newgame: [50] }, null = open to all) that gamesUserCanCreate reads, the
wizard drawing its options from can_create_games and asking whenever there is more than one, and
a script in scripts/ that prints who can create what, run before any deploy that touches a gate.
Matchday Party's host gate (PARTY_PREVIEW_HOST_IDS, services/mdParty.js) is separate and unaffected.
*/
const GAME_TYPES = {
  lms: 'Last Man Standing',
  matchday: 'Matchday'
};

/*
MATCHDAY IS IN PREVIEW (2026-11-22). Only these organisers may create one; everyone else creates
Last Man Standing exactly as before, and never sees the question. Enforced in create-competition
and reported to the web as user.can_create_games on get-user-dashboard, so the wizard hides its
"Which game?" step from anyone who could not use the answer.

LAUNCHING IS SETTING THIS TO null (everyone), not deleting the gate. It is in code rather than
.env because opening a game to every customer should be a reviewed commit with its own deploy,
not an edit on the VPS that leaves no trace - the same choice BOT_ORGANISER_IDS made.

What preview does NOT hide: competitions that already exist. A player invited into a test
Matchday competition plays it like anyone would; the gate is on creating one.

LAUNCHED 2026-12-01 (Andreas): null, so every organiser can create one. Still called a beta on the
public pages, but nothing here restricts it. The gate stays in place so it can be narrowed again
with a list of ids if the beta has to be pulled back.
*/
const MATCHDAY_PREVIEW_ORGANISER_IDS = null;

/**
 * The games this user may create a competition in. LMS always.
 *
 * @param {number} userId
 * @returns {string[]}
 */
function gamesUserCanCreate(userId) {
  const matchdayOpen = MATCHDAY_PREVIEW_ORGANISER_IDS === null
    || MATCHDAY_PREVIEW_ORGANISER_IDS.includes(userId);
  return matchdayOpen ? ['lms', 'matchday'] : ['lms'];
}

/** True until Matchday is launched to everyone. */
function matchdayInPreview() {
  return MATCHDAY_PREVIEW_ORGANISER_IDS !== null;
}

/*
LMS-ONLY. Compose into the WHERE clause of any query whose rules or words are Last Man Standing's:
every scoped email's candidate query, above all, since their copy talks about picks and lives.

  @param {string} comp - the caller's competition alias, e.g. 'c'
*/
const isLmsSql = (comp) => `${comp}.game_type = 'lms'`;

/*
MATCHDAY-ONLY. The same shape as isLmsSql, for the queries written in Matchday's words - the
Matchday half of the pick reminder (services/pickReminder.js) first. Names the game it allows, for
the same reason.

  @param {string} comp - the caller's competition alias, e.g. 'c'
*/
const isMatchdaySql = (comp) => `${comp}.game_type = 'matchday'`;

/*
The games this request's client can show. LMS is always included - every client renders it - so
the absent header, which is every app version in the wild, comes out as ['lms'] and nothing more.
Unknown names are dropped rather than trusted: the result is bound straight into SQL as an array.

  @param {object} req - the Express request
  @returns {string[]}
*/
function clientGameTypes(req) {
  const declared = String(req.get('X-Game-Types') || '')
    .split(',')
    .map(name => name.trim().toLowerCase())
    .filter(name => Object.prototype.hasOwnProperty.call(GAME_TYPES, name));

  return Array.from(new Set(['lms', ...declared]));
}

/*
Whether the competition behind a route's input is LMS. Routes are given a competition, a round or
a fixture depending on what they do, so this takes whichever it has and resolves it in one query.

Returns true when there is nothing to resolve - a missing id, or no such row. Those are the
route's own MISSING_FIELDS / NOT_FOUND cases with their own wording, and a refusal here would
answer them with the wrong code. This only ever says no to a competition that exists and is
another game.

  @param {{competitionId?: any, roundId?: any, fixtureId?: any}} ids
  @returns {Promise<boolean>}
*/
async function isLmsCompetition({ competitionId, roundId, fixtureId } = {}) {
  const asId = (value) => (Number.isInteger(parseInt(value)) ? parseInt(value) : null);
  const ids = [asId(competitionId), asId(roundId), asId(fixtureId)];

  if (ids.every(id => id === null)) {
    return true;
  }

  const result = await query(`
    SELECT c.game_type
    FROM competition c
    WHERE c.id = COALESCE(
      $1::integer,
      (SELECT r.competition_id FROM round r WHERE r.id = $2::integer),
      (SELECT f.competition_id FROM fixture f WHERE f.id = $3::integer)
    )
  `, ids);

  return result.rows.length === 0 || result.rows[0].game_type === 'lms';
}

/*
What an LMS-only route returns for another game's competition. FORBIDDEN because the caller is
authenticated and the competition exists - this route is simply not the one for it.
*/
const NOT_LMS_RESPONSE = {
  return_code: 'FORBIDDEN',
  message: 'This competition is not a Last Man Standing game'
};

module.exports = {
  GAME_TYPES,
  gamesUserCanCreate,
  matchdayInPreview,
  isLmsSql,
  isMatchdaySql,
  clientGameTypes,
  isLmsCompetition,
  NOT_LMS_RESPONSE
};
