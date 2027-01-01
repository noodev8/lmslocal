/*
=======================================================================================================================================
Join Competition Service
=======================================================================================================================================
Purpose: Welcomes a player to a competition they joined. Once per membership, both games.

Who qualifies:
- active member who joined recently, and not its organiser (they get created_comp)
- real email, not already queued for this membership, not opted out
- has not made a pick or prediction in it yet
=======================================================================================================================================
*/

const { query } = require('../database');
const { WELCOME_MAX_AGE_DAYS } = require('./emailExpiry');
const { notOptedOutSql, groupFor, getOrCreateToken, unsubscribeLinks } = require('./emailPreference');
const { notArchivedSql } = require('./competitionEngagement');
const { isLmsSql, isMatchdaySql } = require('./gameType');

/* Stays 'welcome': existing tracking rows and preferences use it. */
const EMAIL_TYPE = 'welcome';

/*
No backfill: memberships that predate this email were written off as 'skipped' rows (2026-08-14),
wider than candidacy because an opt-out or a status can be reversed.
*/

/**
 * A function because the tracking row and the template must carry the same subject.
 */
const subjectFor = (competitionName) => `Welcome to ${competitionName}`;

/**
 * Find every member who should be welcomed to a competition.
 *
 * @param {object} [opts]
 * @param {number} [opts.competition_id] - restrict to one competition, which is what the admin
 *                                         screen always does. Omit to scan them all.
 * @returns {Promise<Array>} candidate rows, each carrying everything buildTemplateData needs
 */
async function findLmsCandidates(opts = {}) {
  const { competition_id = null } = opts;

  const result = await query(`
    SELECT
      cu.user_id,
      u.email                AS user_email,
      u.display_name         AS user_display_name,
      c.id                   AS competition_id,
      c.name                 AS competition_name,
      c.lives_per_player,
      c.no_team_twice,
      org.display_name       AS organizer_name,
      cu.joined_at,
      (
        SELECT r.round_number
        FROM round r
        WHERE r.competition_id = c.id AND r.lock_time > NOW()
        ORDER BY r.round_number ASC
        LIMIT 1
      ) AS next_round_number,
      (
        SELECT MIN(r.lock_time)
        FROM round r
        WHERE r.competition_id = c.id AND r.lock_time > NOW()
      ) AS next_round_lock_time

    FROM competition_user cu

    INNER JOIN competition c
      ON c.id = cu.competition_id
      -- The organiser joining their own competition as a player is not a new member to welcome.
      -- They created it, and created_comp is their email.
      AND c.organiser_id != cu.user_id
      -- Archived competitions get no email at all. See notArchivedSql.
      AND ${notArchivedSql('c')}
      -- Last Man Standing's copy: no other game receives it. See isLmsSql.
      AND ${isLmsSql('c')}

    INNER JOIN app_user u
      ON u.id = cu.user_id
      AND u.email IS NOT NULL
      AND u.email != ''
      AND u.email NOT LIKE '%@lms-guest.com'

    LEFT JOIN app_user org
      ON org.id = c.organiser_id

    WHERE cu.status = 'active'
      -- Backstop against a cleared email_queue - see WELCOME_MAX_AGE_DAYS.
      AND cu.joined_at > NOW() - ($3 || ' days')::interval
      -- Once per membership, ever. Covers sent, failed AND skipped rows, so pressing send twice
      -- does not welcome the same player twice - and so the 104 memberships marked as sent in
      -- Aug 2026 can never come back. This one clause is the whole no-backfill rule now.
      AND NOT EXISTS (
        SELECT 1 FROM email_queue eq
        WHERE eq.user_id = cu.user_id
          AND eq.competition_id = c.id
          AND eq.email_type = '${EMAIL_TYPE}'
      )
      /*
      Already picked -> not sent (2026-10-24). The welcome exists to get a first pick, and sending it late
      starts a quiet period that can cost them their first Round Over. A member with no round yet still
      gets it.
      */
      AND NOT EXISTS (
        SELECT 1 FROM pick pk
        INNER JOIN round r ON r.id = pk.round_id
        WHERE pk.user_id = cu.user_id
          AND r.competition_id = c.id
      )
      -- Opt-outs, defined once in services/emailPreference.js
      AND ${notOptedOutSql({ userColumn: 'u.id', competitionColumn: 'c.id', groupParam: '$1' })}
      -- Optional competition filter. Passing NULL leaves every competition in.
      AND ($2::int IS NULL OR c.id = $2)

    ORDER BY cu.joined_at, cu.user_id
  `, [groupFor(EMAIL_TYPE), competition_id, String(WELCOME_MAX_AGE_DAYS)]);

  return result.rows;
}

