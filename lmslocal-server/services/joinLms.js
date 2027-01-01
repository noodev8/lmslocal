/*
=======================================================================================================================================
Join LMS Service
=======================================================================================================================================
Purpose: Who gets "welcome to LMS Local": somebody who signed up and has started nothing.

Who qualifies:
- signed up more than SETTLING_HOURS ago, and recently enough to still be a welcome
- in no competition and organiser of none
- real email, never queued this before, not opted out

Platform-wide, so competition_id is NULL on both the queue and tracking rows.
=======================================================================================================================================
*/

const { query } = require('../database');
const { WELCOME_MAX_AGE_DAYS } = require('./emailExpiry');
const { notOptedOutSql, groupFor, getOrCreateToken, unsubscribeLinks } = require('./emailPreference');

const EMAIL_TYPE = 'join_lms';

/*
ONE WELCOME, NOT TWO (2026-08-14): anyone who joined or created a competition is welcomed by that
email instead. Checked against the competition tables, NOT email_queue, so the order emails are
sent in cannot change the answer.
*/

/*
How long before we conclude they are not going to start anything. 24 hours covered 90% of everyone
who ever did, across 219 accounts.
*/
const SETTLING_HOURS = 24;

/*
No backfill: accounts that predate this email were written off as 'skipped' rows (2026-08-14), so
the once-ever guard covers them.
*/

/* A constant because the tracking row and the template must carry the same subject. */
const SUBJECT = 'Welcome to LMS Local';

/**
 * Find every user who should get the Join LMS welcome. Any competition_id is ignored.
 *
 * @returns {Promise<Array>} candidate rows, each carrying everything buildTemplateData needs
 */
async function findCandidates() {
  const result = await query(`
    SELECT
      u.id           AS user_id,
      u.email        AS user_email,
      u.display_name AS user_display_name,
      u.created_at

    FROM app_user u

    WHERE u.email IS NOT NULL
      AND u.email != ''
      -- Covers guests and bots in one test; every bot address ends this way by construction
      -- (see services/botPool.js), which is what already keeps player email away from them.
      AND u.email NOT LIKE '%@lms-guest.com'

      -- Long enough after signing up to know whether they were going to start anything. See
      -- SETTLING_HOURS: registration itself cannot tell us, so the question is asked later.
      AND u.created_at < NOW() - ($1 || ' hours')::interval
      -- Backstop against a cleared email_queue - see WELCOME_MAX_AGE_DAYS.
      AND u.created_at > NOW() - ($3 || ' days')::interval

      -- One welcome, not two. Anyone who joined or created a competition is welcomed by THAT
      -- email instead. Read off the competition tables rather than off email_queue on purpose,
      -- so no processing order can produce a different answer - see the note by SETTLING_HOURS.
      -- Any membership counts, whatever its status: somebody knocked out of the only competition
      -- they were ever in has still started, and does not want welcoming to the platform now.
      AND NOT EXISTS (
        SELECT 1 FROM competition_user cu
        WHERE cu.user_id = u.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM competition c
        WHERE c.organiser_id = u.id
      )

      -- Once only, ever. Covers sent, failed AND skipped rows, so pressing send twice does not
      -- welcome the same person twice - and so the 216 pre-existing accounts marked as sent in
      -- Aug 2026 can never come back. This one clause is the whole no-backfill rule now.
      AND NOT EXISTS (
        SELECT 1 FROM email_queue eq
        WHERE eq.user_id = u.id
          AND eq.email_type = '${EMAIL_TYPE}'
      )
      -- Opt-outs, defined once in services/emailPreference.js. There is no competition to mute
      -- here, so the per-competition arm of that test is passed a NULL it can never match.
      AND ${notOptedOutSql({ userColumn: 'u.id', competitionColumn: 'NULL::int', groupParam: '$2' })}

    ORDER BY u.created_at, u.id
  `, [String(SETTLING_HOURS), groupFor(EMAIL_TYPE), String(WELCOME_MAX_AGE_DAYS)]);

  return result.rows;
}

/**
 * Build the template data one Join LMS email needs.
 *
 * @param {object} candidate - a row from findCandidates
 * @returns {Promise<object>} template data, stored on email_queue.template_data
 */
async function buildTemplateData(candidate) {
  const { user_id, user_email, user_display_name } = candidate;

  /* Resolved at queue time, so a queued email still renders correctly later. */
  const token = await getOrCreateToken(user_id);
  const unsubscribe = token ? unsubscribeLinks(token, groupFor(EMAIL_TYPE)) : null;

  return {
    email_tracking_id: `${EMAIL_TYPE}_${user_id}_${Date.now()}`,
    unsubscribe,
    user_email,
    user_display_name,
    user_id
  };
}

/**
 * Queue one Join LMS email, and open its tracking row. competition_id is NULL, not 0, which
 * email_preference uses to mean a global preference.
 *
 * @param {object} candidate - a row from findCandidates
 * @returns {Promise<{success: boolean, queue_id?: number, template_data?: object, error?: string}>}
 */
async function queueCandidate(candidate) {
  try {
    const templateData = await buildTemplateData(candidate);

    const queueResult = await query(`
      INSERT INTO email_queue (
        user_id, competition_id, round_id, email_type,
        scheduled_send_at, template_data, status, attempts
      ) VALUES ($1, NULL, NULL, '${EMAIL_TYPE}', NOW(), $2, 'pending', 0)
      RETURNING id
    `, [candidate.user_id, JSON.stringify(templateData)]);

    await query(`
      INSERT INTO email_tracking (email_id, user_id, competition_id, email_type, subject)
      VALUES ($1, $2, NULL, '${EMAIL_TYPE}', $3)
    `, [templateData.email_tracking_id, candidate.user_id, SUBJECT]);

    return { success: true, queue_id: queueResult.rows[0].id, template_data: templateData };
  } catch (error) {
    console.error('joinLms.queueCandidate failed:', { user_id: candidate.user_id, error: error.message });
    return { success: false, error: error.message };
  }
}

module.exports = {
  EMAIL_TYPE,
  SUBJECT,
  findCandidates,
  buildTemplateData,
  queueCandidate
};
