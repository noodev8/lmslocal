/*
=======================================================================================================================================
Email Sweep Service
=======================================================================================================================================
Purpose: The one implementation of "send this email to these people". The caller decides who.
=======================================================================================================================================
*/

const { query } = require('../database');
const { typeFor } = require('./emailCatalog');
const { insertSkipRows } = require('./emailSkip');
const { findRecentlyEmailed, MAGIC_SEND_MARK, MAGIC_SEND_REASON } = require('./emailQuiet');
const { pushWithEmails } = require('./emailPush');

/**
 * Send one test copy to the test address, writing nothing.
 *
 * It must not queue: a queue row would make that person ineligible for the real send.
 *
 * @param {object} entry - a catalog entry from services/emailCatalog.js
 * @param {object} candidate - the candidate to build the sample from, normally the first
 * @param {object} [options]
 * @param {string} [options.testRecipient] - override the address, else EMAIL_TEST_RECIPIENT
 * @returns {Promise<{success: boolean, error?: string, templateData: object}>}
 */
async function sendTest(entry, candidate, options = {}) {
  const templateData = await entry.service.buildTemplateData(candidate);
  const result = await entry.send(candidate.user_email, templateData, { testMode: true, ...options });
  // Handed back so a test push can be built from the very data the test email was.
  return { ...result, templateData };
}

/**
 * Queue and send one email to every candidate given.
 *
 * Each person is queued immediately before their send, so a crash cannot strand people as queued but
 * never sent. Anyone in the quiet period is marked instead of emailed: services/emailQuiet.js.
 *
 * @param {object} entry - a catalog entry from services/emailCatalog.js
 * @param {Array} candidates - the final list, already narrowed by the caller
 * @param {object} [options]
 * @param {number} [options.cap] - stop after this many, leaving the rest for the next run
 * @param {function} [options.onProgress] - called per person, for a script that wants to log
 * @param {boolean} [options.push] - also push to the app, for an entry that carries `push`
 * @returns {Promise<{sent: number, failed: number, skipped: number, attempted: number, capped: boolean,
 *                    pushed: number, push_failed: number}>}
 */
/* Every queue row one email stands for: a bundled email has one per competition. */
const queueIdsOf = (queued) => queued.queue_ids || [queued.queue_id];

async function sendToAll(entry, candidates, options = {}) {
  const { cap = null, onProgress = null } = options;

  /*
  Refused before anyone is queued (2026-11-29): localhost links would fail later, but the queue rows
  would already stop those people being emailed from production.
  */
  if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/i.test(process.env.PLAYER_FRONTEND_URL || '')) {
    const error = new Error('Refused: PLAYER_FRONTEND_URL is localhost, so every link would be broken - send live emails from the production admin');
    error.code = 'LOCAL_LINKS';
    throw error;
  }

  /* Opt-in per call, so turning a crontab line on cannot start landing pushes on phones. */
  const withPush = options.push === true && typeof entry.push === 'function';
  const emailed = [];

  const targets = Number.isInteger(cap) && cap > 0 ? candidates.slice(0, cap) : candidates;
  const capped = targets.length < candidates.length;

  let sent = 0;
  let failed = 0;

  /*
  Updated as we send, because one person can appear twice in a platform-wide list and must only get
  the first.
  */
  const quiet = await findRecentlyEmailed();
  const skipped = [];

  /* One way only: an exempt email still writes a 'sent' row and suppresses what runs after it. */
  const quietExempt = entry.quietExempt === true;

  for (const candidate of targets) {
    if (!quietExempt && quiet.has(candidate.user_id)) {
      skipped.push(candidate);
      if (onProgress) onProgress({ candidate, ok: false, skipped: true });
      continue;
    }

    const queued = await entry.service.queueCandidate(candidate);

    if (!queued.success) {
      failed++;
      if (onProgress) onProgress({ candidate, ok: false, error: queued.error });
      continue;
    }

    const result = await entry.send(candidate.user_email, queued.template_data, { testMode: false });

    if (result.success) {
      await query(
        `UPDATE email_queue SET status = 'sent', sent_at = NOW() WHERE id = ANY($1::int[])`,
        [queueIdsOf(queued)]
      );
      await query(
        `UPDATE email_tracking SET resend_message_id = $1, sent_at = NOW() WHERE email_id = $2`,
        [result.resend_message_id, queued.template_data.email_tracking_id]
      );
      sent++;
      quiet.add(candidate.user_id);
      // Only a SENT email earns a push. Held, failed and unqueued people never reach this line.
      if (withPush) emailed.push({ candidate, templateData: queued.template_data });
      if (onProgress) onProgress({ candidate, ok: true });
    } else {
      /* Left as 'failed', not deleted, so a bad address is not retried every run. */
      await query(
        `UPDATE email_queue SET status = 'failed', error_message = $1, attempts = attempts + 1, last_attempt_at = NOW() WHERE id = ANY($2::int[])`,
        [result.error, queueIdsOf(queued)]
      );
      failed++;
      console.error(`emailSweep: send failed for user ${candidate.user_id}:`, result.error);
      if (onProgress) onProgress({ candidate, ok: false, error: result.error });
    }
  }

  /*
  In bulk after the loop, and not in a transaction: a failure here must not undo a send. Worst case,
  these people are candidates again next run.
  */
  /* One batch after the loop. Never throws: the emails have already gone. */
  const pushResult = withPush ? await pushWithEmails(entry, emailed) : { pushed: 0, failed: 0 };

  if (skipped.length > 0) {
    const emailType = typeFor(entry);

    /*
    A null type would write rows no guard matches, leaving people waiting with no explanation. Thrown
    after the sends, so what went out stays out.
    */
    if (!emailType) {
      throw new Error('emailSweep: entry is not a catalog entry, refusing to write skip rows for it');
    }

    await insertSkipRows(emailType, skipped, MAGIC_SEND_REASON, MAGIC_SEND_MARK);
  }

  return {
    sent,
    failed,
    skipped: skipped.length,
    attempted: targets.length,
    capped,
    pushed: pushResult.pushed,
    push_failed: pushResult.failed
  };
}

module.exports = { sendTest, sendToAll };
