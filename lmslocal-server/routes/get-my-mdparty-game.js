/*
=======================================================================================================================================
API Route: get-my-mdparty-game
=======================================================================================================================================
Method: GET
Purpose: The signed-in host's Matchday Party game still in play, if any, for the dashboard's "in progress" line
         (components/mdparty/PartyInProgress.tsx). Read only: it issues no player token (resume-mdparty-game does).
=======================================================================================================================================
Request Payload: none

Success Response (ALWAYS HTTP 200):
{
  "return_code": "SUCCESS",
  "game": {                            // null when the host has no game in play
    "code": "KXBRT",                   // string, the room code
    "state": "open",                   // string, lobby | open | revealing | table
    "current_round": 1,                // integer, 0 before Start
    "rounds_total": 2                  // integer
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
"UNAUTHORIZED"     - invalid or missing JWT token
"SERVER_ERROR"     - unexpected server error
=======================================================================================================================================
Business Logic:
- Added 2026-11-29: the dashboard line read only the game this browser remembers (mdparty_session), so a host
  on another browser, address or profile had no way back into a game in play. The room already records its
  host's account, so the account finds it.
- One live game per host (create-mdparty-room finishes the others); the newest is taken all the same.
=======================================================================================================================================
*/

const express = require('express');
const { query } = require('../database');
const { verifyToken } = require('../middleware/auth');
const { logApiCall } = require('../utils/apiLogger');
const router = express.Router();

router.get('/', verifyToken, async (req, res) => {
  logApiCall('get-my-mdparty-game');
  try {
    const result = await query(
      `SELECT code, state, current_round, rounds_total
       FROM mdparty_room
       WHERE host_user_id = $1 AND state <> 'finished' AND expires_at > NOW()
       ORDER BY created_at DESC
       LIMIT 1`,
      [req.user.id]
    );
    return res.json({ return_code: 'SUCCESS', game: result.rows[0] || null });
  } catch (error) {
    console.error('get-my-mdparty-game error:', error);
    return res.json({ return_code: 'SERVER_ERROR', message: 'Failed to find your game' });
  }
});

module.exports = router;
