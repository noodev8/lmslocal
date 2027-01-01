/*
=======================================================================================================================================
API Route: admin/get-email-history
=======================================================================================================================================
Method: POST
Purpose: What happened to one email over the last seven days: who it went to, when, and what became
         of the rows that did not go.

  sent        Resend accepted it
  failed      tried and refused; kept so it is not silently retried
  suppressed  the recipient had unsubscribed
  skipped     marked as sent without sending; the reason is on template_data
  expired     stopped being true between queueing and sending
  pending     queued, not yet sent

Read from email_queue, not email_tracking, whose sent_at is set even on mail that never went. Opens
and clicks are not reported because nothing records them. email_type is not checked against the
catalog, so a retired email's history stays readable.
=======================================================================================================================================
Request Payload:
{
  "email_type": "welcome",             // string, required - which outline email
  "competition_id": 210,               // integer, optional - narrows to one competition
  "status": "sent",                    // string, optional - one of
                                       //         sent|failed|suppressed|skipped|expired|pending
  "limit": 100                         // integer, optional - default 100, capped at MAX_LIMIT
}

Success Response (ALWAYS HTTP 200):
{
  "return_code": "SUCCESS",
  "totals": {                          // object, every status seen in the window, unfiltered by
    "sent": 3,                         //         `status` and uncapped by `limit`
    "skipped": 105
  },
  "total": 108,                        // integer, rows in the window for this email + competition
  "window_days": 7,                    // integer, how far back this looked
  "rows": [                            // array, newest first, capped at limit
    {
      "id": 354,                       // integer, email_queue.id
      "user_id": 1108,                 // integer
      "email": "player@example.com",   // string
      "display_name": "Pamela",        // string
      "competition_id": 172,           // integer or null
      "competition_name": "EKRR AFC",  // string or null - the live name; null once deleted
      "competition_name_at_send": "EKRR AFC", // string or null - the name the email itself carried
      "round_number": 1,               // integer or null, round-based emails only
      "status": "sent",                // string
      "at": "2026-08-14T16:36:25Z",    // string, when it happened - sent_at, or the attempt, or
                                       //         created_at, whichever fits the status
      "created_at": "2026-08-14T...",  // string, when the row was written
      "error_message": null,           // string or null, failures only
      "reason": null                   // string or null, skips only
    }
  ],
  "truncated": false                   // boolean, more rows exist than were returned
}

Error Response (ALWAYS HTTP 200):
{
  "return_code": "VALIDATION_ERROR",
  "message": "email_type is required"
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
const { logApiCall } = require('../../utils/apiLogger');

const router = express.Router();

/* Keep equal to SENT_WINDOW_DAYS in get-email-targets, so the card's count and this list agree. */
const WINDOW_DAYS = 7;

// Enough to scroll a real send without pulling the whole queue into a browser.
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

// What may be asked for. Anything else is a typo, and a typo returning zero rows reads as "nothing
// happened" rather than "you asked for a status that does not exist".
const STATUSES = ['sent', 'failed', 'suppressed', 'skipped', 'expired', 'pending'];

router.post('/', verifyAdminToken, async (req, res) => {
  logApiCall('admin/get-email-history');

  try {
    const { email_type, competition_id, status, limit } = req.body;

    if (!email_type || typeof email_type !== 'string') {
      return res.json({
        return_code: 'VALIDATION_ERROR',
        message: 'email_type is required'
      });
    }

    if (competition_id !== undefined && competition_id !== null && !Number.isInteger(competition_id)) {
      return res.json({
        return_code: 'VALIDATION_ERROR',
        message: 'competition_id must be an integer when given'
      });
    }

    if (status !== undefined && status !== null && !STATUSES.includes(status)) {
      return res.json({
        return_code: 'VALIDATION_ERROR',
        message: `status must be one of ${STATUSES.join(', ')}`
      });
    }

    const scopeId = Number.isInteger(competition_id) ? competition_id : null;
    const statusFilter = status || null;
    const rowLimit = Math.min(Number.isInteger(limit) && limit > 0 ? limit : DEFAULT_LIMIT, MAX_LIMIT);

    /* Totals ignore the status filter, because they are what the filter is chosen from. */
    const totalsResult = await query(`
      SELECT status, COUNT(*)::int AS count
      FROM email_queue
      WHERE email_type = $1
        AND ($2::int IS NULL OR competition_id = $2)
        AND COALESCE(sent_at, last_attempt_at, created_at) >= NOW() - ($3 || ' days')::interval
      GROUP BY status
    `, [email_type, scopeId, String(WINDOW_DAYS)]);

    const totals = Object.fromEntries(totalsResult.rows.map((r) => [r.status, r.count]));
    const total = totalsResult.rows.reduce((sum, r) => sum + r.count, 0);
    const matching = statusFilter ? (totals[statusFilter] || 0) : total;

    /* By when it happened, not when the row was written: a queued row can sit for days. */
    const rows = await query(`
      SELECT
        eq.id,
        eq.user_id,
        u.email,
        u.display_name,
        eq.competition_id,
        c.name AS competition_name,
        /* The name as the email carried it, so a deleted competition is still legible. */
        eq.template_data->>'competition_name' AS competition_name_at_send,
        r.round_number,
        eq.status,
        eq.created_at,
        COALESCE(eq.sent_at, eq.last_attempt_at, eq.created_at) AS at,
        eq.error_message,
        eq.template_data->>'reason' AS reason
      FROM email_queue eq
      JOIN app_user u ON u.id = eq.user_id
      LEFT JOIN competition c ON c.id = eq.competition_id
      LEFT JOIN round r ON r.id = eq.round_id
      WHERE eq.email_type = $1
        AND ($2::int IS NULL OR eq.competition_id = $2)
        AND ($3::text IS NULL OR eq.status = $3)
        AND COALESCE(eq.sent_at, eq.last_attempt_at, eq.created_at) >= NOW() - ($5 || ' days')::interval
      ORDER BY COALESCE(eq.sent_at, eq.last_attempt_at, eq.created_at) DESC, eq.id DESC
      LIMIT $4
    `, [email_type, scopeId, statusFilter, rowLimit, String(WINDOW_DAYS)]);

    return res.json({
      return_code: 'SUCCESS',
      totals,
      total,
      window_days: WINDOW_DAYS,
      rows: rows.rows,
      truncated: matching > rows.rows.length
    });

  } catch (error) {
    console.error('admin/get-email-history error:', { error: error.message, stack: error.stack });
    return res.json({
      return_code: 'SERVER_ERROR',
      message: 'Could not read the email history.'
    });
  }
});

module.exports = router;
