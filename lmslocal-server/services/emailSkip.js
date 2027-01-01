/*
=======================================================================================================================================
Email Skip Service
=======================================================================================================================================
Purpose: Marks candidates as dealt with WITHOUT emailing them, for any email in the catalog.

'skipped' means nothing was attempted; 'suppressed' means the recipient had unsubscribed. The
once-ever guards ignore status, so a skip excludes somebody for good; for the cooldown reminders it
defers them one cooldown. No email_tracking row, because there was no message.
=======================================================================================================================================
*/

const { query } = require('../database');

/**
 * Write a skip row for each candidate.
 *
 * The (user_id, competition_id, round_id) triple must match what queueCandidate would write, or the
 * guard will not see it. Chunked because Postgres caps a statement at 65535 parameters.
 *
 * @param {string} emailType - the catalog key
 * @param {Array<object>} candidates - rows from the service's findCandidates
 * @param {string} [reason] - free text stored on the row, for whoever reads the queue later
 * @param {object} [extra] - merged into template_data, for a caller that must find its rows again
 * @returns {Promise<number>} rows written
 */
const CHUNK_ROWS = 500;

async function insertSkipRows(emailType, candidates, reason, extra = {}) {
  if (candidates.length === 0) return 0;

  let written = 0;

  for (let start = 0; start < candidates.length; start += CHUNK_ROWS) {
    written += await insertChunk(emailType, candidates.slice(start, start + CHUNK_ROWS), reason, extra);
  }

  return written;
}

/** One INSERT. Never called with more than CHUNK_ROWS candidates - see insertSkipRows. */
async function insertChunk(emailType, candidates, reason, extra) {
  const values = [];
  const params = [];

  /* One row per item, or a bundled person's other competitions would come back next run. */
  const rows = candidates.flatMap((candidate) =>
    candidate.items && candidate.items.length > 1
      ? candidate.items.map((item) => ({ ...candidate, competition_id: item.competition_id, round_id: item.round_id }))
      : [candidate]
  );

  rows.forEach((candidate, i) => {
    const base = i * 5;
    values.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, NOW(), $${base + 5}, 'skipped', 0)`);
    params.push(
      candidate.user_id,
      candidate.competition_id ?? null,
      candidate.round_id ?? null,
      /* Hints carry their own type; reading it first means a skip cannot land under the wrong one. */
      candidate.hint_key || emailType,
      JSON.stringify({
        skipped: true,
        skipped_at: new Date().toISOString(),
        reason: reason || 'Marked as sent from the admin Emails screen',
        ...extra
      })
    );
  });

  const result = await query(`
    INSERT INTO email_queue (
      user_id, competition_id, round_id, email_type,
      scheduled_send_at, template_data, status, attempts
    ) VALUES ${values.join(', ')}
  `, params);

  return result.rowCount;
}

/**
 * Mark candidates as sent without sending, then recount to prove they dropped out. A skip row that
 * does not match the guard would otherwise fail silently.
 *
 * @param {object} entry - the services/emailCatalog.js entry
 * @param {string} emailType - the catalog key
 * @param {Array<object>} candidates - the exact candidates to mark
 * @param {object} [opts]
 * @param {number|null} [opts.competition_id] - scope the recount the same way the count was made
 * @param {string} [opts.reason]
 * @returns {Promise<{marked: number, still_waiting: number}>}
 */
async function markSkipped(entry, emailType, candidates, opts = {}) {
  const { competition_id = null, reason } = opts;

  const marked = await insertSkipRows(emailType, candidates, reason);

  const remaining = await entry.service.findCandidates(
    entry.scoped && competition_id ? { competition_id } : {}
  );

  return { marked, still_waiting: remaining.length };
}

module.exports = { markSkipped, insertSkipRows };
