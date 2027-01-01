/*
=======================================================================================================================================
Created Competition Service
=======================================================================================================================================
Purpose: Tells an organiser their competition is set up. Once per competition.

Its job is to be found in an inbox a week later, so the invite code and join link are the content.
It leads with round 1's date when there is one; otherwise it explains the Ready button.

Who qualifies: organiser with a real email, not already queued for this competition, created
recently, not opted out.
=======================================================================================================================================
*/

const { query } = require('../database');
const { WELCOME_MAX_AGE_DAYS } = require('./emailExpiry');
const { notOptedOutSql, groupFor, getOrCreateToken, unsubscribeLinks } = require('./emailPreference');
const { notArchivedSql } = require('./competitionEngagement');
const { isLmsSql, isMatchdaySql } = require('./gameType');

const EMAIL_TYPE = 'created_comp';

/*
No backfill: competitions that predate this email were written off as 'skipped' rows (2026-08-14),
so the once-ever guard covers them.
*/

/* A function because the tracking row and the template must carry the same subject. */
const subjectFor = (competitionName) => `${competitionName} is ready to share`;

/**
 * Find every organiser who should be told their competition is set up.
 *
 * @param {object} [opts]
 * @param {number} [opts.competition_id] - restrict to one competition, which is what the admin
 *                                         screen always does. Omit to scan them all.
 * @returns {Promise<Array>} candidate rows, each carrying everything buildTemplateData needs
 */
async function findCandidates(opts = {}) {
  const { competition_id = null } = opts;

  const result = await query(`
    SELECT
      c.organiser_id         AS user_id,
      u.email                AS user_email,
      u.display_name         AS user_display_name,
      c.id                   AS competition_id,
      c.name                 AS competition_name,
      c.invite_code,
      c.fixture_service,
      c.game_type,
      c.created_at,

      /* Round 1 specifically: its lock is when joining closes. */
      (SELECT r.lock_time FROM round r
        WHERE r.competition_id = c.id AND r.round_number = 1) AS starts_at

    FROM competition c

    INNER JOIN app_user u
      ON u.id = c.organiser_id
      AND u.email IS NOT NULL
      AND u.email != ''
      AND u.email NOT LIKE '%@lms-guest.com'

    -- Once per competition, ever. Covers sent, failed AND skipped rows, so pressing send twice
    -- does not congratulate the same organiser twice - and so the 16 competitions marked as sent
    -- in Aug 2026 can never come back. This one clause is the whole no-backfill rule now.
    -- Archived competitions get no email at all. See notArchivedSql.
    WHERE ${notArchivedSql('c')}
      /* Named game by game, so a third game stays out until its copy is checked. */
      AND (${isLmsSql('c')} OR ${isMatchdaySql('c')})
      -- Backstop against a cleared email_queue - see WELCOME_MAX_AGE_DAYS.
      AND c.created_at > NOW() - ($3 || ' days')::interval

      AND NOT EXISTS (
        SELECT 1 FROM email_queue eq
        WHERE eq.competition_id = c.id
          AND eq.email_type = '${EMAIL_TYPE}'
      )
      -- Opt-outs, defined once in services/emailPreference.js
      AND ${notOptedOutSql({ userColumn: 'u.id', competitionColumn: 'c.id', groupParam: '$1' })}
      -- Optional competition filter. Passing NULL leaves every competition in.
      AND ($2::int IS NULL OR c.id = $2)

    ORDER BY c.created_at, c.id
  `, [groupFor(EMAIL_TYPE), competition_id, String(WELCOME_MAX_AGE_DAYS)]);

  return result.rows;
}

/**
 * Build the template data one Created Comp email needs.
 *
 * @param {object} candidate - a row from findCandidates
 * @returns {Promise<object>} template data, stored on email_queue.template_data
 */
async function buildTemplateData(candidate) {
  const {
    user_id,
    user_email,
    user_display_name,
    competition_id,
    competition_name,
    invite_code,
    fixture_service,
    starts_at,
    game_type
  } = candidate;

  /* Resolved at queue time, so a queued email still renders correctly later. */
  const token = await getOrCreateToken(user_id);
  const unsubscribe = token ? unsubscribeLinks(token, groupFor(EMAIL_TYPE)) : null;

  return {
    email_tracking_id: `${EMAIL_TYPE}_${competition_id}_${Date.now()}`,
    unsubscribe,
    user_email,
    user_display_name,
    competition_id,
    competition_name,
    invite_code,
    /*
    Whether to include the "press Ready" step. Only fixture-service competitions with no round 1 have
    that button.
    */
    fixture_service: !!fixture_service,
    /* A provisional lock can move after queueing. Accepted: the admin screen queues and sends in one pass. */
    starts_at: starts_at || null,
    /* Left off an LMS row, so its stored data is unchanged from before Matchday. */
    ...(game_type === 'matchday' ? { game_type } : {}),
    user_id
  };
}

/**
 * Queue one Created Comp email, and open its tracking row.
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
      ) VALUES ($1, $2, NULL, '${EMAIL_TYPE}', NOW(), $3, 'pending', 0)
      RETURNING id
    `, [candidate.user_id, candidate.competition_id, JSON.stringify(templateData)]);

    await query(`
      INSERT INTO email_tracking (email_id, user_id, competition_id, email_type, subject)
      VALUES ($1, $2, $3, '${EMAIL_TYPE}', $4)
    `, [
      templateData.email_tracking_id,
      candidate.user_id,
      candidate.competition_id,
      subjectFor(templateData.competition_name)
    ]);

    return { success: true, queue_id: queueResult.rows[0].id, template_data: templateData };
  } catch (error) {
    console.error('createdComp.queueCandidate failed:', { competition_id: candidate.competition_id, error: error.message });
    return { success: false, error: error.message };
  }
}

module.exports = {
  EMAIL_TYPE,
  subjectFor,
  findCandidates,
  buildTemplateData,
  queueCandidate
};
