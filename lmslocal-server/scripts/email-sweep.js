/*
=======================================================================================================================================
Script: email-sweep.js
=======================================================================================================================================
Purpose: Sends ONE email to whoever currently qualifies for it, unattended. An email is on the cron
         when it has a crontab line; nothing in the code records that, so nothing can disagree.

Usage:
  node scripts/email-sweep.js empty_comp              # send
  node scripts/email-sweep.js empty_comp --dry-run    # list who would get it, send nothing
  node scripts/email-sweep.js empty_comp --test       # one sample to EMAIL_TEST_RECIPIENT

Crontab lines, and why their order is the priority order: docs/email/email-cron-priority-order.txt.
- Never two lines in the same minute: neither run would see what the other sent.
- Redirect stdout only, never 2>&1, or a typo in a crontab line fails silently every day.
Safe to run twice: whoever was sent to no longer qualifies.
=======================================================================================================================================
*/

require('dotenv').config();
const { closePool } = require('../database');
const { entryFor, wiredTypes } = require('../services/emailCatalog');
const { sendTest, sendToAll } = require('../services/emailSweep');
const { findRecentlyEmailed } = require('../services/emailQuiet');

const args = process.argv.slice(2);
const emailType = args.find((a) => !a.startsWith('--')) || null;
const isDryRun = args.includes('--dry-run');
const isTest = args.includes('--test');

/*
A scheduled run that finds nothing prints nothing, so cron mail is always worth reading. Errors go
straight to stderr. --dry-run and --test always print.
*/
const interactive = isDryRun || isTest;
const buffered = [];
let reported = false;

/** Queue a line, and mark the run as worth reporting. */
const log = (msg) => {
  buffered.push(`email-sweep: ${msg}`);
  reported = true;
};

/** Queue a line WITHOUT making the run worth reporting on its own. */
const note = (msg) => buffered.push(`email-sweep: ${msg}`);

/** Print the buffer, if this run earned it. */
const flush = () => {
  if (reported || interactive) buffered.forEach((line) => console.log(line));
};

const run = async () => {
  const started = Date.now();
  const mode = isDryRun ? ' (DRY RUN)' : isTest ? ' (TEST)' : '';
  // A header on its own is not news - note, not log - so a quiet run stays silent.
  note(`=== ${emailType || 'no email'} ${new Date().toISOString()}${mode} ===`);

  /* Almost always a typo in the crontab, so fail loudly and list the real names. */
  if (!emailType) {
    console.error('email-sweep: no email named. Usage: node scripts/email-sweep.js <email_type> [--dry-run] [--test]');
    console.error(`email-sweep: wired emails: ${wiredTypes().join(', ')}`);
    await closePool({ quiet: true }).catch(() => {});
    process.exit(1);
  }

  const entry = entryFor(emailType);

  if (!entry) {
    console.error(`email-sweep: '${emailType}' is not a wired email.`);
    console.error(`email-sweep: wired emails: ${wiredTypes().join(', ')}`);
    await closePool({ quiet: true }).catch(() => {});
    process.exit(1);
  }

  try {
    /* No competition_id: a cron sweeps every competition that qualifies. */
    const candidates = await entry.service.findCandidates();

    if (candidates.length === 0) {
      // The overwhelmingly common case, and the reason for the buffering above.
      note('nobody qualifies.');
      flush();
      await closePool({ quiet: true });
      process.exit(0);
    }

    if (isDryRun) {
      /* A snapshot: a real run's quiet set grows as it sends. */
      const quiet = await findRecentlyEmailed();
      const quietCount = candidates.filter((c) => quiet.has(c.user_id)).length;
      const shown = candidates
        .map((c) => `${quiet.has(c.user_id) ? '[48h] ' : '      '}${c.user_email}${c.competition_id ? ` (comp ${c.competition_id})` : ''}`)
        .join('\n  ');
      log(`${candidates.length} candidate(s), ${quietCount} would be marked as sent [48h]:\n  ${shown}`);

    } else if (isTest) {
      const result = await sendTest(entry, candidates[0]);
      if (result.success) {
        log(`test copy of ${candidates[0].user_email}'s email sent to the test address. ${candidates.length} real recipient(s) untouched.`);
      } else {
        console.error(`email-sweep: test send failed: ${result.error}`);
      }

    } else {
      const { sent, failed, skipped } = await sendToAll(entry, candidates);
      log(`${candidates.length} candidate(s), ${sent} sent, ${skipped} marked as sent (emailed inside 48h), ${failed} failed.`);
    }

    note(`done in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
    flush();
    await closePool({ quiet: true });

    /* Exiting non-zero would make one bad address look like the database being down. */
    process.exit(0);

  } catch (error) {
    // Buffered context first, so the failure arrives with whatever got as far as being attempted.
    buffered.forEach((line) => console.error(line));
    console.error('email-sweep FAILED:', error.message);
    await closePool({ quiet: true }).catch(() => {});
    process.exit(1);
  }
};

run();
