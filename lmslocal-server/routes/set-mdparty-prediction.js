/*
=======================================================================================================================================
API Route: set-mdparty-prediction
=======================================================================================================================================
Method: POST
Purpose: A player predicts the match now on screen in a Matchday Party (docs/matchday-party.md §5):
         one match at a time (2026-11-30, replacing the six-match coupon of set-mdparty-predictions).
         When the last person has predicted it, the match kicks off by itself and is played.
=======================================================================================================================================
Request Payload:
{
  "code": "KXBRT",                     // string, required
  "player_token": "Zq3...",            // string, required
  "fixture_id": 901,                   // integer, required - the match now taking predictions
  "team_id": 20,                       // integer, required - its home or its away team
  "banker": true                       // boolean, optional - put this round's banker on it (§2)
}

Success Response (ALWAYS HTTP 200):
{
  "return_code": "SUCCESS",
  "kicked_off": true                   // boolean, true if this was the last prediction and the match is now playing
}

Error Response (ALWAYS HTTP 200):
{
  "return_code": "ERROR_TYPE",
  "message": "Descriptive error message"
}
=======================================================================================================================================
Return Codes:
"SUCCESS"
"MISSING_FIELDS"        - code, player_token, fixture_id or team_id not given
"PARTY_NOT_FOUND"       - no live room with that code
"PLAYER_NOT_FOUND"      - the token holds no place in this room (never joined, or removed).
                          Not UNAUTHORIZED: the web client signs the user out on that code, and a
                          stale room token must not sign anyone out of LMSLocal
"MATCH_CLOSED"          - not the match taking predictions: it has kicked off, the one before it is
                          still being played, or the round is over
"ALREADY_SENT"          - this player has predicted this match already; sent is final (§2)
"INVALID_PREDICTION"    - the team is not in this match
"SERVER_ERROR"          - unexpected server error
=======================================================================================================================================
Business Logic:
- Sent is final: one prediction a match, never changed (§2, 2026-11-29).
- The banker: once a round. Asked for when it is already used, it is ignored. On the round's last
  match a player who has not used it gets it there whatever they asked (§2: every round has one).
- The room row is held FOR UPDATE, so two last predictions arriving together kick the match off once.
=======================================================================================================================================
*/

const express = require('express');
const { transaction } = require('../database');
const { logApiCall } = require('../utils/apiLogger');
const party = require('../services/mdParty');
const router = express.Router();

router.post('/', async (req, res) => {
  logApiCall('set-mdparty-prediction');
  try {
    const { code, player_token: token } = req.body;
    const fixtureId = Number(req.body.fixture_id);
    const teamId = Number(req.body.team_id);
    if (!code || !token || !fixtureId || !teamId) {
      return res.json({ return_code: 'MISSING_FIELDS', message: 'code, player_token, fixture_id and team_id are required' });
    }

    const result = await transaction(async (client) => {
      const room = await party.findRoom(client, code, { forUpdate: true });
      if (!room) return { return_code: 'PARTY_NOT_FOUND', message: 'No game with that code' };

      const player = await party.findPlayer(client, room.id, token);
      if (!player) return { return_code: 'PLAYER_NOT_FOUND', message: 'You are not in this game' };

      const match = room.state === 'open' ? await party.currentMatch(client, room) : null;
      if (!match || !party.matchIsOpen(match) || match.fixture.id !== fixtureId) {
        return { return_code: 'MATCH_CLOSED', message: 'This match is not taking predictions' };
      }
      const fixture = match.fixture;
      if (teamId !== fixture.home_team_id && teamId !== fixture.away_team_id) {
        return { return_code: 'INVALID_PREDICTION', message: 'That team is not in this match' };
      }

      const bankerUsed = (await client.query(
        `SELECT EXISTS (SELECT 1 FROM mdparty_prediction WHERE player_id = $1 AND is_banker
                        AND fixture_id = ANY($2::int[])) AS used`,
        [player.id, match.fixtures.map((f) => f.id)]
      )).rows[0].used;
      const lastMatch = match.index === match.fixtures.length - 1;
      const banker = !bankerUsed && (req.body.banker === true || lastMatch);

      const inserted = await client.query(
        `INSERT INTO mdparty_prediction (fixture_id, player_id, team_id, is_banker) VALUES ($1, $2, $3, $4)
         ON CONFLICT (player_id, fixture_id) DO NOTHING RETURNING id`,
        [fixture.id, player.id, teamId, banker]
      );
      if (inserted.rowCount === 0) return { return_code: 'ALREADY_SENT', message: 'You have predicted this match' };

      // The last one in kicks it off (§5): every screen counts down from now.
      if (await party.everyoneChose(client, room, fixture.id)) {
        await party.kickOffMatch(client, room, fixture);
        return { return_code: 'SUCCESS', kicked_off: true };
      }
      await party.bumpVersion(client, room.id);
      return { return_code: 'SUCCESS', kicked_off: false };
    });

    return res.json(result);
  } catch (error) {
    console.error('set-mdparty-prediction error:', error);
    return res.json({ return_code: 'SERVER_ERROR', message: 'Failed to send your prediction' });
  }
});

module.exports = router;
