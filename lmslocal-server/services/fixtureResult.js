/*
=======================================================================================================================================
services/fixtureResult.js — what a fixture's result is, and what it does to a pick
=======================================================================================================================================
Purpose: The values fixture.result can hold, and the one rule turning a result into a pick's
         outcome. Both processing paths (routes/organizer-process-results.js and
         routes/admin/push-results-to-competition.js) and the correction script read it from here,
         so the copies of the ruleset cannot disagree about a VOID match.

fixture.result is one of:
  - a team short code   the winner
  - 'DRAW'              a draw - every pick on it loses
  - 'VOID'              the match was not played (postponed, abandoned) after the round locked -
                        every pick on it WINS, whichever side was picked. Decided 2026-12-05
                        (Andreas): the player did nothing wrong and cannot re-pick a locked round,
                        so they go through and the team still counts as used. If that leaves one
                        player standing, they have won. docs/results-processing-logic.md, "A void
                        match". Matchday scores a VOID match 0 (docs/matchday.md §5.4).
  - NULL                not resulted yet

Called off before the lock, nothing is needed yet: a player who picked the match can still change
their pick, and one who leaves it goes through on the void once the round locks.

STAGED SCORES. fixture_load stores token scores, not outcomes (set-staged-result): 1-0, 0-1, 1-1.
A void is -1 v -1 - a score no real match can have. Chosen 2026-12-05 over a new column because a
void is expected perhaps once a season.
=======================================================================================================================================
*/

const VOID = 'VOID';
const DRAW = 'DRAW';
const VOID_SCORE = -1;

/**
 * The fixture.result a staged score pair stands for.
 * @param {string} homeShort
 * @param {string} awayShort
 * @param {number} homeScore
 * @param {number} awayScore
 * @returns {string} a team short code, 'DRAW' or 'VOID'
 */
function resultFromScores(homeShort, awayShort, homeScore, awayScore) {
  if (homeScore === VOID_SCORE && awayScore === VOID_SCORE) return VOID;
  if (homeScore > awayScore) return homeShort;
  if (awayScore > homeScore) return awayShort;
  return DRAW;
}

/**
 * A Last Man Standing pick's outcome against its fixture's result.
 * @param {string} pickedTeam - pick.team
 * @param {string} result - fixture.result, never null here
 * @returns {'WIN'|'LOSE'}
 */
function pickOutcome(pickedTeam, result) {
  if (result === VOID) return 'WIN';
  if (result === DRAW) return 'LOSE';
  return pickedTeam === result ? 'WIN' : 'LOSE';
}

module.exports = { VOID, DRAW, VOID_SCORE, resultFromScores, pickOutcome };
