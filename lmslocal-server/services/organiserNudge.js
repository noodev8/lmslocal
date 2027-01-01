/*
=======================================================================================================================================
Organiser Nudge Service
=======================================================================================================================================
Purpose: Tells an ORGANISER that too many players have still to pick and the deadline is close.
         Both games. One email per competition per round, since each has its own group chat.

It asks for two things we cannot do: enter guests' picks (guests have no login, so nothing else
mentions them) and chase players in the group chat. Guests come first because only the organiser
can act on them.

Who qualifies:
- a round with fixtures is due (dueSql); competition not COMPLETE
- outstanding players pass both MIN_OUTSTANDING and MIN_OUTSTANDING_PCT
- organiser has a real email, not already queued for this round, not opted out

Players with no team left to pick on a short round are not counted as outstanding and are listed
separately: chasing them is pointless (Andreas, 2026-12-13; docs/allowed-teams.md §6).
=======================================================================================================================================
*/

const { query } = require('../database');
const { notOptedOutSql, groupFor, getOrCreateToken, unsubscribeLinks } = require('./emailPreference');
const { formatUk, formatUkShort } = require('./dateFormat');
const { notArchivedSql } = require('./competitionEngagement');
const { isLmsSql, isMatchdaySql } = require('./gameType');
const { hasPickableTeamSql } = require('./allowedTeams');

const EMAIL_TYPE = 'organiser_nudge';

/* Late on purpose (Andreas): the player reminder has had its run, so this reports who is LEFT. */
const NUDGE_WINDOW_HOURS = 3;

/*
A MORNING lock is reported the evening before, because three hours' notice on a Saturday morning is
no use to anyone. Keyed off the lock's time of day, not the cron's schedule.
*/
const EVENING_LOOKAHEAD_HOURS = 18;
const MORNING_LOCK_BEFORE_HOUR = 14;

/* Both gates must pass. A percentage alone fires on 1 of 2; a count alone fires on 5 of 40. */
const MIN_OUTSTANDING = 5;
const MIN_OUTSTANDING_PCT = 25;

/* The list is meant to be pasted into a group chat, and a wall of names is not. */
const NAME_CAP = 10;

/*
Bots are left out of the names AND the denominator, or a seeded competition would never reach the
percentage gate.
*/
const BOT_EMAIL_LIKE = 'bot_%@lms-guest.com';

/* The number and the deadline go first, because a phone cuts the rest. */
const subjectFor = (outstandingCount, lockTime, competitionName) =>
  `${outstandingCount} still to pick by ${formatUkShort(lockTime)} — ${competitionName}`;

/*
The one definition of "close enough to nudge", shared by the cheap gate and the candidate query so
they cannot disagree.
*/
const dueSql = (lock, shortParam, longParam, hourParam) => `
    (
      ${lock} <= NOW() + (${shortParam} || ' hours')::interval
      OR (
        EXTRACT(HOUR FROM ${lock} AT TIME ZONE 'Europe/London') < ${hourParam}
        AND ${lock} <= NOW() + (${longParam} || ' hours')::interval
      )
    )`;

/**
 * Is any round due at all? A cheap check first, because this runs hourly and usually finds nothing.
 *
 * @returns {Promise<boolean>}
 */
async function hasRoundInWindow() {
  const result = await query(`
    SELECT 1
    FROM round
    WHERE lock_time > NOW()
      AND ${dueSql('lock_time', '$1', '$2', '$3')}
    LIMIT 1
  `, [
    String(NUDGE_WINDOW_HOURS),
    String(EVENING_LOOKAHEAD_HOURS),
    MORNING_LOCK_BEFORE_HOUR
  ]);

  return result.rows.length > 0;
}

/**
 * Find every competition whose organiser should be nudged.
 *
 * @param {object} [opts]
 * @param {number} [opts.competition_id] - restrict to one competition, which is what the admin
 *                                         screen does when one is picked. Omit to scan them all.
 * @returns {Promise<Array>} candidate rows, each carrying everything buildTemplateData needs
 */
