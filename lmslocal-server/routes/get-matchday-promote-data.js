/*
=======================================================================================================================================
API Route: get-matchday-promote-data
=======================================================================================================================================
Method: POST
Purpose: Everything the Matchday Promote page needs to write its messages: the competition and its
         link, the round being predicted and its matches, who has predicted, the latest round with
         results (its best score and any matches still to play), the top of the table, and the
         winner or winners once the game is over. Matchday only - get-promote-data is LMS's,
         worded and counted for picks, lives and eliminations (docs/matchday.md §8.4).

         Totals and positions come from services/matchdayTable.js, the one place they are
         calculated, so a message quotes the table every player sees. Times are returned as ISO
         strings; the page formats them in UK time, as it does for the invitation.
=======================================================================================================================================
Request Payload:
{
  "competition_id": 290                     // integer, required
}

Success Response (ALWAYS HTTP 200):
{
  "return_code": "SUCCESS",
  "competition": {
    "id": 290,
    "name": "Predictor league",
    "status": "ACTIVE",                     // string, SETUP / ACTIVE / COMPLETE
    "invite_code": "94300",
    "join_url": "https://lmslocal.co.uk/join/94300",
    "game_url": "https://lmslocal.co.uk/game/290",
    "table_url": "https://lmslocal.co.uk/game/290/table",
    "total_players": 12,                    // integer, members
    "entry_fee": 5.00,                      // number or null
    "prize_structure": "Winner takes all",  // string or null
    "end_rule": "rounds",                   // string, 'rounds' ('points' on two old test rows)
    "end_value": 4                          // integer, the number of rounds
  },
  "current_round": {                        // the latest round, or null before there is one
    "round_number": 2,
    "lock_time": "2026-12-05T12:30:00.000Z",// ISO string or null
    "is_locked": false,
    "match_count": 10,
    "matches": [                            // in kickoff order
      { "home_team": "Arsenal", "away_team": "Everton", "kickoff_time": "2026-12-05T15:00:00.000Z" }
    ]
  },
  "prediction_stats": {                     // for current_round; zeros when there is none
    "players": 12,                          // integer, members
    "predicted": 9,                         // integer, members with at least one prediction
    "not_predicted": 3
  },
  "results_round": {                        // the latest round with any result in, or null
    "round_number": 1,
    "settled": true,                        // boolean, every match in it has been processed
    "best_points": 7,                       // integer or null (null when nobody has scored yet)
    "best_names": ["Jo", "Sam"],            // array, everyone on the best score
    "still_to_play": [                      // matches in that round with no result yet
      { "home_team": "Burnley", "away_team": "Leeds", "kickoff_time": "2026-12-08T20:00:00.000Z" }
    ]
  },
  "table": {
    "rounds_settled": 1,                    // integer
    "top": [                                // the first five rows, best first
      { "position": 1, "display_name": "Sam", "total": 7 }
    ]
  },
  "winners": {                              // only when status is COMPLETE, else null
    "names": ["Sam"],                       // array - more than one is a shared win
    "total": 21                             // integer, their points
  },
  "template_context": {
    "show_invitation": true,                // joining is open: no round yet, or round 1 not locked
    "show_reminder": true,                  // the latest round is open and has matches
    "show_results": false,                  // a round has results and the game is not over
    "show_final": false                     // the game is over
  }
}

Error Response (ALWAYS HTTP 200):
{
  "return_code": "ERROR_TYPE",
  "message": "Descriptive error message"
}
=======================================================================================================================================
Return Codes:
"SUCCESS"
"MISSING_FIELDS"            - competition_id not an integer
"COMPETITION_NOT_FOUND"     - No competition with that id
"FORBIDDEN"                 - Not a Matchday competition, or the caller is neither the organiser nor
                              a player given the promote permission (utils/permissions.js)
"UNAUTHORIZED"              - Missing or invalid token
"SERVER_ERROR"              - Database or unexpected error
=======================================================================================================================================
*/