/*
Matchday's half: the same rules, with "already picked" read as "already predicted". Its copy
explains the scoring, which is new to everyone.
*/
const MATCHDAY_SQL = `
    SELECT
      'matchday'             AS game_type,
      cu.user_id,
      u.email                AS user_email,
      u.display_name         AS user_display_name,
      c.id                   AS competition_id,
      c.name                 AS competition_name,
      c.end_value            AS rounds_total,
      org.display_name       AS organizer_name,
      cu.joined_at,
      (
        SELECT r.round_number
        FROM round r
        WHERE r.competition_id = c.id AND r.lock_time > NOW()
        ORDER BY r.round_number ASC
        LIMIT 1
      ) AS next_round_number,
      (
        SELECT MIN(r.lock_time)
        FROM round r
        WHERE r.competition_id = c.id AND r.lock_time > NOW()
      ) AS next_round_lock_time

    FROM competition_user cu

    INNER JOIN competition c
      ON c.id = cu.competition_id
      AND c.organiser_id != cu.user_id
      AND ${notArchivedSql('c')}
      AND ${isMatchdaySql('c')}

    INNER JOIN app_user u
      ON u.id = cu.user_id
      AND u.email IS NOT NULL
      AND u.email != ''
      AND u.email NOT LIKE '%@lms-guest.com'

    LEFT JOIN app_user org
      ON org.id = c.organiser_id

    WHERE cu.status = 'active'
      AND cu.joined_at > NOW() - ($3 || ' days')::interval
      AND NOT EXISTS (
        SELECT 1 FROM email_queue eq
        WHERE eq.user_id = cu.user_id
          AND eq.competition_id = c.id
          AND eq.email_type = '${EMAIL_TYPE}'
      )
      AND NOT EXISTS (
        SELECT 1 FROM prediction pr
        WHERE pr.user_id = cu.user_id
          AND pr.competition_id = c.id
      )
      AND ${notOptedOutSql({ userColumn: 'u.id', competitionColumn: 'c.id', groupParam: '$1' })}
      AND ($2::int IS NULL OR c.id = $2)

    ORDER BY cu.joined_at, cu.user_id
`;

/**
 * Every member who should be welcomed, in either game. One email per membership.
 *
 * @param {object} [opts]
 * @param {number} [opts.competition_id] - restrict to one competition
 * @returns {Promise<Array>}
 */
async function findCandidates(opts = {}) {
  const competitionId = opts.competition_id || null;
  const [lms, matchday] = await Promise.all([
    findLmsCandidates({ competition_id: competitionId }),
    query(MATCHDAY_SQL, [groupFor(EMAIL_TYPE), competitionId, String(WELCOME_MAX_AGE_DAYS)])
      .then((result) => result.rows)
  ]);
  return [...lms, ...matchday].sort((a, b) =>
    new Date(a.joined_at) - new Date(b.joined_at) || a.user_id - b.user_id);
}

/**
 * Build the template data one welcome needs, for whichever game it is. LMS's is unchanged.
 *
 * @param {object} candidate - a row from findCandidates
 * @returns {Promise<object>}
 */
async function buildTemplateData(candidate) {
  if (candidate.game_type !== 'matchday') return lmsTemplateData(candidate);

  const token = await getOrCreateToken(candidate.user_id);
  const unsubscribe = token ? unsubscribeLinks(token, groupFor(EMAIL_TYPE)) : null;

  return {
    game_type: 'matchday',
    email_tracking_id: `${EMAIL_TYPE}_${candidate.user_id}_${candidate.competition_id}_${Date.now()}`,
    unsubscribe,
    user_email: candidate.user_email,
    user_display_name: candidate.user_display_name,
    competition_name: candidate.competition_name,
    organizer_name: candidate.organizer_name || 'Competition Organizer',
    rounds_total: candidate.rounds_total ? Number(candidate.rounds_total) : null,
    next_round_number: candidate.next_round_number,
    next_round_lock_time: candidate.next_round_lock_time,
    competition_id: candidate.competition_id,
    user_id: candidate.user_id
  };
}

/**
 * The template data for an LMS welcome - unchanged since before Matchday.
 *
 * @param {object} candidate - a row from findLmsCandidates
 * @returns {Promise<object>} template data, stored on email_queue.template_data
 */
async function lmsTemplateData(candidate) {
  const {
    user_id,
    user_email,
    user_display_name,
    competition_id,
    competition_name,
    organizer_name,
    lives_per_player,
    no_team_twice,
    next_round_number,
    next_round_lock_time
  } = candidate;

  /* Resolved at queue time, so a queued email still renders correctly later. */
  const token = await getOrCreateToken(user_id);
  const unsubscribe = token ? unsubscribeLinks(token, groupFor(EMAIL_TYPE)) : null;

  return {
    email_tracking_id: `${EMAIL_TYPE}_${user_id}_${competition_id}_${Date.now()}`,
    unsubscribe,
    user_email,
    user_display_name,
    competition_name,
    organizer_name: organizer_name || 'Competition Organizer',
    lives_per_player,
    no_team_twice,
    /* Read at queue time; a round can lock between queueing and sending. */
    next_round_number,
    next_round_lock_time,
    competition_id,
    user_id
  };
}

/**
 * Queue one welcome, and open its tracking row.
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
    console.error('joinComp.queueCandidate failed:', { user_id: candidate.user_id, competition_id: candidate.competition_id, error: error.message });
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