async function findLmsCandidates(opts = {}) {
  const { competition_id = null } = opts;

  /* So the admin preview is empty outside the window. That is correct: the number would be stale. */
  if (!await hasRoundInWindow()) return [];

  const result = await query(`
    WITH member AS (
      SELECT
        c.id                       AS competition_id,
        r.id                       AS round_id,
        cu.player_display_name     AS display_name,
        (au.email LIKE $2)         AS is_bot,
        /* A guest: on the guest domain and not a bot, or with no address at all. */
        (
          au.email IS NULL
          OR (au.email LIKE '%@lms-guest.com' AND au.email NOT LIKE $2)
        )                          AS is_guest,
        -- Still to pick: no pick AND a team they could pick. See CANNOT PICK in the header.
        (p.id IS NULL AND pk.can_pick)     AS no_pick,
        (p.id IS NULL AND NOT pk.can_pick) AS cannot_pick

      FROM competition c
      INNER JOIN round r
        ON r.competition_id = c.id
      INNER JOIN competition_user cu
        ON cu.competition_id = c.id
        AND cu.status = 'active'
      INNER JOIN app_user au
        ON au.id = cu.user_id
      LEFT JOIN pick p
        ON p.user_id = cu.user_id
        AND p.round_id = r.id
      -- Evaluated once per member, then read twice above.
      CROSS JOIN LATERAL (
        SELECT ${hasPickableTeamSql({ competition: 'c', userId: 'cu.user_id', membership: 'cu', roundId: 'r.id' })} AS can_pick
      ) pk

      WHERE UPPER(c.status) != 'COMPLETE'
        -- Archived competitions get no email at all. See notArchivedSql.
        AND ${notArchivedSql('c')}
        -- Last Man Standing's copy: no other game receives it. See isLmsSql.
        AND ${isLmsSql('c')}
        AND r.lock_time IS NOT NULL
        AND r.lock_time > NOW()
        AND ${dueSql('r.lock_time', '$3', '$7', '$8')}
        -- A round with no fixtures cannot be picked in, so nobody is late for it.
        AND EXISTS (SELECT 1 FROM fixture f WHERE f.round_id = r.id)
        AND ($4::int IS NULL OR c.id = $4::int)
    ),

    tally AS (
      SELECT
        competition_id,
        round_id,
        COUNT(*) FILTER (WHERE NOT is_bot)                              AS player_count,
        COUNT(*) FILTER (WHERE NOT is_bot AND no_pick)                  AS outstanding_count,
        COUNT(*) FILTER (WHERE is_guest AND no_pick)                    AS guest_outstanding_count,
        COUNT(*) FILTER (WHERE NOT is_bot AND NOT is_guest AND no_pick) AS player_outstanding_count,

        /* The whole list; buildTemplateData applies the cap, so count and names cannot disagree. */
        ARRAY_AGG(display_name ORDER BY display_name)
          FILTER (WHERE is_guest AND no_pick)                           AS guest_names,
        ARRAY_AGG(display_name ORDER BY display_name)
          FILTER (WHERE NOT is_bot AND NOT is_guest AND no_pick)        AS player_names,

        -- Guests included: the organiser cannot enter a pick for them either.
        COUNT(*) FILTER (WHERE NOT is_bot AND cannot_pick)              AS cannot_pick_count,
        ARRAY_AGG(display_name ORDER BY display_name)
          FILTER (WHERE NOT is_bot AND cannot_pick)                     AS cannot_pick_names

      FROM member
      GROUP BY competition_id, round_id
    )

    SELECT
      c.organiser_id           AS user_id,
      u.email                  AS user_email,
      u.display_name           AS user_display_name,
      c.id                     AS competition_id,
      c.name                   AS competition_name,
      r.id                     AS round_id,
      r.round_number,
      r.lock_time,
      t.player_count,
      t.outstanding_count,
      t.guest_outstanding_count,
      t.player_outstanding_count,
      t.guest_names,
      t.player_names,
      t.cannot_pick_count,
      t.cannot_pick_names

    FROM tally t
    INNER JOIN competition c ON c.id = t.competition_id
    INNER JOIN round r       ON r.id = t.round_id
    INNER JOIN app_user u    ON u.id = c.organiser_id

    WHERE t.player_count > 0
      AND t.outstanding_count >= $5
      AND (100.0 * t.outstanding_count / t.player_count) >= $6

      -- The ORGANISER's own address. Excludes guests and bots on purpose: neither can receive
      -- email, and neither can create a competition anyway.
      AND u.email IS NOT NULL
      AND u.email != ''
      AND u.email NOT LIKE '%@lms-guest.com'

      /* Once per competition per round, whatever the status. This is what makes an hourly run safe. */
      AND NOT EXISTS (
        SELECT 1
        FROM email_queue eq
        WHERE eq.competition_id = c.id
          AND eq.round_id = r.id
          AND eq.email_type = '${EMAIL_TYPE}'
      )

      -- Opt-outs, defined once in services/emailPreference.js
      AND ${notOptedOutSql({ userColumn: 'u.id', competitionColumn: 'c.id', groupParam: '$1' })}

    ORDER BY t.outstanding_count DESC, c.id
  `, [
    groupFor(EMAIL_TYPE),       // $1
    BOT_EMAIL_LIKE,             // $2
    String(NUDGE_WINDOW_HOURS), // $3
    competition_id,             // $4
    MIN_OUTSTANDING,            // $5
    MIN_OUTSTANDING_PCT,        // $6
    String(EVENING_LOOKAHEAD_HOURS), // $7
    MORNING_LOCK_BEFORE_HOUR         // $8
  ]);

  return result.rows;
}

