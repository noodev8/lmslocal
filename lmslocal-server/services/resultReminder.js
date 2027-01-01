/*
=======================================================================================================================================
Result Reminder Service
=======================================================================================================================================
Purpose: Which organiser has a played round they have not settled, leaving the competition frozen.

Who qualifies:
- fixture_service = false; otherwise we supply the results
- the latest round has an unprocessed fixture, and every kickoff was REMINDER_AFTER_HOURS ago
- competition not COMPLETE, with at least two active players
- nothing sent in the last COOLDOWN_DAYS; organiser has a real email, not opted out

Results entered but not processed still qualify: the competition is just as frozen.
=======================================================================================================================================
*/

const { query } = require('../database');
const { notOptedOutSql, groupFor, getOrCreateToken, unsubscribeLinks } = require('./emailPreference');
const { notArchivedSql } = require('./competitionEngagement');
const { isLmsSql } = require('./gameType');

const EMAIL_TYPE = 'result_reminder';

/*
From the last kickoff. Clears a Saturday afternoon round by early Monday, without arriving while
matches are being played.
*/
const REMINDER_AFTER_HOURS = 36;

/* A nudge, so it repeats: the competition stays frozen until somebody acts. */
const COOLDOWN_DAYS = 7;

/**
 * A function because the tracking row and the template must carry the same subject.
 */
const subjectFor = (competitionName) => `${competitionName} is waiting on results`;

/**
 * Find every organiser sitting on a played round they have not settled.
 *
 * @returns {Promise<Array>} candidate rows, each carrying everything buildTemplateData needs
 */
async function findCandidates() {
  const result = await query(`
    SELECT
      c.organiser_id          AS user_id,
      u.email                 AS user_email,
      u.display_name          AS user_display_name,
      c.id                    AS competition_id,
      c.name                  AS competition_name,
      last_round.round_number,
      last_round.fixture_count,
      last_round.unprocessed_count,
      last_round.results_entered,
      last_round.last_kickoff,
      (
        SELECT COUNT(*) FROM competition_user cu
        WHERE cu.competition_id = c.id
          AND cu.status = 'active'
          AND cu.user_id != c.organiser_id
      ) AS active_player_count

    FROM competition c

    INNER JOIN app_user u
      ON u.id = c.organiser_id
      AND u.email IS NOT NULL
      AND u.email != ''
      AND u.email NOT LIKE '%@lms-guest.com'

    /*
    LATERAL, so the aggregates run for the latest round only. results_entered counts results whether
    or not they are processed.
    */
    INNER JOIN LATERAL (
      SELECT
        r.id,
        r.round_number,
        COUNT(f.id)                                      AS fixture_count,
        COUNT(f.id) FILTER (WHERE f.processed IS NULL)   AS unprocessed_count,
        COUNT(f.id) FILTER (WHERE f.result IS NOT NULL)  AS results_entered,
        MAX(f.kickoff_time)                              AS last_kickoff
      FROM round r
      LEFT JOIN fixture f ON f.round_id = r.id
      WHERE r.competition_id = c.id
      GROUP BY r.id, r.round_number
      ORDER BY r.round_number DESC
      LIMIT 1
    ) last_round ON true

    WHERE c.fixture_service = false
      AND UPPER(c.status) != 'COMPLETE'
      -- Archived competitions get no email at all. See notArchivedSql.
      AND ${notArchivedSql('c')}
      -- Last Man Standing's copy: no other game receives it. See isLmsSql.
      AND ${isLmsSql('c')}

      -- Something is outstanding on this round.
      AND last_round.fixture_count > 0
      AND last_round.unprocessed_count > 0

      -- And the matches have actually been played. Every kickoff, not the earliest: a round
      -- spread over a weekend is not outstanding until the last of it has finished.
      AND last_round.last_kickoff IS NOT NULL
      AND last_round.last_kickoff <= NOW() - ($1 || ' hours')::interval

      -- A competition down to one player has a winner, whatever the status column says.
      AND (
        SELECT COUNT(*) FROM competition_user cu
        WHERE cu.competition_id = c.id
          AND cu.status = 'active'
          AND cu.user_id != c.organiser_id
      ) >= 2

      -- Cooldown, not once-ever. Re-eligible a week after the last attempt, sent or failed.
      AND NOT EXISTS (
        SELECT 1 FROM email_queue eq
        WHERE eq.competition_id = c.id
          AND eq.email_type = '${EMAIL_TYPE}'
          AND eq.created_at > NOW() - ($2 || ' days')::interval
      )

      -- Opt-outs, defined once in services/emailPreference.js
      AND ${notOptedOutSql({ userColumn: 'u.id', competitionColumn: 'c.id', groupParam: '$3' })}

    ORDER BY last_round.last_kickoff, c.id
  `, [String(REMINDER_AFTER_HOURS), String(COOLDOWN_DAYS), groupFor(EMAIL_TYPE)]);

  return result.rows;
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
    round_number,
    fixture_count,
    results_entered,
    last_kickoff,
    active_player_count
  } = candidate;

  const token = await getOrCreateToken(user_id);
  const unsubscribe = token ? unsubscribeLinks(token, groupFor(EMAIL_TYPE)) : null;

  const fixtures = Number(fixture_count) || 0;
  const entered = Number(results_entered) || 0;

  return {
    email_tracking_id: `${EMAIL_TYPE}_${competition_id}_${Date.now()}`,
    unsubscribe,
    user_email,
    user_display_name,
    competition_id,
    competition_name,
    round_number: Number(round_number),
    fixture_count: fixtures,
    results_entered: entered,
    results_outstanding: fixtures - entered,
    /* Every result entered, none processed: they are one button short, so the email asks for that. */
    awaiting_processing: fixtures > 0 && entered === fixtures,
    last_kickoff,
    active_player_count: Number(active_player_count) || 0,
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
    console.error('resultReminder.queueCandidate failed:', { competition_id: candidate.competition_id, error: error.message });
    return { success: false, error: error.message };
  }
}

module.exports = {
  EMAIL_TYPE,
  REMINDER_AFTER_HOURS,
  COOLDOWN_DAYS,
  subjectFor,
  findCandidates,
  buildTemplateData,
  queueCandidate
};
