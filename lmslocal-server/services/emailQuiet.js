/*
=======================================================================================================================================
Email Quiet Period Service - "magic send"
=======================================================================================================================================
Purpose: If we have emailed somebody in the last 48 hours, do not email them again.

A cron run marks them as dealt with, for good: a held queue would never drain, and losing an email
beats sending too many. Which email wins is decided by running order, not by a priority in code.
The admin screen instead leaves them out unmarked, so they come back when their 48 hours are up
(kept on purpose, 2027-01-01).

quietExempt in the catalog is for two emails only, and is one way: they still suppress what follows.
- organiser_nudge runs through the afternoon, so running order cannot give it priority
- pick_reminder: missing it costs a life or a round's points (Andreas, 2026-12-01)
Before adding a third, try moving its crontab line up.

Applied in sendToAll, and not in test mode.
=======================================================================================================================================
*/

const { query } = require('../database');

/* One number for every email. */
const QUIET_PERIOD_HOURS = 48;

/*
Stamped on every row this writes, so they can be found again even if the reason text changes:
  SELECT COUNT(*) FROM email_queue WHERE template_data->>'magic_send' = 'true'
*/
const MAGIC_SEND_MARK = { magic_send: true, quiet_period_hours: QUIET_PERIOD_HOURS };

const MAGIC_SEND_REASON = `Not sent - already emailed within ${QUIET_PERIOD_HOURS} hours (magic send)`;

/**
 * Everyone who has had an email from us inside the quiet period.
 *
 * Not narrowed to the candidates: unfiltered, it is bounded by 48 hours of sends, not by player count.
 * Reads email_queue.status, because email_tracking.sent_at is set even on mail that never went. Needs
 * idx_email_queue_sent_recent.
 *
 * @returns {Promise<Set<number>>} user_ids emailed inside the quiet period
 */
async function findRecentlyEmailed() {
  const result = await query(`
    SELECT DISTINCT user_id
    FROM email_queue
    WHERE status = 'sent'
      AND sent_at >= NOW() - ($1 || ' hours')::interval
  `, [String(QUIET_PERIOD_HOURS)]);

  return new Set(result.rows.map((r) => r.user_id));
}

/**
 * The candidates a send would actually email: everyone, less those in the quiet period. This is what
 * the admin screen counts and lists.
 *
 * @param {object} entry - the catalog entry; quietExempt entries are never filtered
 * @param {Array} candidates - from entry.service.findCandidates
 * @param {Set<number>} quiet - from findRecentlyEmailed
 */
function wouldSend(entry, candidates, quiet) {
  if (entry.quietExempt === true) return candidates;
  return candidates.filter((c) => !quiet.has(c.user_id));
}

module.exports = {
  QUIET_PERIOD_HOURS,
  MAGIC_SEND_MARK,
  MAGIC_SEND_REASON,
  findRecentlyEmailed,
  wouldSend
};