/* Matchday's half. "Still to pick" means no prediction at all this round. Matchday has no guests. */
const MATCHDAY_SQL = `
    WITH member AS (
      SELECT
        c.id                       AS competition_id,
        r.id                       AS round_id,
        cu.player_display_name     AS display_name,
        NOT EXISTS (
          SELECT 1 FROM prediction pr
          WHERE pr.user_id = cu.user_id AND pr.round_id = r.id
        )                          AS no_prediction
      FROM competition c
      INNER JOIN round r
        ON r.competition_id = c.id
      INNER JOIN competition_user cu
        ON cu.competition_id = c.id
        AND cu.status = 'active'
      WHERE UPPER(c.status) != 'COMPLETE'
        AND ${notArchivedSql('c')}
        AND ${isMatchdaySql('c')}
        AND r.lock_time IS NOT NULL
        AND r.lock_time > NOW()
        AND ${dueSql('r.lock_time', '$2', '$6', '$7')}
        AND EXISTS (SELECT 1 FROM fixture f WHERE f.round_id = r.id)
        AND ($3::int IS NULL OR c.id = $3::int)
    ),

    tally AS (
      SELECT
        competition_id,
        round_id,
        COUNT(*)                                AS player_count,
        COUNT(*) FILTER (WHERE no_prediction)   AS outstanding_count,
        ARRAY_AGG(display_name ORDER BY display_name)
          FILTER (WHERE no_prediction)          AS player_names
      FROM member
      GROUP BY competition_id, round_id
    )

    SELECT
      'matchday'               AS game_type,
      c.organiser_id           AS user_id,
      u.email                  AS user_email,
      u.display_name           AS user_display_name,
      c.id                     AS competition_id,
      c.name                   AS competition_name,
      r.id                     AS round_id,
      r.round_number,
      r.lock_time,
      t.player_count,
      t.outstanding_count,
      t.player_names
    FROM tally t
    INNER JOIN competition c ON c.id = t.competition_id
    INNER JOIN round r       ON r.id = t.round_id
    INNER JOIN app_user u    ON u.id = c.organiser_id
    WHERE t.player_count > 0
      AND t.outstanding_count >= $4
      AND (100.0 * t.outstanding_count / t.player_count) >= $5
      AND u.email IS NOT NULL
      AND u.email != ''
      AND u.email NOT LIKE '%@lms-guest.com'
      AND NOT EXISTS (
        SELECT 1
        FROM email_queue eq
        WHERE eq.competition_id = c.id
          AND eq.round_id = r.id
          AND eq.email_type = '${EMAIL_TYPE}'
      )
      AND ${notOptedOutSql({ userColumn: 'u.id', competitionColumn: 'c.id', groupParam: '$1' })}
    ORDER BY t.outstanding_count DESC, c.id
`;

/**
 * Every competition whose organiser should be nudged now, in either game. The cheap gate runs
 * once for both, so nothing is queried outside the window.
 *
 * @param {object} [opts]
 * @param {number} [opts.competition_id]
 * @returns {Promise<Array>}
 */
async function findCandidates(opts = {}) {
  if (!await hasRoundInWindow()) return [];
  const competitionId = opts.competition_id || null;
  const [lms, matchday] = await Promise.all([
    findLmsCandidates({ competition_id: competitionId }),
    query(MATCHDAY_SQL, [
      groupFor(EMAIL_TYPE),             // $1
      String(NUDGE_WINDOW_HOURS),       // $2
      competitionId,                    // $3
      MIN_OUTSTANDING,                  // $4
      MIN_OUTSTANDING_PCT,              // $5
      String(EVENING_LOOKAHEAD_HOURS),  // $6
      MORNING_LOCK_BEFORE_HOUR          // $7
    ]).then((result) => result.rows)
  ]);
  return [...lms, ...matchday].sort((a, b) =>
    Number(b.outstanding_count) - Number(a.outstanding_count) || a.competition_id - b.competition_id);
}

/** Matchday's subject: the same shape as LMS's, in Matchday's word. */
const matchdaySubjectFor = (outstandingCount, lockTime, competitionName) =>
  `${outstandingCount} still to predict by ${formatUkShort(lockTime)} — ${competitionName}`;

