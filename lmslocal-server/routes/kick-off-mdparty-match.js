/*
=======================================================================================================================================
API Route: kick-off-mdparty-match
=======================================================================================================================================
Method: POST
Purpose: The host kicks off the match now on screen without waiting for everyone (docs/matchday-party.md
         §5). A match kicks off by itself when the last person predicts it; this is the way past a
         player who never does. Anyone who has not predicted it scores nothing on it. Replaces
         lock-mdparty-round (2026-11-30: one match at a time).
=======================================================================================================================================
Request Payload:
{
  "code": "KXBRT"                      // string, required
}

Success Response (ALWAYS HTTP 200):
{
  "return_code": "SUCCESS",
  "room": { "state": "open", "current_round": 2, "version": 23 }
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
"PARTY_NOT_FOUND"   - no live room with that code
"UNAUTHORIZED"      - invalid or missing JWT token
"FORBIDDEN"         - the caller is not this room's host
"INVALID_STATE"     - no match is taking predictions: one is being played, or the round is over
"SERVER_ERROR"      - unexpected server error
=======================================================================================================================================
Business Logic:
- services/mdParty.js kickOffMatch. The room row is held FOR UPDATE, so a double tap, or a tap that
  lands with the last prediction, plays the match once; the second is refused as INVALID_STATE.
=======================================================================================================================================
*/

const express = require('express');
const { verifyToken } = require('../middleware/auth');
const { logApiCall } = require('../utils/apiLogger');
const party = require('../services/mdParty');
const router = express.Router();

router.post('/', verifyToken, async (req, res) => {
  logApiCall('kick-off-mdparty-match');
  try {
    const result = await party.hostAction(req.user.id, req.body.code, ['open'], async (client, room) => {
      const match = await party.currentMatch(client, room);
      if (!party.matchIsOpen(match)) {
        return { return_code: 'INVALID_STATE', message: 'No match is waiting to kick off' };
      }
      await party.kickOffMatch(client, room, match.fixture);
      return null;
    });
    return res.json(result);
  } catch (error) {
    console.error('kick-off-mdparty-match error:', error);
    return res.json({ return_code: 'SERVER_ERROR', message: 'Failed to kick off' });
  }
});

module.exports = router;
