/*
=======================================================================================================================================
API Route: get-admin-competitions
=======================================================================================================================================
Method: GET
Purpose: List every competition on the platform for the lmslocal-admin dashboard drill-down,
         with organiser, player count, and activity so an admin can spot what needs attention
         without querying the database directly.
=======================================================================================================================================
Request Payload:
  None (GET). Optional query string:
    ?status=active|setup|complete   - filter to one status (case-insensitive). Omit for all.

Success Response (ALWAYS HTTP 200):
{
  "return_code": "SUCCESS",
  "competitions": [
    {
      "id": 12,                                  // integer
      "name": "Friday Night LMS",                // string
      "status": "active",                        // string, lowercased
      "organiser_id": 1003,                      // integer, may be null if organiser account was removed
      "organiser_name": "Paul Lavelle",          // string, may be null
      "organiser_email": "landlord@pub.com",     // string, may be null if organiser account was removed
      "organiser_competitions": 2,               // integer, competitions this organiser has started
      "organiser_lifetime_spend": 80,            // number, total paid across all credit purchases (0 if never paid)
      "organiser_credit": 19,                    // integer, current credit balance
      "player_count": 24,                        // integer, rows in competition_user
      "still_in_count": 18,                      // integer, of which not yet eliminated
      "bot_count": 4,                            // integer, of which are bots
      "bots_allowed": true,                      // boolean, organiser may use bots - see services/botPool.js
      "created_at": "2026-01-04T12:00:00.000Z",  // string, ISO datetime
      "start_date": "2026-08-28T19:00:00.000Z", // string or null, Round 1 lock time - null if no round yet
      "last_activity": "2026-08-01T09:00:00.000Z",// string, latest pick or join, falls back to created_at
      "fixture_service": true,                   // boolean, opted into the automated fixture service
      "game_type": "lms",                        // string, 'lms' or 'matchday' - for matchday, picks_made counts players with any prediction
      "team_list_id": 1,                         // integer, which staged fixtures it receives
      "team_list_name": "English Premier League 2026-27", // string, may be null if the list was removed
      "real_player_count": 23,                   // integer, members who are neither the organiser nor a bot
      "pick_count": 41,                          // integer, picks ever made across every round
      "quiet_days": 3,                           // integer, whole days since last_activity - shown, never acted on
      "is_archived": false,                      // boolean, an admin archived it - the screen counts by this
      "archived_at": null,                       // string or null, ISO datetime the archive decision was made
      "active_since_archived": false,            // boolean, archived AND something happened after - see Data Notes
      "current_round": {                         // null when the competition has no round yet
        "round_id": 554,                         // integer
        "round_number": 3,                       // integer
        "lock_time": "2026-09-04T19:00:00.000Z", // string, ISO datetime
        "is_locked": false,                      // boolean, lock_time has passed
        "players_due": 4,                        // integer, members still in, who each owe a pick
        "picks_made": 3,                         // integer, of those, who have picked
        "picks_outstanding": 1,                  // integer, players_due - picks_made
        "bots_outstanding": 0,                   // integer, of those outstanding, how many are bots
        "real_outstanding": 1                    // integer, outstanding that are actual people
      }
    }
  ],
  "generated_at": "2026-08-02T14:00:00.000Z"
}

Error Response (ALWAYS HTTP 200):
{
  "return_code": "ERROR_TYPE",
  "message": "Descriptive error message"
}
=======================================================================================================================================
Return Codes:
"SUCCESS"
"UNAUTHORIZED"              - Missing, invalid, expired, or non-admin token
"TOKEN_EXPIRED"             - Admin session has expired
"SERVER_ERROR"              - Database error or unexpected server failure
=======================================================================================================================================
Data Notes:
- competition.status is uppercase ('SETUP', 'ACTIVE', 'COMPLETE'). It used to be mixed; the data
  was normalised on 2026-08-04. The filter and the returned field still lowercase it, which is
  harmless and keeps this screen's API contract unchanged.
- "last_activity" is the most recent thing a PERSON did inside this competition: the latest of its
  picks, its joins, and its own created_at. It was picks alone, which showed a competition in
  SETUP as untouched since the day it was made however many people had joined since - comp 173
  read "29 June" on a day somebody joined it.
  Rounds being created counted until 2026-09-01 and no longer do: a fixture push creates a round,
  so a push stamped every competition it touched, and one morning's batch moved fourteen of them
  to "today" when four had had no player activity for a week - and quiet_days, which is read off
  this, is exactly the column an admin scans to decide what to archive. Defined once in
  services/competitionEngagement.js, which is where the reasoning lives, because get-admin-stats
  and get-admin-organisers show the same figure.
  It is deliberately NOT the latest app_user.last_active_at across its members. That is a fact
  about a person, and a person carries it into every competition they are in: a COMPLETE
  competition whose organiser was on the site today working on a different one would read as
  active today. "Last seen" per person is the organisers screen's column, and belongs there.
- "fixture_service" is the flag every push reads. The fixtures screen filters this list by it to
  show which competitions a push will actually reach, and the opt-in toggle writes it through
  /admin/set-fixture-service.
- "is_archived" is competition.archived_at being set, and nothing else. Until 2026-09-04 it was
  "is_stalled", a DERIVED verdict - no real players or no picks, quiet 7 days - which this route
  computed in JS because the rule could not be expressed in SQL without a second copy of it. An
  admin now presses Archive and that is the whole rule. The facts the old rule turned on are still
  returned - real_player_count, pick_count, quiet_days - because spotting what to archive is the
  job they now do on their own, as columns rather than as a verdict.
- "active_since_archived" is an archived competition in which something has happened since the
  archive was pressed: a pick, a prediction, a join, a round created, or a reset (reset-competition
  restamps created_at). Archived means no email at all, so a competition in this state is being
  played in silence - no pick reminders, no results. Added 2026-12-02, after two finished, archived
  competitions were reset by their organiser and played on for weeks with every email suppressed.
  DERIVE TO INFORM, NEVER TO DECIDE: it lights the row up and nothing more. Un-archiving is still
  the admin's button; reset deliberately does not touch archived_at. It is lastActivitySql plus
  rounds - rounds are excluded from last_activity on purpose (a push is not a person), but a
  pushed round into an archived competition is exactly what this flag is for.
- "current_round" is how far through the round in progress this competition is - the number the
  screen shows as "3/4" and the reason the stats screen exists. Defined once in
  services/pickProgress.js and shared with /admin/get-competition-stats, so a row and the screen
  behind it cannot show different fractions. Note "pick_count" above is a different thing
  entirely: every pick ever made, shown so a competition nobody has ever played is obvious at a
  glance.
- Paid status comes from "organiser_lifetime_spend" (SUM over credit_purchases), NOT from
  app_user.paid_credit. paid_credit is a current balance that can be granted without any money
  changing hands, so a badge driven off it would call non-paying accounts customers. Credit is
  still returned separately as "organiser_credit" because a paying organiser at zero balance is
  worth spotting.
=======================================================================================================================================
*/

