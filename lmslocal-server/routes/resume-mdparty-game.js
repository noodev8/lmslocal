/*
=======================================================================================================================================
API Route: resume-mdparty-game
=======================================================================================================================================
Method: POST
Purpose: Puts the signed-in host back into their Matchday Party game in play on this device, by issuing their seat
         a new player token. Used by the dashboard's "Back to the game" when this browser does not hold the game.
=======================================================================================================================================
Request Payload:
{
  "code": "KXBRT"                      // string, required - the room code from get-my-mdparty-game
}

Success Response (ALWAYS HTTP 200):
{
  "return_code": "SUCCESS",
  "code": "KXBRT",                     // string, the room code
  "player_token": "Zq3...",            // string, the host's new player token; keep it on this device
  "player_id": 41                      // integer, the host's player row
}

Error Response (ALWAYS HTTP 200):
{
  "return_code": "ERROR_TYPE",
  "message": "Descriptive error message"
}
=======================================================================================================================================
Return Codes:
"SUCCESS"
"MISSING_FIELDS"    - code not given
"PARTY_NOT_FOUND"   - no game in play with that code hosted by this user
"UNAUTHORIZED"      - invalid or missing JWT token
"SERVER_ERROR"      - unexpected server error
=======================================================================================================================================
Business Logic:
- Added 2026-11-29 (the host could not get back into a running game from the dashboard). Only the hash of a
  token is stored, so the old token cannot be handed out again: a new one replaces it, and a browser still
  holding the old one loses the host's seat. The host is one person on one device at a time.
- Only the host's own seat, found by their account; a player without an account cannot be resumed this way.
=======================================================================================================================================
*/

const express = require('express');
const { query } = require('../database');
const { verifyToken } = require('../middleware/auth');
const { logApiCall } = require('../utils/apiLogger');
const party = require('../services/mdParty');
const router = express.Router();

router.post('/', verifyToken, async (req, res) => {
  logApiCall('resume-mdparty-game');
  try {
    const code = party.normaliseCode(req.body.code);
    if (!code) {
      return res.json({ return_code: 'MISSING_FIELDS', message: 'code is required' });
    }

    const { token, hash } = party.newPlayerToken();
    const result = await query(
      `UPDATE mdparty_player p SET token_hash = $3
       FROM mdparty_room r
       WHERE p.room_id = r.id AND r.code = $1 AND r.host_user_id = $2
         AND r.state <> 'finished' AND r.expires_at > NOW()
         AND p.is_host AND p.removed_at IS NULL
       RETURNING p.id, r.code`,
      [code, req.user.id, hash]
    );
    const row = result.rows[0];
    if (!row) {
      return res.json({ return_code: 'PARTY_NOT_FOUND', message: 'No game of yours in play with that code' });
    }
    return res.json({ return_code: 'SUCCESS', code: row.code, player_token: token, player_id: row.id });
  } catch (error) {
    console.error('resume-mdparty-game error:', error);
    return res.json({ return_code: 'SERVER_ERROR', message: 'Failed to resume the game' });
  }
});

module.exports = router;
