/*
=======================================================================================================================================
API Route: admin/send-emails
=======================================================================================================================================
Method: POST
Purpose: Sends an email to everyone who qualifies, or to the named recipients among them.

- competition_id is optional even on scoped emails: omitted means everywhere.
- recipients can only narrow the qualifying list, never add to it. The admin screen always sends it.
- Anyone in the quiet period is marked as sent, not emailed: services/emailQuiet.js.
- test_mode defaults to TRUE: one copy to the test address, nothing queued, because a queue row
  would make those people ineligible for the real send.
- push defaults to FALSE and follows a sent email. In test mode it goes to the admin's own phone.
=======================================================================================================================================
Request Payload:
{
  "email_type": "pick_reminder",       // string, required - which outline email
  "competition_id": 210,               // integer, optional - narrows scoped emails; null = all
  "test_mode": true,                   // boolean, optional - defaults to true
  "expected_count": 3,                 // integer, optional - refuses a live send if it has moved
  "recipients": [                      // array, optional - send to only these, omit for everyone
    { "user_id": 41, "competition_id": 172 }
  ],
  "push": true                         // boolean, optional - also push to the app; defaults to false
}

Success Response (ALWAYS HTTP 200):
{
  "return_code": "SUCCESS",
  "test_mode": true,                   // boolean, what actually happened
  "sent_count": 1,                     // integer, emails accepted by Resend
  "failed_count": 0,                   // integer, sends that came back with an error
  "skipped_count": 2,                  // integer, marked as sent by magic send, live mode only
  "candidate_count": 3,                // integer, who qualified
  "sent_to": "aandreou25@gmail.com",   // string or null, set in test mode only
  "push_sent_count": 1,                // integer, people (live) or devices (test) a push reached;
                                       //   absent when no push was asked for
  "push_failed_count": 0,              // integer, same units, absent when no push was asked for
  "message": "..."                     // string, plain summary for the screen
}

Error Response (ALWAYS HTTP 200):
{
  "return_code": "NO_RECIPIENTS",
  "message": "Nobody currently qualifies for this email."
}
=======================================================================================================================================
Return Codes:
"SUCCESS"
"NO_RECIPIENTS"
"COUNT_CHANGED"
"VALIDATION_ERROR"
"UNSUPPORTED_EMAIL_TYPE"
"UNAUTHORIZED"
"TOKEN_EXPIRED"
"SERVER_ERROR"
=======================================================================================================================================
*/

const express = require('express');
const { verifyAdminToken } = require('../../middleware/admin-auth');
const { entryFor } = require('../../services/emailCatalog');
const { sendTest, sendToAll } = require('../../services/emailSweep');
const { sendTestPush } = require('../../services/emailPush');
const { logApiCall } = require('../../utils/apiLogger');
const { findRecentlyEmailed, wouldSend } = require('../../services/emailQuiet');

const router = express.Router();