const express = require('express');
const { query } = require('../../database');
const { logApiCall } = require('../../utils/apiLogger');
const { verifyAdminToken } = require('../../middleware/admin-auth');
const { BOT_EMAIL_LIKE, BOT_ORGANISER_IDS } = require('../../services/botPool');
const {
  realPlayerCountSql,
  pickCountSql,
  lastActivitySql,
  quietDays
} = require('../../services/competitionEngagement');
const {
  currentRoundProgressLateral,
  describePickProgress
} = require('../../services/pickProgress');
const router = express.Router();

const VALID_STATUSES = ['setup', 'active', 'complete'];

router.get('/', verifyAdminToken, async (req, res) => {
  logApiCall('get-admin-competitions');

  try {
    const statusFilter = typeof req.query.status === 'string'
      ? req.query.status.toLowerCase()
      : null;

    if (statusFilter && !VALID_STATUSES.includes(statusFilter)) {
      return res.json({
        return_code: 'VALIDATION_ERROR',
        message: `status must be one of: ${VALID_STATUSES.join(', ')}`
      });
    }

    // One query - organiser via LEFT JOIN (organiser account may have been removed), player
    // count via a scalar subselect, last activity via a scalar subselect over pick/round.
    // The organiser subselects repeat per competition, but the whole table is a few dozen rows
    // and the alternative is a second round trip to assemble the same thing client-side.
    const competitionsQuery = `
      SELECT
        c.id,
        c.name,
        LOWER(c.status)                                                       AS status,
        u.id                                                                  AS organiser_id,
        u.display_name                                                        AS organiser_name,
        u.email                                                               AS organiser_email,
        u.paid_credit                                                         AS organiser_credit,
        (SELECT COUNT(*) FROM competition oc WHERE oc.organiser_id = u.id)    AS organiser_competitions,
        (SELECT COALESCE(SUM(cp.paid_amount), 0)
           FROM credit_purchases cp
          WHERE cp.user_id = u.id)                                            AS organiser_lifetime_spend,
        (SELECT COUNT(*) FROM competition_user cu WHERE cu.competition_id = c.id) AS player_count,
        -- Memberships not yet eliminated. competition_user.status is only ever 'active' or
        -- 'out', so this is simply "still in" - it is NOT the "active players" the people cards
        -- above the list count, which mean a member of a live competition whether or not they
        -- have been knocked out.
        (SELECT COUNT(*)
           FROM competition_user cu
          WHERE cu.competition_id = c.id
            AND cu.status = 'active')                                         AS still_in_count,
        (SELECT COUNT(*)
           FROM competition_user cu
           JOIN app_user bu ON bu.id = cu.user_id
          WHERE cu.competition_id = c.id
            AND bu.email LIKE $2)                                             AS bot_count,
        -- How much has actually happened here. Nothing branches on these any more; they are the
        -- signal an admin reads before deciding whether to archive, which is why they are still
        -- worth the subselects.
        ${realPlayerCountSql('c', '$2')}                                       AS real_player_count,
        ${pickCountSql('c')}                                                   AS pick_count,
        c.archived_at,
        c.created_at,
        -- Round 1's lock time is the competition's start: the moment picks close and it is
        -- under way. Only meaningful while status is 'setup' - once it has started, the date
        -- is in the past and last_activity is the more useful column - so the screen shows it
        -- for setup rows only. NULL for a competition with no round yet, which is every
        -- manual competition still waiting on its organiser to press Ready.
        (SELECT r.lock_time
           FROM round r
          WHERE r.competition_id = c.id
            AND r.round_number = 1)                                           AS start_date,
        -- Things PEOPLE did in this competition - picks and joins, never a round we pushed into
        -- it. Defined once in services/competitionEngagement.js, because it also drives
        -- quiet_days and the two other admin routes read it.
        ${lastActivitySql('c')}                                               AS last_activity,
        (c.archived_at IS NOT NULL AND GREATEST(
           ${lastActivitySql('c')},
           (SELECT MAX(r.created_at) FROM round r WHERE r.competition_id = c.id)
         ) > c.archived_at)                                                   AS active_since_archived,
        COALESCE(c.fixture_service, false)                                    AS fixture_service,
        c.game_type,
        c.team_list_id,
        tl.name                                                               AS team_list_name,
        -- The current round and how many of its picks are in. Shared with the per-competition
        -- stats screen (services/pickProgress.js) so the fraction on a row and the fraction on
        -- the screen behind it cannot disagree.
        pick_progress.*
      FROM competition c
      LEFT JOIN app_user u ON u.id = c.organiser_id
      LEFT JOIN team_list tl ON tl.id = c.team_list_id
      ${currentRoundProgressLateral('c', '$2')}
      WHERE ($1::text IS NULL OR LOWER(c.status) = $1)
      ORDER BY last_activity DESC
    `;

    const result = await query(competitionsQuery, [statusFilter, BOT_EMAIL_LIKE]);

    const competitions = result.rows.map((row) => {
      return {
        id: row.id,
        name: row.name,
        status: row.status,
        organiser_id: row.organiser_id,
        organiser_name: row.organiser_name,
        organiser_email: row.organiser_email,
        organiser_competitions: parseInt(row.organiser_competitions, 10) || 0,
        // NUMERIC comes back as a string from pg; the UI formats it as currency.
        organiser_lifetime_spend: parseFloat(row.organiser_lifetime_spend) || 0,
        organiser_credit: parseInt(row.organiser_credit, 10) || 0,
        player_count: parseInt(row.player_count, 10) || 0,
        still_in_count: parseInt(row.still_in_count, 10) || 0,
        real_player_count: parseInt(row.real_player_count, 10) || 0,
        pick_count: parseInt(row.pick_count, 10) || 0,
        bot_count: parseInt(row.bot_count, 10) || 0,
        // Whether the Bots screen would accept this competition at all, so the list can link
        // to it rather than offering a page that will refuse.
        bots_allowed: BOT_ORGANISER_IDS.includes(row.organiser_id),
        created_at: row.created_at,
        start_date: row.start_date,
        last_activity: row.last_activity,
        fixture_service: row.fixture_service === true,
        game_type: row.game_type || 'lms',
        team_list_id: row.team_list_id,
        team_list_name: row.team_list_name,
        archived_at: row.archived_at,
        is_archived: row.archived_at !== null,
        active_since_archived: row.active_since_archived === true,
        quiet_days: quietDays(row.last_activity),
        ...describePickProgress(row)
      };
    });

    return res.json({
      return_code: 'SUCCESS',
      competitions,
      generated_at: new Date().toISOString()
    });

  } catch (error) {
    console.error('get-admin-competitions error:', error.message);
    return res.json({
      return_code: 'SERVER_ERROR',
      message: 'Could not load competitions'
    });
  }
});

module.exports = router;