const express = require('express');
const { query } = require('../database');
const { verifyToken } = require('../middleware/auth');
const { canManagePromote } = require('../utils/permissions');
const { logApiCall } = require('../utils/apiLogger');
const { getMatchdayTable } = require('../services/matchdayTable');
const router = express.Router();

// The same five the organiser's round report shows (services/organiserRound.js): enough to say
// who is in it, short enough for a WhatsApp message.
const TABLE_TOP = 5;

// The production host even in development, as get-promote-data does: these strings exist only to
// be pasted somewhere a player will open them.
const SITE = 'https://lmslocal.co.uk';

router.post('/', verifyToken, async (req, res) => {
  logApiCall('get-matchday-promote-data');

  try {
    const { competition_id } = req.body;
    const userId = req.user.id;

    if (!Number.isInteger(competition_id)) {
      return res.json({ return_code: 'MISSING_FIELDS', message: 'competition_id (integer) is required' });
    }

    const competitionResult = await query(`
      SELECT c.id, c.name, c.status, c.game_type, c.invite_code, c.entry_fee, c.prize_structure,
             c.end_rule, c.end_value,
             (SELECT COUNT(*) FROM competition_user cu WHERE cu.competition_id = c.id) AS total_players
      FROM competition c
      WHERE c.id = $1
    `, [competition_id]);

    if (competitionResult.rows.length === 0) {
      return res.json({ return_code: 'COMPETITION_NOT_FOUND', message: 'Competition not found' });
    }

    const competition = competitionResult.rows[0];

    if (competition.game_type !== 'matchday') {
      return res.json({ return_code: 'FORBIDDEN', message: 'This competition is not a Matchday game' });
    }

    const permission = await canManagePromote(userId, competition_id);
    if (!permission.authorized) {
      return res.json({ return_code: 'FORBIDDEN', message: 'You do not have permission to promote this competition' });
    }

    const totalPlayers = parseInt(competition.total_players, 10);

    /*
    Every round's match count and how many have been processed, newest first - the current round
    is the first row, and the results round is the first row with anything processed. One query
    for both rather than one per round.
    */
    const roundsResult = await query(`
      SELECT r.id, r.round_number, r.lock_time,
             COUNT(f.id)        AS match_count,
             COUNT(f.processed) AS processed_count
      FROM round r
      LEFT JOIN fixture f ON f.round_id = r.id
      WHERE r.competition_id = $1
      GROUP BY r.id
      ORDER BY r.round_number DESC
    `, [competition_id]);

    const latest = roundsResult.rows[0] || null;
    const resultsRow = roundsResult.rows.find(row => parseInt(row.processed_count, 10) > 0) || null;
    const roundIds = [latest, resultsRow].filter(Boolean).map(row => row.id);

    // The matches of the current round (for the reminder) and of the results round (for what is
    // still to play), together.
    const matchesResult = roundIds.length === 0 ? { rows: [] } : await query(`
      SELECT round_id, home_team, away_team, kickoff_time, processed
      FROM fixture
      WHERE round_id = ANY($1::integer[])
      ORDER BY kickoff_time ASC NULLS LAST, id ASC
    `, [roundIds]);

    let current_round = null;
    let prediction_stats = { players: totalPlayers, predicted: 0, not_predicted: totalPlayers };

    if (latest) {
      const lockTime = latest.lock_time ? new Date(latest.lock_time) : null;
      current_round = {
        round_number: latest.round_number,
        lock_time: latest.lock_time,
        is_locked: lockTime !== null && new Date() >= lockTime,
        match_count: parseInt(latest.match_count, 10),
        matches: matchesResult.rows
          .filter(match => match.round_id === latest.id)
          .map(({ home_team, away_team, kickoff_time }) => ({ home_team, away_team, kickoff_time }))
      };

      // "Predicted" is any prediction at all this round - the pick reminder's rule (§9.1): a
      // player who predicted some matches and left the rest has made a choice.
      const predictedResult = await query(`
        SELECT COUNT(DISTINCT p.user_id) AS predicted
        FROM prediction p
        INNER JOIN competition_user cu ON cu.competition_id = p.competition_id AND cu.user_id = p.user_id
        WHERE p.round_id = $1
      `, [latest.id]);
      const predicted = parseInt(predictedResult.rows[0].predicted, 10) || 0;
      prediction_stats = { players: totalPlayers, predicted, not_predicted: Math.max(0, totalPlayers - predicted) };
    }

    let results_round = null;
    if (resultsRow) {
      // The round's best score and everyone on it - the organiser report's query
      // (services/organiserRound.js), with the same names the table uses.
      const bestResult = await query(`
        WITH scores AS (
          SELECT COALESCE(cu.player_display_name, u.display_name, 'Player') AS display_name,
                 SUM(p.points) AS points
          FROM prediction p
          INNER JOIN competition_user cu ON cu.competition_id = p.competition_id AND cu.user_id = p.user_id
          INNER JOIN app_user u ON u.id = p.user_id
          WHERE p.round_id = $1 AND p.points IS NOT NULL
          GROUP BY cu.user_id, cu.player_display_name, u.display_name
        )
        SELECT points, ARRAY_AGG(display_name ORDER BY display_name) AS names
        FROM scores
        WHERE points = (SELECT MAX(points) FROM scores)
        GROUP BY points
      `, [resultsRow.id]);

      const best = bestResult.rows[0] || null;
      results_round = {
        round_number: resultsRow.round_number,
        settled: parseInt(resultsRow.processed_count, 10) === parseInt(resultsRow.match_count, 10),
        // A round where every prediction so far scored 0 still has a best score; null means no
        // prediction in it has been settled at all.
        best_points: best ? Number(best.points) : null,
        best_names: best ? best.names : [],
        still_to_play: matchesResult.rows
          .filter(match => match.round_id === resultsRow.id && match.processed === null)
          .map(({ home_team, away_team, kickoff_time }) => ({ home_team, away_team, kickoff_time }))
      };
    }

    const table = await getMatchdayTable(competition_id);
    const rows = table ? table.rows : [];
    const isComplete = String(competition.status).toUpperCase() === 'COMPLETE';

    // The outcome is the table (docs/matchday.md §4.2): position 1 wins, and a tie there is a
    // shared win naming every winner - which is why this is a list, and why winner_id is not used.
    const leaders = rows.filter(row => row.position === 1);
    const winners = isComplete && leaders.length > 0
      ? { names: leaders.map(row => row.display_name), total: leaders[0].total }
      : null;

    const joiningOpen = !current_round || (current_round.round_number === 1 && !current_round.is_locked);

    return res.json({
      return_code: 'SUCCESS',
      competition: {
        id: competition.id,
        name: competition.name,
        status: competition.status,
        invite_code: competition.invite_code,
        join_url: `${SITE}/join/${competition.invite_code}`,
        game_url: `${SITE}/game/${competition.id}`,
        table_url: `${SITE}/game/${competition.id}/table`,
        total_players: totalPlayers,
        entry_fee: competition.entry_fee === null ? null : Number(competition.entry_fee),
        prize_structure: competition.prize_structure,
        end_rule: competition.end_rule,
        end_value: competition.end_value
      },
      current_round,
      prediction_stats,
      results_round,
      table: {
        rounds_settled: table ? table.rounds_settled : 0,
        top: rows.slice(0, TABLE_TOP).map(({ position, display_name, total }) => ({ position, display_name, total }))
      },
      winners,
      template_context: {
        show_invitation: !isComplete && joiningOpen && !!competition.invite_code,
        show_reminder: !isComplete && !!current_round && !current_round.is_locked && current_round.match_count > 0,
        show_results: !isComplete && !!results_round,
        show_final: isComplete
      }
    });

  } catch (error) {
    console.error('get-matchday-promote-data error:', error);
    return res.json({ return_code: 'SERVER_ERROR', message: 'Internal server error' });
  }
});

module.exports = router;
