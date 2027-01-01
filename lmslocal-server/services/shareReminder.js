/*
=======================================================================================================================================
Share Reminder Service
=======================================================================================================================================
Purpose: Warns an organiser that round 1 is about to lock, which is when JOINING CLOSES. UNWIRED
         since 2026-08-14: with two days left, sharing a link is the least likely thing to help.

Its rules were never agreed. If it is re-wired, treat them as a proposal.
=======================================================================================================================================
*/

const { query } = require('../database');
const { notOptedOutSql, groupFor, getOrCreateToken, unsubscribeLinks } = require('./emailPreference');
const { isLmsSql } = require('./gameType');

const EMAIL_TYPE = 'share_reminder';

/* Enough time to post in a group chat, short enough that "last chance" is true. */
const REMINDER_BEFORE_HOURS = 48;

/* No backfill guard needed: nothing in the past can lock in the next 48 hours. */

/* A function because the tracking row and the template must carry the same subject. */
const subjectFor = (competitionName) => `Last chance to get players into ${competitionName}`;

/**
 * Find every organiser whose round 1 is about to lock.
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
      r.id                   AS round_id,
      r.lock_time            AS starts_at,

      /* Guests and the organiser's own row count, which is why the copy branches at 2 rather than 1. */
      (SELECT COUNT(*) FROM competition_user cu
        WHERE cu.competition_id = c.id AND cu.status = 'active') AS player_count

    FROM competition c

    /* Round 1 specifically: joining only closes once. */
    INNER JOIN round r
      ON r.competition_id = c.id
      AND r.round_number = 1

    INNER JOIN app_user u
      ON u.id = c.organiser_id
      AND u.email IS NOT NULL
      AND u.email != ''
      AND u.email NOT LIKE '%@lms-guest.com'

    WHERE UPPER(c.status) != 'COMPLETE'
      -- Last Man Standing's copy: no other game receives it. See isLmsSql.
      AND ${isLmsSql('c')}
      -- Still open, and closing soon. Both halves matter: past the lock there is nothing to
      -- share, and further out than this it is not yet news.
      AND r.lock_time > NOW()
      AND r.lock_time <= NOW() + ($1 || ' hours')::interval
      -- Once per competition, ever. Round 1 locks once; a second send would be chasing a
      -- deadline that had already gone.
      AND NOT EXISTS (
        SELECT 1 FROM email_queue eq
        WHERE eq.competition_id = c.id
          AND eq.email_type = '${EMAIL_TYPE}'
      )
      -- Opt-outs, defined once in services/emailPreference.js
      AND ${notOptedOutSql({ userColumn: 'u.id', competitionColumn: 'c.id', groupParam: '$2' })}
      -- Optional competition filter. Passing NULL leaves every competition in.
      AND ($3::int IS NULL OR c.id = $3)

    ORDER BY r.lock_time, c.id
  `, [REMINDER_BEFORE_HOURS, groupFor(EMAIL_TYPE), competition_id]);

  return result.rows;
}

/**
 * Build the template data one Share reminder needs.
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
    starts_at,
    player_count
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
    starts_at,
    player_count: parseInt(player_count, 10) || 0,
    user_id
  };
}

/**
 * Queue one Share reminder, and open its tracking row.
 *
 * @param {object} candidate - a row from findCandidates
 * @returns {Promise<{success: boolean, queue_id?: number, template_data?: object, error?: string}>}
 */
async function queueCandidate(candidate) {
  try {
    const templateData = await buildTemplateData(candidate);

    /* Carried so the send can be checked against the deadline it warned about. */
    const queueResult = await query(`
      INSERT INTO email_queue (
        user_id, competition_id, round_id, email_type,
        scheduled_send_at, template_data, status, attempts
      ) VALUES ($1, $2, $3, '${EMAIL_TYPE}', NOW(), $4, 'pending', 0)
      RETURNING id
    `, [
      candidate.user_id,
      candidate.competition_id,
      candidate.round_id,
      JSON.stringify(templateData)
    ]);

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
    console.error('shareReminder.queueCandidate failed:', { competition_id: candidate.competition_id, error: error.message });
    return { success: false, error: error.message };
  }
}

module.exports = {
  EMAIL_TYPE,
  REMINDER_BEFORE_HOURS,
  subjectFor,
  findCandidates,
  buildTemplateData,
  queueCandidate
};
