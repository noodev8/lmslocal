/*
=======================================================================================================================================
API Route: admin/preview-email
=======================================================================================================================================
Method: POST
Purpose: Shows who an email would go to and what it would look like, without sending or queuing.

The sample is the FIRST candidate's copy; every recipient's differs.
=======================================================================================================================================
Request Payload:
{
  "email_type": "pick_reminder",       // string, required - which outline email
  "competition_id": 210                // integer, optional - narrows scoped emails; null = all
}

Success Response (ALWAYS HTTP 200):
{
  "return_code": "SUCCESS",
  "recipient_count": 3,                // integer, how many a live send would email - quiet period
                                       //   already taken off, as are their rows below
  "recipients": [                      // array, capped at MAX_LISTED, or MAX_LISTED_SCOPED on a
                                       //   scoped email type
    {
      "user_id": 862,                  // integer
      "email": "player@example.com",   // string
      "display_name": "Brookfield",    // string
      "round_number": 1,               // integer or null, only meaningful for round-based emails
      "missed_pick": false,            // boolean or null, null when the email has no pick behind it
      "is_organiser": false,           // boolean or null, null when the email does not answer it
      "has_app": true                  // boolean or null, null when the email sends no push
    }
  ],
  "app_count": 2,                      // integer or null - of recipient_count, how many would also
                                       //   get a push; null when the email sends no push
  "truncated": false,                  // boolean, true if more recipients than listed
  "since_label": "Joined",             // string, heading for the `since` column on this email
  "sample": {                          // object or null, null when nobody qualifies
    "for_email": "player@example.com", // string, whose copy this is
    "subject": "...",                  // string
    "html": "<!DOCTYPE html>..."       // string, the real template output
  }
}

Error Response (ALWAYS HTTP 200):
{
  "return_code": "VALIDATION_ERROR",
  "message": "Descriptive error message"
}
=======================================================================================================================================
Return Codes:
"SUCCESS"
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
const { logApiCall } = require('../../utils/apiLogger');
const { findRecentlyEmailed, wouldSend } = require('../../services/emailQuiet');
const { usersWithApp } = require('../../services/emailPush');

const router = express.Router();

/*
Which column a service used to say when a candidate became one. Services name it for their own
trigger, so take whichever is present, in this order.
*/
const SINCE_COLUMNS = [
  'settled_at',
  'last_kickoff',
  'last_block',
  'finished_at',
  'lock_time',
  'starts_at',
  'joined_at',
  'created_at'
];

/* created_comp carries both starts_at and created_at, and the column must say how long it has waited. */
const SINCE_OVERRIDES = {
  created_comp: 'created_at'
};

/** The trigger timestamp a candidate carries, or null. */
const sinceOf = (candidate, emailType) => {
  const override = SINCE_OVERRIDES[emailType];
  if (override && candidate[override] != null) return candidate[override];

  const column = SINCE_COLUMNS.find((c) => candidate[c] != null);
  return column ? candidate[column] : null;
};

/* The heading for that column, per email. Absent means "When". */
const SINCE_LABELS = {
  pick_reminder: 'Locks',                     // round 1 lock time, ahead: "in 31 hours"
  results: 'Settled',                         // when the round was settled
  game_complete: 'Finished',                  // when the competition ended
  welcome: 'Joined',                          // when they joined the competition
  created_comp: 'Created',                    // when the competition was made - see SINCE_OVERRIDES
  join_lms: 'Signed up',                      // when the account was created
  result_reminder: 'Last kickoff',            // the round's last kickoff, now played
  fixture_reminder: 'Settled',                // when their last round was settled
  empty_comp: 'Created',                      // when the competition was created
  promote_competition: 'Created',             // hints all hang off the competition's creation
  update_scores_mid_round_tip: 'Created',
  personal_names_tip: 'Created',
  join_blocked: 'Last blocked'                // the most recent join we turned away
};

/*
On a scoped email the list is what the operator ticks, so a low cap would make people unreachable.
On a platform-wide one it is only a sanity check. Keyed on the email type, not on whether a
competition was passed.
*/
const MAX_LISTED = 50;
const MAX_LISTED_SCOPED = 1000;

router.post('/', verifyAdminToken, async (req, res) => {
  logApiCall('admin/preview-email');

  try {
    const { email_type, competition_id, include_sample } = req.body;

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

    /* Omitting competition_id previews across every competition. */
    const scopeId = entry.scoped && Number.isInteger(competition_id) ? competition_id : null;

    /* Less the quiet period, so this is who a send would email. */
    const candidates = wouldSend(
      entry,
      await entry.service.findCandidates(scopeId ? { competition_id: scopeId } : {}),
      await findRecentlyEmailed()
    );

    const listCap = entry.scoped ? MAX_LISTED_SCOPED : MAX_LISTED;

    // Nobody qualifies. Still a success - the screen shows a count of zero and disables send.
    if (candidates.length === 0) {
      return res.json({
        return_code: 'SUCCESS',
        recipient_count: 0,
        recipients: [],
        truncated: false,
        app_count: entry.push ? 0 : null,
        sample: null
      });
    }

    /* Over every candidate, not just those listed. Null, not empty, when the email has no push. */
    const withApp = entry.push ? await usersWithApp(candidates.map((c) => c.user_id)) : null;

    /* From real data: buildTemplateData writes nothing. */
    let sample = null;
    if (include_sample !== false) {
      const first = candidates[0];
      const templateData = await entry.service.buildTemplateData(first);
      const built = entry.build(first.user_email, templateData);
      sample = {
        for_email: first.user_email,
        subject: built.subject,
        html: built.html
      };
    }

    return res.json({
      return_code: 'SUCCESS',
      recipient_count: candidates.length,
      recipients: candidates.slice(0, listCap).map((c) => ({
        user_id: c.user_id,
        email: c.user_email,
        display_name: c.user_display_name,
        /* Needed to identify a recipient: the same person can appear once per competition. */
        competition_id: c.competition_id ?? null,
        competition_name: c.competition_name ?? null,
        /* When this candidate became one, or the deadline ahead of them on a pick reminder. */
        since: sinceOf(c, email_type),
        // Present only on round-based emails; null on the platform-wide ones.
        round_number: c.round_number ?? null,
        /* NULL, not false, when the email has no pick behind it. */
        missed_pick: c.chosen_team === undefined || c.chosen_team === null
          ? null
          : c.chosen_team === 'NO-PICK',
        /* NULL, not false, when the service does not say. */
        is_organiser: c.is_organiser === undefined || c.is_organiser === null
          ? null
          : c.is_organiser === true,
        // Would get a push with the email. Same null convention as the two above.
        has_app: withApp ? withApp.has(c.user_id) : null
      })),
      truncated: candidates.length > listCap,
      app_count: withApp ? candidates.filter((c) => withApp.has(c.user_id)).length : null,
      // Heading for the `since` column - see SINCE_LABELS. One per response: a preview is
      // always one email type, so every row in it is measuring the same thing.

      since_label: SINCE_LABELS[email_type] || 'When',
      sample
    });

  } catch (error) {
    console.error('admin/preview-email error:', { error: error.message, stack: error.stack });
    return res.json({
      return_code: 'SERVER_ERROR',
      message: 'Could not build the preview.'
    });
  }
});

module.exports = router;
