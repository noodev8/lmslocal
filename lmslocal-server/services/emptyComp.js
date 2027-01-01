/*
=======================================================================================================================================
Empty Competition Service
=======================================================================================================================================
Purpose: Which organiser set up a competition that nobody joined. One email per competition, ever.

Chosen over chasing dormant signups (2026-08-18): creating a competition shows real intent.

Who qualifies:
- created more than NUDGE_AFTER_DAYS ago, not COMPLETE, nobody joined but the organiser
- organiser has a real email, not already queued for this competition, not opted out
=======================================================================================================================================
*/

const { query } = require('../database');
const { ONE_OFF_WINDOW_DAYS } = require('./emailExpiry');
const { notOptedOutSql, groupFor, getOrCreateToken, unsubscribeLinks } = require('./emailPreference');
const { notArchivedSql } = require('./competitionEngagement');
const { isLmsSql, isMatchdaySql } = require('./gameType');

const EMAIL_TYPE = 'empty_comp';

/* Long enough not to chase somebody still getting round to sharing it (Andreas, 2026-08-18). */
const NUDGE_AFTER_DAYS = 7;

/*
Empty means nobody BUT the organiser. Excluded by id, not by allowing a count of one: that one
could be a real player, and "nobody has joined" would be untrue.
*/

/* Bots are not counted, guests are. Both end @lms-guest.com; only the bot_ prefix tells them apart. */
const BOT_EMAIL_LIKE = 'bot_%@lms-guest.com';

/* A question, not a verdict: "nobody has joined" reads as a scolding. */
const subjectFor = (competitionName) => `Still planning to run ${competitionName}?`;

/**
 * Find every competition that was set up and never filled.
 *
 * @param {object} [opts]
 * @param {number} [opts.competition_id] - restrict to one competition, which is what the admin
 *                                         screen does when a competition is picked. Omit to scan
 *                                         them all, which is how the focus card counts.
 * @returns {Promise<Array>} candidate rows, each carrying everything buildTemplateData needs
 */
async function findCandidates(opts = {}) {
  const { competition_id = null } = opts;

  const result = await query(`
    SELECT
      c.organiser_id AS user_id,
      u.email        AS user_email,
      u.display_name AS user_display_name,
      c.id           AS competition_id,
      c.name         AS competition_name,
      c.invite_code,
      c.created_at,

      /* Always nought here; returned so the operator sees the number. */
      (SELECT COUNT(*) FROM competition_user cu
         JOIN app_user au ON au.id = cu.user_id
        WHERE cu.competition_id = c.id
          AND cu.user_id != c.organiser_id
          AND au.email NOT LIKE $3) AS joiner_count

    FROM competition c
    JOIN app_user u ON u.id = c.organiser_id

    WHERE UPPER(c.status) != 'COMPLETE'
      -- Archived competitions get no email at all. See notArchivedSql.
      AND ${notArchivedSql('c')}
      -- Both games since 2026-11-26: nothing in the rule or the copy is game-specific. Named game
      -- by game, so a third game stays out until someone has checked it.
      AND (${isLmsSql('c')} OR ${isMatchdaySql('c')})

      -- Old enough to have been shared by now. See NUDGE_AFTER_DAYS.
      AND c.created_at < NOW() - ($1 || ' days')::interval
      -- ...and not long after. See ONE_OFF_WINDOW_DAYS.
      AND c.created_at > NOW() - ($1 || ' days')::interval - ($5 || ' days')::interval

      -- Nobody answered. The organiser's own row is excluded by id, not allowed for by a
      -- threshold, so "nobody has joined" in the copy is exactly true rather than nearly true.
      -- Bots excluded, guests counted - see BOT_EMAIL_LIKE, where getting this backwards silently
      -- costs the email either its whole purpose or its honesty.
      AND NOT EXISTS (
        SELECT 1 FROM competition_user cu
          JOIN app_user au ON au.id = cu.user_id
         WHERE cu.competition_id = c.id
           AND cu.user_id != c.organiser_id
           AND au.email NOT LIKE $3
      )

      AND u.email IS NOT NULL
      AND u.email != ''
      -- The ORGANISER's own address, so this excludes guests as well as bots on purpose: neither
      -- can receive email, and a guest account cannot create a competition anyway.
      AND u.email NOT LIKE '%@lms-guest.com'

      -- Once per competition, ever. Covers sent, failed AND skipped rows, so the backlog cleared
      -- with "Mark as sent" before the first send can never come back, and so an organiser who
      -- ignores this is not asked twice. One nudge is the whole promise; a second is nagging
      -- somebody about a competition they have evidently thought better of.
      AND NOT EXISTS (
        SELECT 1 FROM email_queue eq
        WHERE eq.competition_id = c.id
          AND eq.email_type = '${EMAIL_TYPE}'
      )

      -- Opt-outs, defined once in services/emailPreference.js.
      AND ${notOptedOutSql({ userColumn: 'u.id', competitionColumn: 'c.id', groupParam: '$2' })}

      -- Scope, when the admin screen has a competition picked.
      AND ($4::int IS NULL OR c.id = $4::int)

    ORDER BY c.created_at, c.id
  `, [String(NUDGE_AFTER_DAYS), groupFor(EMAIL_TYPE), BOT_EMAIL_LIKE, competition_id, String(ONE_OFF_WINDOW_DAYS)]);

  return result.rows;
}

/**
 * Build the template data one empty-competition email needs.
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
    joiner_count
  } = candidate;

  /* Resolved at queue time, so a queued email still renders correctly later. */
  const token = await getOrCreateToken(user_id);
  const unsubscribe = token ? unsubscribeLinks(token, groupFor(EMAIL_TYPE)) : null;

  return {
    email_tracking_id: `${EMAIL_TYPE}_${competition_id}_${Date.now()}`,
    unsubscribe,
    user_email,
    user_display_name,
    user_id,
    competition_id,
    competition_name,
    invite_code,
    joiner_count: Number(joiner_count)
  };
}

/**
 * Queue one empty-competition email, and open its tracking row.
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
    console.error('emptyComp.queueCandidate failed:', { competition_id: candidate.competition_id, error: error.message });
    return { success: false, error: error.message };
  }
}

module.exports = {
  EMAIL_TYPE,
  subjectFor,
  NUDGE_AFTER_DAYS,
  findCandidates,
  buildTemplateData,
  queueCandidate
};
