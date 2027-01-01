/*
=======================================================================================================================================
API Route: admin/get-email-targets
=======================================================================================================================================
Method: POST
Purpose: Recipient counts for each wired email, for the cards on the admin Emails screen.

Unwired emails are absent from counts, not zero: "cannot tell" is not "nobody qualifies".
waiting leaves out anyone in the quiet period, so it can rise with nobody new.
=======================================================================================================================================
Request Payload:
{
  "competition_id": 210,               // integer, optional - null/absent counts every competition
  "email_types": ["welcome"]           // array of strings, optional - defaults to every wired email
}

Success Response (ALWAYS HTTP 200):
{
  "return_code": "SUCCESS",
  "counts": {
    "welcome": {
      "waiting": 3,                    // integer, qualify now
      "sent_recently": 1,              // integer, delivered in the last 7 days
      "competitions": 2,               // integer, competitions the waiting span; 0 when unscoped
      "with_app": 1                    // integer, of waiting, how many have the app - only on an
                                       //   email that pushes
    }
  }
}

Error Response (ALWAYS HTTP 200):
{
  "return_code": "VALIDATION_ERROR",
  "message": "competition_id must be an integer when given"
}
=======================================================================================================================================
Return Codes:
"SUCCESS"
"VALIDATION_ERROR"
"UNAUTHORIZED"
"TOKEN_EXPIRED"
"SERVER_ERROR"
=======================================================================================================================================
*/

const express = require('express');
const { query } = require('../../database');
const { verifyAdminToken } = require('../../middleware/admin-auth');
const { CATALOG } = require('../../services/emailCatalog');
const { logApiCall } = require('../../utils/apiLogger');
const { findRecentlyEmailed, wouldSend } = require('../../services/emailQuiet');
const { usersWithApp } = require('../../services/emailPush');

const router = express.Router();

/* Seven days, one gameweek. Older is a database question. */
const SENT_WINDOW_DAYS = 7;

router.post('/', verifyAdminToken, async (req, res) => {
  logApiCall('admin/get-email-targets');

  try {
    const { competition_id, email_types } = req.body;

    if (competition_id !== undefined && competition_id !== null && !Number.isInteger(competition_id)) {
      return res.json({
        return_code: 'VALIDATION_ERROR',
        message: 'competition_id must be an integer when given'
      });
    }

    if (email_types !== undefined && !Array.isArray(email_types)) {
      return res.json({
        return_code: 'VALIDATION_ERROR',
        message: 'email_types must be an array when given'
      });
    }

    const scopeId = Number.isInteger(competition_id) ? competition_id : null;

    const wanted = Object.entries(CATALOG).filter(
      ([emailType]) => !email_types || email_types.includes(emailType)
    );

    /*
    email_queue.status, not email_tracking.sent_at: that defaults to insert time, so it is set on rows
    that never went.
    */
    const sentRows = await query(`
      SELECT email_type, COUNT(*)::int AS sent
      FROM email_queue
      WHERE status = 'sent'
        AND sent_at >= NOW() - ($2 || ' days')::interval
        AND ($1::int IS NULL OR competition_id = $1)
      GROUP BY email_type
    `, [scopeId, String(SENT_WINDOW_DAYS)]);

    const sentByType = Object.fromEntries(sentRows.rows.map((r) => [r.email_type, r.sent]));

    /* One at a time: these are heavy queries and a page load must not exhaust the connection pool. */
    // One quiet-period query for every email counted, not one each.
    const quiet = await findRecentlyEmailed();

    const counts = {};
    for (const [emailType, entry] of wanted) {
      const candidates = wouldSend(entry, await entry.service.findCandidates(
        entry.scoped && scopeId ? { competition_id: scopeId } : {}
      ), quiet);

      counts[emailType] = {
        waiting: candidates.length,
        sent_recently: sentByType[emailType] || 0,
        // Meaningless on platform-wide emails, which carry no competition at all.
        competitions: entry.scoped
          ? new Set(candidates.map((c) => c.competition_id)).size
          : 0
      };

      if (entry.push) {
        const withApp = await usersWithApp(candidates.map((c) => c.user_id));
        counts[emailType].with_app = candidates.filter((c) => withApp.has(c.user_id)).length;
      }
    }

    return res.json({
      return_code: 'SUCCESS',
      counts
    });

  } catch (error) {
    console.error('admin/get-email-targets error:', { error: error.message, stack: error.stack });
    return res.json({
      return_code: 'SERVER_ERROR',
      message: 'Could not work out email recipients.'
    });
  }
});

module.exports = router;
