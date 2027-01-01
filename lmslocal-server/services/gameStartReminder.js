/*
=======================================================================================================================================
Game Start Reminder Service
=======================================================================================================================================
Purpose: Which organiser could start their competition but has not pressed Ready. UNWIRED since
         2026-08-14: an organiser idle for a fortnight ignores email, so a dashboard notice suits better.

Who qualifies:
- fixture-service competition, not COMPLETE, no rounds, ready_at NULL
- created at least REMINDER_AFTER_DAYS ago, nothing sent in the last COOLDOWN_DAYS
- organiser has a real email, not opted out
- pressing Ready now WOULD produce a round, per getCompetitionStartOutlook. Without that we would
  send people to a button that refuses them.
=======================================================================================================================================
*/

const { query } = require('../database');
const { notOptedOutSql, groupFor, getOrCreateToken, unsubscribeLinks } = require('./emailPreference');
const { isLmsSql } = require('./gameType');
const { getCompetitionStartOutlook } = require('./fixtureService');

const EMAIL_TYPE = 'game_start_reminder';

/* Long enough to read as "you seem to have forgotten" rather than "hurry up". */
const REMINDER_AFTER_DAYS = 14;

/* A nudge, so it repeats: whoever missed the first is the one worth reminding. */
const COOLDOWN_DAYS = 7;

/**
 * A function because the tracking row and the template must carry the same subject.
 */
const subjectFor = (competitionName) => `${competitionName} is ready to start`;

/**
 * Find every organiser who could start a competition today and has not. SQL narrows the list, then
 * each one goes through the real start evaluation, which cannot be written as a join.
 *
 * @returns {Promise<Array>} candidate rows, each carrying everything buildTemplateData needs
 */
async function findCandidates() {
  const shortlist = await query(`
    SELECT
      c.organiser_id         AS user_id,
      u.email                AS user_email,
      u.display_name         AS user_display_name,
      c.id                   AS competition_id,
      c.name                 AS competition_name,
      c.invite_code,
      c.created_at,
      (
        SELECT COUNT(*) FROM competition_user cu
        WHERE cu.competition_id = c.id
          AND cu.status = 'active'
          AND cu.user_id != c.organiser_id
      ) AS player_count

    FROM competition c

    INNER JOIN app_user u
      ON u.id = c.organiser_id
      AND u.email IS NOT NULL
      AND u.email != ''
      AND u.email NOT LIKE '%@lms-guest.com'

    WHERE c.fixture_service = true
      -- Last Man Standing's copy: no other game receives it. See isLmsSql.
      AND ${isLmsSql('c')}
      AND UPPER(c.status) != 'COMPLETE'
      AND c.ready_at IS NULL
      AND c.created_at <= NOW() - ($1 || ' days')::interval
      -- First round only. A competition with rounds is already running, whatever ready_at says.
      AND NOT EXISTS (
        SELECT 1 FROM round r WHERE r.competition_id = c.id
      )
      -- Cooldown, not once-ever. Re-eligible a week after the last attempt, sent or failed.
      AND NOT EXISTS (
        SELECT 1 FROM email_queue eq
        WHERE eq.competition_id = c.id
          AND eq.email_type = '${EMAIL_TYPE}'
          AND eq.created_at > NOW() - ($2 || ' days')::interval
      )
      -- Opt-outs, defined once in services/emailPreference.js
      AND ${notOptedOutSql({ userColumn: 'u.id', competitionColumn: 'c.id', groupParam: '$3' })}

    ORDER BY c.created_at, c.id
  `, [String(REMINDER_AFTER_DAYS), String(COOLDOWN_DAYS), groupFor(EMAIL_TYPE)]);

  const candidates = [];

  for (const row of shortlist.rows) {
    /* Evaluates the competition as if Ready had been pressed. */
    const outlook = await getCompetitionStartOutlook({ query }, row.competition_id);
    if (!outlook || !outlook.can_start) continue;

    candidates.push({
      ...row,
      // The kickoff they would be starting on, so the email can name a date rather than nag.
      starts_at: outlook.starts_at,
      fixture_count: outlook.fixtures.length
    });
  }

  return candidates;
}

/**
 * Build the template data one reminder needs.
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
    fixture_count,
    player_count
  } = candidate;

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
    fixture_count,
    // Drives one line of copy: chasing an organiser with nobody signed up yet is a different
    // message from chasing one with a full competition waiting on them.
    player_count: Number(player_count) || 0,
    user_id
  };
}

/**
 * Queue one reminder, and open its tracking row.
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
    console.error('gameStartReminder.queueCandidate failed:', { competition_id: candidate.competition_id, error: error.message });
    return { success: false, error: error.message };
  }
}

module.exports = {
  EMAIL_TYPE,
  REMINDER_AFTER_DAYS,
  COOLDOWN_DAYS,
  subjectFor,
  findCandidates,
  buildTemplateData,
  queueCandidate
};