/** The subject for either game, from the template data. */
const subjectForData = (data) => (data.game_type === 'matchday' ? matchdaySubjectFor : subjectFor)(
  data.outstanding_count, data.lock_time, data.competition_name);

/** The template data for a Matchday nudge: who has not predicted, nothing else. */
async function matchdayTemplateData(candidate) {
  const token = await getOrCreateToken(candidate.user_id);
  const unsubscribe = token ? unsubscribeLinks(token, groupFor(EMAIL_TYPE)) : null;
  const names = candidate.player_names || [];

  return {
    game_type: 'matchday',
    email_tracking_id: `${EMAIL_TYPE}_${candidate.competition_id}_${candidate.round_id}_${Date.now()}`,
    unsubscribe,
    user_email: candidate.user_email,
    user_display_name: candidate.user_display_name,
    competition_id: candidate.competition_id,
    competition_name: candidate.competition_name,
    round_number: candidate.round_number,
    lock_time: candidate.lock_time,
    correct_at: formatUk(new Date(), { hour: 'numeric', minute: '2-digit', hour12: true }),
    player_count: Number(candidate.player_count),
    outstanding_count: Number(candidate.outstanding_count),
    players: {
      count: Number(candidate.outstanding_count),
      shown: names.slice(0, NAME_CAP),
      others: Math.max(0, names.length - NAME_CAP)
    }
  };
}

/**
 * Build the template data one nudge needs, for whichever game the competition is.
 *
 * @param {object} candidate - a row from findCandidates
 * @returns {Promise<object>}
 */
async function buildTemplateData(candidate) {
  return candidate.game_type === 'matchday'
    ? matchdayTemplateData(candidate)
    : lmsTemplateData(candidate);
}

/**
 * The template data for an LMS nudge. The names come from findCandidates, avoiding an N+1.
 *
 * @param {object} candidate - a row from findCandidates
 * @returns {Promise<object>} template data, stored on email_queue.template_data
 */
async function lmsTemplateData(candidate) {
  const {
    user_id,
    user_email,
    user_display_name,
    competition_id,
    competition_name,
    round_id,
    round_number,
    lock_time,
    player_count,
    outstanding_count,
    guest_outstanding_count,
    player_outstanding_count,
    guest_names,
    player_names,
    cannot_pick_count,
    cannot_pick_names
  } = candidate;

  /* Resolved at queue time, so a queued email still renders correctly later. */
  const token = await getOrCreateToken(user_id);
  const unsubscribe = token ? unsubscribeLinks(token, groupFor(EMAIL_TYPE)) : null;

  /* Capped once here, so the names and "and N others" cannot contradict each other. */
  const capNames = (names) => {
    const all = names || [];
    return { shown: all.slice(0, NAME_CAP), others: Math.max(0, all.length - NAME_CAP) };
  };

  /* Stated in the email, because some of the people named will have picked by the time it is read. */
  const correct_at = formatUk(new Date(), { hour: 'numeric', minute: '2-digit', hour12: true });

  return {
    email_tracking_id: `${EMAIL_TYPE}_${competition_id}_${round_id}_${Date.now()}`,
    unsubscribe,
    user_email,
    user_display_name,
    competition_id,
    competition_name,
    round_number,
    lock_time,
    correct_at,
    player_count: Number(player_count),
    outstanding_count: Number(outstanding_count),
    guests: {
      count: Number(guest_outstanding_count),
      ...capNames(guest_names)
    },
    players: {
      count: Number(player_outstanding_count),
      ...capNames(player_names)
    },
    cannot_pick: {
      count: Number(cannot_pick_count || 0),
      ...capNames(cannot_pick_names)
    }
  };
}

/**
 * Queue one organiser nudge, and open its tracking row.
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
      subjectForData(templateData)
    ]);

    return { success: true, queue_id: queueResult.rows[0].id, template_data: templateData };
  } catch (error) {
    console.error('organiserNudge.queueCandidate failed:', {
      competition_id: candidate.competition_id,
      round_id: candidate.round_id,
      error: error.message
    });
    return { success: false, error: error.message };
  }
}

module.exports = {
  EMAIL_TYPE,
  subjectFor,
  subjectForData,
  NUDGE_WINDOW_HOURS,
  EVENING_LOOKAHEAD_HOURS,
  MORNING_LOCK_BEFORE_HOUR,
  MIN_OUTSTANDING,
  MIN_OUTSTANDING_PCT,
  NAME_CAP,
  hasRoundInWindow,
  findCandidates,
  buildTemplateData,
  queueCandidate
};
