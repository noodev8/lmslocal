/*
=======================================================================================================================================
API Route: admin/mark-emails-sent
=======================================================================================================================================
Method: POST
Purpose: Marks people who qualify for an email as dealt with, WITHOUT sending anything.

Bulk (no recipients): expected_count is required and must still be right, or COUNT_CHANGED.
Selected (recipients given): matched on user_id AND competition_id, because one person can be
waiting once per competition.
=======================================================================================================================================
Request Payload:
{
  "email_type": "welcome",             // string, required - which outline email
  "competition_id": 172,               // integer, optional - narrows scoped emails; null = all
  "recipients": [                      // array, optional - omit for the bulk grain
    { "user_id": 41, "competition_id": 172 }
  ],
  "expected_count": 3,                 // integer, required for bulk - the count on screen
  "reason": "Joined before the email existed"   // string, optional - stored on the row
}

Success Response (ALWAYS HTTP 200):
{
  "return_code": "SUCCESS",
  "marked": 3,                         // integer, rows written
  "still_waiting": 0,                  // integer, fresh count after marking
  "message": "..."                     // string, plain summary for the screen
}

Error Response (ALWAYS HTTP 200):
{
  "return_code": "COUNT_CHANGED",
  "message": "3 were on screen but 4 qualify now. Refresh and look again.",
  "expected_count": 3,
  "actual_count": 4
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
const { markSkipped } = require('../../services/emailSkip');
const { logApiCall } = require('../../utils/apiLogger');

const router = express.Router();

router.post('/', verifyAdminToken, async (req, res) => {
  logApiCall('admin/mark-emails-sent');

  try {
    const { email_type, competition_id, recipients, expected_count, reason } = req.body;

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

    const scopeId = entry.scoped ? competition_id ?? null : null;

    const candidates = await entry.service.findCandidates(scopeId ? { competition_id: scopeId } : {});

    if (candidates.length === 0) {
      return res.json({
        return_code: 'NO_RECIPIENTS',
        message: 'Nobody currently qualifies for this email, so there is nothing to mark.',
        marked: 0,
        still_waiting: 0
      });
    }

    // ===============================================================================
    // Narrow to the ticked recipients, or take everyone
    // ===============================================================================
    let toMark = candidates;

    if (Array.isArray(recipients)) {
      if (recipients.length === 0) {
        return res.json({
          return_code: 'VALIDATION_ERROR',
          message: 'No recipients were selected.'
        });
      }

      // Pair, not user_id - see the header for why.
      const wanted = new Set(
        recipients.map((r) => `${r.user_id}:${r.competition_id ?? 'null'}`)
      );
      toMark = candidates.filter((c) => wanted.has(`${c.user_id}:${c.competition_id ?? 'null'}`));

      if (toMark.length === 0) {
        return res.json({
          return_code: 'NO_RECIPIENTS',
          message: 'None of those recipients still qualify. Refresh and look again.',
          marked: 0,
          still_waiting: candidates.length
        });
      }
    } else {
      /* An action bigger than the one the operator reviewed must not go through. */
      if (!Number.isInteger(expected_count)) {
        return res.json({
          return_code: 'VALIDATION_ERROR',
          message: 'expected_count is required when marking everyone.'
        });
      }

      if (expected_count !== candidates.length) {
        return res.json({
          return_code: 'COUNT_CHANGED',
          message: `${expected_count} ${expected_count === 1 ? 'was' : 'were'} on screen but ${candidates.length} qualify now. Refresh and look again.`,
          expected_count,
          actual_count: candidates.length
        });
      }
    }

    const { marked, still_waiting } = await markSkipped(entry, email_type, toMark, {
      competition_id: scopeId,
      reason
    });

    return res.json({
      return_code: 'SUCCESS',
      marked,
      still_waiting,
      message: `Marked ${marked} as sent. No email was delivered${still_waiting > 0 ? `, ${still_waiting} still waiting` : ''}.`
    });

  } catch (error) {
    console.error('admin/mark-emails-sent error:', { error: error.message, stack: error.stack });
    return res.json({
      return_code: 'SERVER_ERROR',
      message: 'Could not mark those as sent. Check the server log.'
    });
  }
});

module.exports = router;