router.post('/', verifyAdminToken, async (req, res) => {
  logApiCall('admin/send-emails');

  try {
    const { email_type, competition_id, test_mode, expected_count, recipients, push } = req.body;

    const entry = entryFor(email_type);

    if (!entry) {
      return res.json({
        return_code: 'UNSUPPORTED_EMAIL_TYPE',
        message: `${email_type || 'That email'} is not wired up yet.`
      });
    }

    if (competition_id !== undefined && competition_id !== null && !Number.isInteger(competition_id)) {
      return res.json({
        return_code: 'VALIDATION_ERROR',
        message: 'competition_id must be an integer when given'
      });
    }

    /* Omitted means everyone who qualifies anywhere. */
    const scopeId = entry.scoped && Number.isInteger(competition_id) ? competition_id : null;

    // Absent means test. Only an explicit false goes live.
    const testMode = test_mode !== false;

    // Absent means no push. Only an explicit true, on an email that has one.
    const withPush = push === true && typeof entry.push === 'function';

    const candidates = await entry.service.findCandidates(scopeId ? { competition_id: scopeId } : {});

    /*
    Matched on user_id AND competition_id, because one person can be waiting once per competition.
    Applied after findCandidates, so a stale tick cannot bring back someone who no longer qualifies.
    */
    let targets = candidates;

    if (Array.isArray(recipients) && recipients.length > 0) {
      const wanted = new Set(recipients.map((r) => `${r.user_id}:${r.competition_id ?? 'null'}`));
      targets = candidates.filter((c) => wanted.has(`${c.user_id}:${c.competition_id ?? 'null'}`));
    }

    /*
    With no list, the count the operator reviewed must still be right. Compared with who would actually
    be emailed, which is what the screen shows.
    */
    if (!testMode && !Array.isArray(recipients) && Number.isInteger(expected_count)) {
      const onScreen = wouldSend(entry, candidates, await findRecentlyEmailed()).length;
      if (expected_count !== onScreen) {
        return res.json({
          return_code: 'COUNT_CHANGED',
          message: `${expected_count} ${expected_count === 1 ? 'was' : 'were'} on screen but ${onScreen} qualify now. Refresh and look again.`,
          expected_count,
          actual_count: onScreen
        });
      }
    }

    if (targets.length === 0) {
      return res.json({
        return_code: 'NO_RECIPIENTS',
        message: candidates.length === 0
          ? 'Nobody currently qualifies for this email.'
          : 'None of those recipients still qualify. Refresh and look again.',
        candidate_count: 0,
        sent_count: 0,
        failed_count: 0,
        test_mode: testMode
      });
    }

    // ===============================================================================
    // TEST MODE - one email, to the test address, nothing written
    // ===============================================================================
    if (testMode) {
      const first = targets[0];

      const result = await sendTest(entry, first);

      /* To the signed-in admin's phone. Sent even if the test email failed: they are separate checks. */
      let pushNote = '';
      let pushCounts = {};
      if (withPush) {
        const testPush = await sendTestPush(entry, result.templateData, req.admin.id);
        pushCounts = { push_sent_count: testPush.sent, push_failed_count: testPush.devices - testPush.sent };
        pushNote = testPush.error
          ? ` Test push failed: ${testPush.error}.`
          : testPush.devices === 0
            ? ' No test push: your account has no app device registered.'
            : ` Test push sent to ${testPush.sent} of your ${testPush.devices} device${testPush.devices === 1 ? '' : 's'}`
              + (testPush.reasons ? ` (failed: ${testPush.reasons.join('; ')}).` : '.');
      }

      if (!result.success) {
        console.error('admin/send-emails test send failed:', result.error);
        return res.json({
          return_code: 'SUCCESS',
          test_mode: true,
          candidate_count: targets.length,
          sent_count: 0,
          failed_count: 1,
          sent_to: null,
          ...pushCounts,
          message: `Test send failed: ${result.error}.${pushNote}`
        });
      }

      return res.json({
        return_code: 'SUCCESS',
        test_mode: true,
        candidate_count: targets.length,
        sent_count: 1,
        failed_count: 0,
        sent_to: process.env.EMAIL_TEST_RECIPIENT || 'aandreou25@gmail.com',
        ...pushCounts,
        message: `Test copy of ${first.user_display_name}'s email sent. ${targets.length} real recipient${targets.length === 1 ? '' : 's'} untouched.${pushNote}`
      });
    }

    // ===============================================================================
    // LIVE MODE - queue everyone, then send
    // ===============================================================================
    /* No cap: the operator has already confirmed the number. */
    const {
      sent: sentCount,
      failed: failedCount,
      skipped: skippedCount,
      pushed: pushedCount,
      push_failed: pushFailedCount
    } = await sendToAll(entry, targets, { push: withPush });

    /* Reported separately, or a send to fewer people than expected looks like a failure. */
    return res.json({
      return_code: 'SUCCESS',
      test_mode: false,
      candidate_count: targets.length,
      sent_count: sentCount,
      failed_count: failedCount,
      skipped_count: skippedCount,
      sent_to: null,
      ...(withPush ? { push_sent_count: pushedCount, push_failed_count: pushFailedCount } : {}),
      message: `Sent ${sentCount} of ${targets.length}`
        + (skippedCount > 0 ? `, ${skippedCount} marked as sent (emailed in the last 48 hours)` : '')
        + (failedCount > 0 ? `, ${failedCount} failed` : '')
        + '.'
        + (withPush
          ? ` Pushed to ${pushedCount} with the app${pushFailedCount > 0 ? `, ${pushFailedCount} push${pushFailedCount === 1 ? '' : 'es'} failed` : ''}.`
          : '')
    });

  } catch (error) {
    console.error('admin/send-emails error:', { error: error.message, stack: error.stack });
    return res.json({
      return_code: 'SERVER_ERROR',
      // The one failure the operator fixes by sending from somewhere else - say so on screen.
      message: error.code === 'LOCAL_LINKS' ? error.message : 'Send failed. Check the server log.'
    });
  }
});

module.exports = router;
