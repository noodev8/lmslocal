/*
=======================================================================================================================================
Join Blocked Service
=======================================================================================================================================
Purpose: Tells an organiser a real player was turned away because they are at the free limit with no
         credits. One email per organiser, since the limit spans everything they run.

Not a hint: it is an event, it recurs, and it must not wait behind the weekly hint spacing.

Four guards, because an organiser can stay blocked for weeks:
- still blocked at send time, by the join gate's own SQL
- somebody turned away since the last email
- no more than one per COOLDOWN_DAYS
- MAX_EMAILS ever: after that they know, and not spending is their decision
=======================================================================================================================================
*/

const { query } = require('../database');
const { notOptedOutSql, groupFor, getOrCreateToken, unsubscribeLinks } = require('./emailPreference');
const { organiserChargeableCountSql } = require('./botPool');
const { getPlaceUsage, usageLines } = require('./placeUsage');
const { notArchivedSql } = require('./competitionEngagement');

const EMAIL_TYPE = 'join_blocked';

/* Keep equal to the dashboard banner's window, or the email describes something they cannot find. */
const BLOCK_WINDOW_DAYS = 7;

// No organiser gets two of these closer together than this, however many players they lose.
const COOLDOWN_DAYS = 7;

// And no organiser ever gets more than this many in total. See the header.
const MAX_EMAILS = 3;

/* Says what happened to their competition, not what to buy. Keep in step with the dashboard headline. */
const subjectFor = (total, competitionName, competitionCount = 1) => {
  const who = Number(total) === 1 ? 'Someone' : `${total} people`;
  const where = Number(competitionCount) > 1 ? 'your competitions' : competitionName;
  return `${who} tried to join ${where} and couldn't`;
};

/**
 * Find every organiser who is still shut and has lost somebody since we last said so. The competition
 * named is the one that lost the most.
 *
 * @returns {Promise<Array>} candidate rows, each carrying everything buildTemplateData needs
 */
async function findCandidates() {
  const FREE_PLAYER_LIMIT = parseInt(process.env.FREE_PLAYER_LIMIT) || 20;

  const result = await query(`
    WITH recent_blocks AS (
      SELECT
        jb.organiser_id,
        jb.competition_id,
        COUNT(*)            AS block_count,
        MAX(jb.occurred_at) AS last_block
      FROM join_block jb
      WHERE jb.occurred_at > NOW() - ($1 || ' days')::interval
      GROUP BY jb.organiser_id, jb.competition_id
    )
    SELECT DISTINCT ON (rb.organiser_id)
      rb.organiser_id  AS user_id,
      u.email          AS user_email,
      u.display_name   AS user_display_name,
      c.id             AS competition_id,
      c.name           AS competition_name,
      rb.block_count,
      rb.last_block,

      -- Everyone they lost in the window, across every competition. The subject counts people,
      -- not people-in-one-competition, so it needs the organiser-wide figure.
      (SELECT COALESCE(SUM(rb2.block_count), 0)
         FROM recent_blocks rb2
        WHERE rb2.organiser_id = rb.organiser_id) AS total_blocks,

      (SELECT COUNT(*)
         FROM recent_blocks rb3
        WHERE rb3.organiser_id = rb.organiser_id) AS blocked_competition_count

    FROM recent_blocks rb
    JOIN competition c ON c.id = rb.competition_id
    JOIN app_user   u ON u.id = rb.organiser_id

    -- A finished competition cannot take the player anyway, so its blocks are no reason to buy.
    WHERE UPPER(c.status) != 'COMPLETE'
      -- Archived competitions get no email at all. See notArchivedSql.
      AND ${notArchivedSql('c')}

      AND u.email IS NOT NULL
      AND u.email != ''
      AND u.email NOT LIKE '%@lms-guest.com'

      /* Still blocked: at the free limit with no credit. Anyone who has since bought drops out. */
      AND COALESCE(u.paid_credit, 0) < 1
      AND ${organiserChargeableCountSql('c.organiser_id')} >= $2

      -- NEW EVIDENCE: something must have happened since the last one we queued them.
      AND NOT EXISTS (
        SELECT 1 FROM email_queue eq
        WHERE eq.user_id = rb.organiser_id
          AND eq.email_type = '${EMAIL_TYPE}'
          AND eq.created_at >= rb.last_block
      )

      -- COOLDOWN.
      AND NOT EXISTS (
        SELECT 1 FROM email_queue eq
        WHERE eq.user_id = rb.organiser_id
          AND eq.email_type = '${EMAIL_TYPE}'
          AND eq.created_at > NOW() - ($3 || ' days')::interval
      )

      -- LIFETIME CAP. Counts every row whatever its status, so a backlog cleared with "Mark as
      -- sent" spends the allowance rather than hiding from it.
      AND (
        SELECT COUNT(*) FROM email_queue eq
        WHERE eq.user_id = rb.organiser_id
          AND eq.email_type = '${EMAIL_TYPE}'
      ) < $4

      -- Opt-outs, defined once in services/emailPreference.js.
      AND ${notOptedOutSql({ userColumn: 'u.id', competitionColumn: 'c.id', groupParam: '$5' })}

    -- One row per organiser: the competition that lost the most people, most recently.
    ORDER BY rb.organiser_id, rb.block_count DESC, rb.last_block DESC, c.id
  `, [
    String(BLOCK_WINDOW_DAYS),
    FREE_PLAYER_LIMIT,
    String(COOLDOWN_DAYS),
    MAX_EMAILS,
    groupFor(EMAIL_TYPE)
  ]);

  return result.rows;
}

/**
 * Build the template data one join-blocked email needs.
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
    total_blocks,
    blocked_competition_count
  } = candidate;

  // Resolved at queue time so the stored row renders correctly whenever it is drained.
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
    total_blocks: Number(total_blocks),
    /* So the copy can say "your competitions" when several are affected. */
    blocked_competition_count: Number(blocked_competition_count),

    /*
    In the email itself, because it is for organisers who do not open the dashboard. Deliberately does
    not mention that deleting a competition frees places.
    */
    place_usage: usageLines(await getPlaceUsage(user_id))
  };
}

/**
 * Queue one join-blocked email, and open its tracking row.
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
      subjectFor(
        templateData.total_blocks,
        templateData.competition_name,
        templateData.blocked_competition_count
      )
    ]);

    return { success: true, queue_id: queueResult.rows[0].id, template_data: templateData };
  } catch (error) {
    console.error('joinBlocked.queueCandidate failed:', { user_id: candidate.user_id, error: error.message });
    return { success: false, error: error.message };
  }
}

module.exports = {
  EMAIL_TYPE,
  BLOCK_WINDOW_DAYS,
  COOLDOWN_DAYS,
  MAX_EMAILS,
  subjectFor,
  findCandidates,
  buildTemplateData,
  queueCandidate
};
