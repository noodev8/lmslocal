/*
=======================================================================================================================================
API Route: grant-promotion-credits
=======================================================================================================================================
Method: POST
Purpose: Give an organiser free credits as part of a named promotion - no Stripe, no payment. First
         used for the Matchday beta (2026-12-01): trying the new game takes places, and so credits,
         from organisers who were asked to try it.
=======================================================================================================================================
Request Payload:
{
  "user_id": 1515,                                  // integer, required - the organiser
  "credits": 35,                                    // integer, required - 1 to 500
  "promotion": "Matchday beta - free credits"       // string, required - 3 to 100 characters
}

Success Response (ALWAYS HTTP 200):
{
  "return_code": "SUCCESS",
  "user_id": 1515,
  "credits_granted": 35,
  "new_balance": 70,                                // integer, paid_credit after the grant
  "transaction_id": 812                             // integer, the credit_transactions row
}

Error Response (ALWAYS HTTP 200):
{
  "return_code": "ERROR_TYPE",
  "message": "Descriptive error message"
}
=======================================================================================================================================
Return Codes:
"SUCCESS"
"MISSING_FIELDS"            - user_id, credits or promotion absent
"INVALID_CREDITS"           - credits not a whole number from 1 to 500
"INVALID_PROMOTION"         - promotion not 3 to 100 characters once trimmed
"USER_NOT_FOUND"            - No user with that id
"FORBIDDEN"                 - The user is a guest or a bot, which never hold credits
"ALREADY_GRANTED"           - This user already has a grant under this exact promotion
"UNAUTHORIZED"              - Missing, invalid, expired, or non-admin token
"TOKEN_EXPIRED"             - Admin session has expired
"SERVER_ERROR"              - Database error or unexpected server failure
=======================================================================================================================================
Data Notes:
- WRITES app_user.paid_credit AND credit_transactions, NEVER credit_purchases. credit_purchases is
  organiser SPEND (CLAUDE.md, Admin rules) and every revenue figure on the admin screens reads it.
  A £0 row there would count a gift as a sale. The ledger row is transaction_type 'promotion', a
  value new with this route - the column has no CHECK, and 'purchase' / 'deduction' / 'refund'
  are the others.
- THE PROMOTION NAME IS THE KEY, matched exactly. Granting the same promotion to the same organiser
  twice is refused, so a double-click or a re-run of a list cannot pay out twice. There is no
  promotion table: a promotion is just the name the grants share. To give the same organiser a
  second top-up, use a new name ("Matchday beta - top-up"), which also keeps the reason readable.
  The name is the description on the ledger row, so it is written for the organiser to read.
- The organiser row is locked (FOR UPDATE) before the duplicate check, so two grants racing for one
  organiser are serialised and the second sees the first.
- audit_log gets a row with the ADMIN as user_id, so who gave the credits is on record as well as
  who received them. competition_id is null: a grant belongs to no competition.
- No email is sent. Telling the organiser is the announcement's job, not this route's.
=======================================================================================================================================
*/

const express = require('express');
const { transaction } = require('../../database');
const { logApiCall } = require('../../utils/apiLogger');
const { verifyAdminToken } = require('../../middleware/admin-auth');
const router = express.Router();

/*
Big enough for the largest real case so far (58, an organiser with a 58-player competition) many
times over, small enough that a typo - an extra zero, a pasted user id in the wrong box - is refused
rather than paid out.
*/
const MAX_CREDITS_PER_GRANT = 500;

router.post('/', verifyAdminToken, async (req, res) => {
  logApiCall('grant-promotion-credits');

  try {
    const { user_id, credits, promotion } = req.body;

    if (!user_id || credits === undefined || credits === null || !promotion) {
      return res.json({
        return_code: 'MISSING_FIELDS',
        message: 'user_id, credits and promotion are required'
      });
    }

    if (!Number.isInteger(credits) || credits < 1 || credits > MAX_CREDITS_PER_GRANT) {
      return res.json({
        return_code: 'INVALID_CREDITS',
        message: `credits must be a whole number from 1 to ${MAX_CREDITS_PER_GRANT}`
      });
    }

    const promotionName = String(promotion).trim();
    if (promotionName.length < 3 || promotionName.length > 100) {
      return res.json({
        return_code: 'INVALID_PROMOTION',
        message: 'promotion must be 3 to 100 characters'
      });
    }

    const outcome = await transaction(async (client) => {
      const userResult = await client.query(
        `SELECT id, email, created_by_user_id
           FROM app_user
          WHERE id = $1
          FOR UPDATE`,
        [user_id]
      );

      if (userResult.rows.length === 0) return { code: 'USER_NOT_FOUND' };

      /*
      Guests and bots are both created by someone else (an organiser, or the system user), which is
      the same test get-user-credits uses to refuse them a balance. The email test is belt and
      braces for any older guest row written before created_by_user_id was set.
      */
      const target = userResult.rows[0];
      if (target.created_by_user_id !== null || (target.email || '').endsWith('@lms-guest.com')) {
        return { code: 'FORBIDDEN' };
      }

      const existing = await client.query(
        `SELECT id
           FROM credit_transactions
          WHERE user_id = $1
            AND transaction_type = 'promotion'
            AND description = $2
          LIMIT 1`,
        [user_id, promotionName]
      );

      if (existing.rows.length > 0) return { code: 'ALREADY_GRANTED' };

      const balanceResult = await client.query(
        `UPDATE app_user
            SET paid_credit = paid_credit + $1
          WHERE id = $2
          RETURNING paid_credit`,
        [credits, user_id]
      );

      const ledgerResult = await client.query(
        `INSERT INTO credit_transactions (user_id, transaction_type, amount, description, created_at)
         VALUES ($1, 'promotion', $2, $3, CURRENT_TIMESTAMP)
         RETURNING id`,
        [user_id, credits, promotionName]
      );

      await client.query(
        `INSERT INTO audit_log (competition_id, user_id, action, details, created_at)
         VALUES (NULL, $1, 'Promotion Credits Granted (Admin)', $2, CURRENT_TIMESTAMP)`,
        [req.admin.id, `Granted ${credits} credits to user ${user_id} - "${promotionName}"`]
      );

      return {
        code: 'SUCCESS',
        new_balance: balanceResult.rows[0].paid_credit,
        transaction_id: ledgerResult.rows[0].id
      };
    });

    if (outcome.code === 'USER_NOT_FOUND') {
      return res.json({ return_code: 'USER_NOT_FOUND', message: 'No user with that id' });
    }
    if (outcome.code === 'FORBIDDEN') {
      return res.json({ return_code: 'FORBIDDEN', message: 'Guests and bots cannot hold credits' });
    }
    if (outcome.code === 'ALREADY_GRANTED') {
      return res.json({
        return_code: 'ALREADY_GRANTED',
        message: 'This user already has a grant under this promotion'
      });
    }

    return res.json({
      return_code: 'SUCCESS',
      user_id,
      credits_granted: credits,
      new_balance: outcome.new_balance,
      transaction_id: outcome.transaction_id
    });

  } catch (error) {
    console.error('grant-promotion-credits error:', error.message);
    return res.json({
      return_code: 'SERVER_ERROR',
      message: 'Could not grant the credits'
    });
  }
});

module.exports = router;
