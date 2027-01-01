/*
=======================================================================================================================================
API Route: admin/get-email-volume
=======================================================================================================================================
Method: POST
Purpose: How many emails went out today and yesterday, and over 30 days, against the Resend limits.

Counts email_send_log, one row per provider call, so test and transactional sends are included.
Days before that log began are counted from email_queue, which misses those.
An estimate: days are Europe/London and the month is a rolling 30 days; Resend's may differ.
Limits are RESEND_DAILY_LIMIT (default 100) and RESEND_MONTHLY_LIMIT (3,000) in .env.
=======================================================================================================================================
Request Payload:
{}                                     // none - always the whole platform, always today

Success Response (ALWAYS HTTP 200):
{
  "return_code": "SUCCESS",
  "daily_limit": 100,                  // integer, sends allowed per day on the current plan
  "today": {
    "date": "2026-08-21",              // string, the Europe/London day counted
    "sent": 11                         // integer, email_queue rows that actually left
  },
  "yesterday": {
    "date": "2026-08-20",
    "sent": 47
  },
  "remaining_estimate": 89,            // integer, never below zero
  "monthly_limit": 3000,               // integer, sends allowed per month on the current plan
  "last_30_days_sent": 374,            // integer, accepted sends in the rolling last 30 days
  "logging_since": "2026-08-28T14:02:11.000Z",  // string|null, when complete per-send logging began.
                                       //         Null until the first send is logged. Counts for
                                       //         days before this come from email_queue and so
                                       //         miss test and transactional sends.
  "logging_covers_today": true         // boolean, whether the log covers the whole of today - i.e.
                                       //         whether today's figure is complete or still part
                                       //         counted from email_queue
}

Error Response (ALWAYS HTTP 200):
{
  "return_code": "SERVER_ERROR",
  "message": "Could not read today's email volume."
}
=======================================================================================================================================
Return Codes:
"SUCCESS"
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

// The free tier's allowance. Overridden by .env on a plan change; a bad value falls back rather
// than reporting a headroom of NaN.
const DEFAULT_DAILY_LIMIT = 100;

const DEFAULT_MONTHLY_LIMIT = 3000;

const limitFrom = (name, fallback) => {
  const configured = Number(process.env[name]);
  return Number.isFinite(configured) && configured > 0 ? Math.floor(configured) : fallback;
};

router.post('/', verifyAdminToken, async (req, res) => {
  logApiCall('admin/get-email-volume');

  try {
    /* Both days in one pass: two queries either side of midnight would compare the wrong days. */
    const result = await query(`
      WITH days AS (
        SELECT
          (NOW() AT TIME ZONE 'Europe/London')::date AS today,
          /* An absolute instant, so both sources can use their index on sent_at. */
          (((NOW() AT TIME ZONE 'Europe/London')::date - 1)::timestamp AT TIME ZONE 'Europe/London') AS from_instant
      ),
      /* Accepted rows only, so this can use the partial index instead of scanning the whole log. */
      since AS (
        SELECT MIN(sent_at) AS from_ts FROM email_send_log WHERE accepted
      ),
      /*
      Split at the log's first row, so a send recorded in both tables is counted once. Rejected sends
      are excluded because they spent no allowance; test sends are not, because they did.
      */
      sends AS (
        SELECT l.sent_at
        FROM email_send_log l, days d
        WHERE l.accepted
          AND l.sent_at >= d.from_instant
        UNION ALL
        SELECT eq.sent_at
        FROM email_queue eq, since s, days d
        WHERE eq.status = 'sent'
          AND eq.sent_at IS NOT NULL
          AND eq.sent_at >= d.from_instant
          AND (s.from_ts IS NULL OR eq.sent_at < s.from_ts)
      )
      SELECT
        to_char(d.today, 'YYYY-MM-DD') AS today_date,
        to_char(d.today - 1, 'YYYY-MM-DD') AS yesterday_date,
        (SELECT from_ts FROM since) AS logging_since,
        /* False only on the day logging began, when today's figure is still part-counted from email_queue. */
        (SELECT from_ts FROM since) < (d.today::timestamp AT TIME ZONE 'Europe/London') AS logging_covers_today,
        COUNT(*) FILTER (
          WHERE (x.sent_at AT TIME ZONE 'Europe/London')::date = d.today
        )::int AS today_sent,
        COUNT(*) FILTER (
          WHERE (x.sent_at AT TIME ZONE 'Europe/London')::date = d.today - 1
        )::int AS yesterday_sent,
        -- Reads idx_email_send_log_accepted_recent, so it stays a range scan of 30 days.
        (
          SELECT COUNT(*)::int FROM email_send_log
          WHERE accepted AND sent_at >= NOW() - INTERVAL '30 days'
        ) AS last_30_days_sent
      FROM days d
      LEFT JOIN sends x ON TRUE
      GROUP BY d.today
    `);

    const row = result.rows[0];
    const limit = limitFrom('RESEND_DAILY_LIMIT', DEFAULT_DAILY_LIMIT);

    return res.json({
      return_code: 'SUCCESS',
      daily_limit: limit,
      today: { date: row.today_date, sent: row.today_sent },
      yesterday: { date: row.yesterday_date, sent: row.yesterday_sent },
      // Clamped: an over-run reads as "none left", not as a negative number nobody can act on.
      remaining_estimate: Math.max(0, limit - row.today_sent),
      monthly_limit: limitFrom('RESEND_MONTHLY_LIMIT', DEFAULT_MONTHLY_LIMIT),
      last_30_days_sent: row.last_30_days_sent,
      logging_since: row.logging_since,
      // Null-safe: an empty log yields NULL from the comparison, which is 'no' rather than unknown.
      logging_covers_today: row.logging_covers_today === true
    });

  } catch (error) {
    console.error('admin/get-email-volume error:', { error: error.message, stack: error.stack });
    return res.json({
      return_code: 'SERVER_ERROR',
      message: "Could not read today's email volume."
    });
  }
});

module.exports = router;
