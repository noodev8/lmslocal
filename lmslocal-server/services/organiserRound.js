/*
=======================================================================================================================================
Organiser Round Report Service
=======================================================================================================================================
Purpose: The ORGANISER's weekly round report: how the last round went, then who has still to pick.
         Both games. One email per competition per round.

The cheap alternative to mailing every player. Round Over and organiser_nudge overlap it and all
three stay: Andreas chooses which to run each week (2026-09-01).

Who qualifies:
- a round with fixtures locks between REPORT_CUTOFF_HOURS and REPORT_WINDOW_HOURS from now
- competition not COMPLETE, and at least one non-bot player has still to pick. With nobody to chase
  it is only a late round report (Andreas, 2026-12-11)
- organiser has a real email, not already queued for this round, not opted out

Timed by the open round's lock, not by results, so the deadline half is never held up. The summary
covers only the round immediately before, if settled: "highest settled" could report one twice.

Players with no team left to pick on a short round are listed separately, not as outstanding
(Andreas, 2026-12-13; docs/allowed-teams.md §6).
=======================================================================================================================================
*/

const { query } = require('../database');
const { notOptedOutSql, groupFor, getOrCreateToken, unsubscribeLinks } = require('./emailPreference');
const { formatUk, formatUkShort } = require('./dateFormat');
/* Bots are excluded from the names and the denominator: the organiser cannot chase them. */
const { BOT_EMAIL_LIKE } = require('./botPool');
const { notArchivedSql } = require('./competitionEngagement');
const { isLmsSql, isMatchdaySql } = require('./gameType');
const { getRecentMatchdayTable } = require('./matchdayTable');
const { hasPickableTeamSql } = require('./allowedTeams');

const EMAIL_TYPE = 'organiser_round';

/*
36 hours, so the organiser has a day to chase.

KEEP REPORT_WINDOW_HOURS - REPORT_CUTOFF_HOURS AT 24 OR MORE. This runs daily, and at 18 some lock
times were never reported at all (found 2026-11-26).
*/
const REPORT_WINDOW_HOURS = 36;

/* Not in the last 12 hours (2026-10-23): by then it is a stale list, and too late to chase at leisure. */
const REPORT_CUTOFF_HOURS = 12;

/* The list is meant to be pasted into a group chat, and a wall of names is not. */
const NAME_CAP = 10;

/* Caps the names only; counts are always exact. */
const SAMPLE_SIZE = 5;

/*
The number and the deadline go first, because a phone cuts the rest. The all-in branch is only seen
on a test send.
*/
const subjectFor = (outstandingCount, lockTime, competitionName) =>
  outstandingCount > 0
    ? `${outstandingCount} still to pick by ${formatUkShort(lockTime)} — ${competitionName}`
    : `All picked for ${formatUkShort(lockTime)} — ${competitionName}`;

/**
 * Every LMS competition whose organiser should get this week's report.
 *
 * @param {object} [opts]
 * @param {number} [opts.competition_id] - restrict to one competition, which is what the admin
 *                                         screen does when one is picked. Omit to scan them all.
 * @returns {Promise<Array>} candidate rows, each carrying everything buildTemplateData needs
 */
async function findLmsCandidates(opts = {}) {
  const { competition_id = null } = opts;

  const result = await query(`
    WITH open_round AS (
      SELECT
        c.id         AS competition_id,
        r.id         AS round_id,
        r.round_number,
        r.lock_time
      FROM competition c
      INNER JOIN round r
        ON r.competition_id = c.id
      WHERE UPPER(c.status) != 'COMPLETE'
        -- Archived competitions get no email at all. See notArchivedSql.
        AND ${notArchivedSql('c')}
        -- Last Man Standing's copy: no other game receives it. See isLmsSql.
        AND ${isLmsSql('c')}
        AND r.lock_time IS NOT NULL
        AND r.lock_time > NOW()
        AND r.lock_time <= NOW() + ($2 || ' hours')::interval
        -- Too close to the lock to be worth chasing from - see REPORT_CUTOFF_HOURS.
        AND r.lock_time > NOW() + ($5 || ' hours')::interval
        -- A round with no fixtures cannot be picked in, so nobody is outstanding for it.
        AND EXISTS (SELECT 1 FROM fixture f WHERE f.round_id = r.id)
        AND ($3::int IS NULL OR c.id = $3::int)
    ),

    member AS (
      SELECT
        o.competition_id,
        o.round_id,
        /* The organiser's own name for the player, which is what the group chat will recognise. */
        cu.player_display_name     AS display_name,
        (au.email LIKE $4)         AS is_bot,
        /*
        A guest: on the guest domain and not a bot, or with no address at all. Only the organiser can
        enter their pick.
        */
        (
          au.email IS NULL
          OR (au.email LIKE '%@lms-guest.com' AND au.email NOT LIKE $4)
        )                          AS is_guest,
        -- Still to pick: no pick AND a team they could pick. See CANNOT PICK in the header.
        (p.id IS NULL AND pk.can_pick)     AS no_pick,
        (p.id IS NULL AND NOT pk.can_pick) AS cannot_pick

      FROM open_round o
      INNER JOIN competition mc
        ON mc.id = o.competition_id
      INNER JOIN competition_user cu
        ON cu.competition_id = o.competition_id
        AND cu.status = 'active'
      INNER JOIN app_user au
        ON au.id = cu.user_id
      LEFT JOIN pick p
        ON p.user_id = cu.user_id
        AND p.round_id = o.round_id
      -- Evaluated once per member, then read twice above.
      CROSS JOIN LATERAL (
        SELECT ${hasPickableTeamSql({ competition: 'mc', userId: 'cu.user_id', membership: 'cu', roundId: 'o.round_id' })} AS can_pick
      ) pk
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
      o.round_id,
      o.round_number,
      o.lock_time,
      t.player_count,
      t.outstanding_count,
      t.guest_outstanding_count,
      t.player_outstanding_count,
      t.guest_names,
      t.player_names,
      t.cannot_pick_count,
      t.cannot_pick_names,

      -- Null throughout when the preceding round is missing or not fully settled: no summary.
      last_round.round_number  AS last_round_number,

      /*
      Who is left, and who went out. Survival is competition_user.status; the round's outcome is
      player_progress, because a player with a life left loses and stays in.

      No survivors_count on purpose: it is the same set as player_count until the open round locks.
      */
      (
        SELECT string_agg(x.display_name, ', ')
        FROM (
          SELECT s.player_display_name AS display_name
          FROM competition_user s
          INNER JOIN app_user su ON su.id = s.user_id
          WHERE s.competition_id = c.id
            AND s.status = 'active'
            AND (su.email IS NULL OR su.email NOT LIKE $4)
          ORDER BY s.player_display_name
          LIMIT ${SAMPLE_SIZE}
        ) x
      ) AS survivors_sample,
      (
        SELECT COUNT(*)
        FROM player_progress pp
        INNER JOIN competition_user cu2
          ON cu2.competition_id = c.id AND cu2.user_id = pp.player_id
        INNER JOIN app_user ou ON ou.id = pp.player_id
        WHERE pp.round_id = last_round.id
          AND pp.outcome = 'LOSE'
          AND cu2.status = 'out'
          AND (ou.email IS NULL OR ou.email NOT LIKE $4)
      ) AS out_count,
      (
        SELECT string_agg(x.display_name, ', ')
        FROM (
          SELECT cu3.player_display_name AS display_name
          FROM player_progress pp
          INNER JOIN competition_user cu3
            ON cu3.competition_id = c.id AND cu3.user_id = pp.player_id
          INNER JOIN app_user ou ON ou.id = pp.player_id
          WHERE pp.round_id = last_round.id
            AND pp.outcome = 'LOSE'
            AND cu3.status = 'out'
            AND (ou.email IS NULL OR ou.email NOT LIKE $4)
          ORDER BY cu3.player_display_name
          LIMIT ${SAMPLE_SIZE}
        ) x
      ) AS out_sample

    FROM tally t
    INNER JOIN open_round o  ON o.competition_id = t.competition_id AND o.round_id = t.round_id
    INNER JOIN competition c ON c.id = t.competition_id
    INNER JOIN app_user u    ON u.id = c.organiser_id

    /* LEFT JOIN so round 1, or a round whose results are not in, still gets the email without a summary. */
    LEFT JOIN LATERAL (
      SELECT r.id, r.round_number
      FROM round r
      WHERE r.competition_id = c.id
        AND r.round_number = o.round_number - 1
        AND EXISTS (SELECT 1 FROM fixture f WHERE f.round_id = r.id)
        AND NOT EXISTS (SELECT 1 FROM fixture f WHERE f.round_id = r.id AND f.processed IS NULL)
      LIMIT 1
    ) last_round ON true

    WHERE t.player_count > 0
      AND t.outstanding_count > 0

      -- The ORGANISER's own address. Excludes guests and bots on purpose: neither can receive
      -- email, and neither can create a competition anyway.
      AND u.email IS NOT NULL
      AND u.email != ''
      AND u.email NOT LIKE '%@lms-guest.com'

      /* Once per competition per round, whatever the status. This is what makes a second run safe. */
      AND NOT EXISTS (
        SELECT 1
        FROM email_queue eq
        WHERE eq.competition_id = c.id
          AND eq.round_id = o.round_id
          AND eq.email_type = '${EMAIL_TYPE}'
      )

      -- Opt-outs, defined once in services/emailPreference.js
      AND ${notOptedOutSql({ userColumn: 'u.id', competitionColumn: 'c.id', groupParam: '$1' })}

    ORDER BY t.outstanding_count DESC, c.id
  `, [
    groupFor(EMAIL_TYPE),        // $1
    String(REPORT_WINDOW_HOURS), // $2
    competition_id,              // $3
    BOT_EMAIL_LIKE,              // $4
    String(REPORT_CUTOFF_HOURS)  // $5
  ]);

  return result.rows;
}

/*
Matchday's half. "Still to pick" means no prediction at all. Matchday has no guests, and nobody
goes out, so the summary is the best score and the top of the table.
*/
const MATCHDAY_SQL = `
    WITH open_round AS (
      SELECT
        c.id         AS competition_id,
        r.id         AS round_id,
        r.round_number,
        r.lock_time
      FROM competition c
      INNER JOIN round r
        ON r.competition_id = c.id
      WHERE UPPER(c.status) != 'COMPLETE'
        AND ${notArchivedSql('c')}
        AND ${isMatchdaySql('c')}
        AND r.lock_time IS NOT NULL
        AND r.lock_time > NOW()
        AND r.lock_time <= NOW() + ($2 || ' hours')::interval
        AND r.lock_time > NOW() + ($4 || ' hours')::interval
        AND EXISTS (SELECT 1 FROM fixture f WHERE f.round_id = r.id)
        AND ($3::int IS NULL OR c.id = $3::int)
    ),

    member AS (
      SELECT
        o.competition_id,
        o.round_id,
        cu.player_display_name AS display_name,
        NOT EXISTS (
          SELECT 1 FROM prediction pr
          WHERE pr.user_id = cu.user_id AND pr.round_id = o.round_id
        ) AS no_prediction
      FROM open_round o
      INNER JOIN competition_user cu
        ON cu.competition_id = o.competition_id
        AND cu.status = 'active'
    ),

    tally AS (
      SELECT
        competition_id,
        round_id,
        COUNT(*)                                     AS player_count,
        COUNT(*) FILTER (WHERE no_prediction)        AS outstanding_count,
        ARRAY_AGG(display_name ORDER BY display_name)
          FILTER (WHERE no_prediction)               AS player_names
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
      c.end_value              AS rounds_total,
      o.round_id,
      o.round_number,
      o.lock_time,
      t.player_count,
      t.outstanding_count,
      t.player_names,
      last_round.id            AS last_round_id,
      last_round.round_number  AS last_round_number

    FROM tally t
    INNER JOIN open_round o  ON o.competition_id = t.competition_id AND o.round_id = t.round_id
    INNER JOIN competition c ON c.id = t.competition_id
    INNER JOIN app_user u    ON u.id = c.organiser_id

    LEFT JOIN LATERAL (
      SELECT r.id, r.round_number
      FROM round r
      WHERE r.competition_id = c.id
        AND r.round_number = o.round_number - 1
        AND EXISTS (SELECT 1 FROM fixture f WHERE f.round_id = r.id)
        AND NOT EXISTS (SELECT 1 FROM fixture f WHERE f.round_id = r.id AND f.processed IS NULL)
      LIMIT 1
    ) last_round ON true

    WHERE t.player_count > 0
      AND t.outstanding_count > 0
      AND u.email IS NOT NULL
      AND u.email != ''
      AND u.email NOT LIKE '%@lms-guest.com'
      AND NOT EXISTS (
        SELECT 1
        FROM email_queue eq
        WHERE eq.competition_id = c.id
          AND eq.round_id = o.round_id
          AND eq.email_type = '${EMAIL_TYPE}'
      )
      AND ${notOptedOutSql({ userColumn: 'u.id', competitionColumn: 'c.id', groupParam: '$1' })}

    ORDER BY t.outstanding_count DESC, c.id
`;

/**
 * Every competition whose organiser should get this week's report, in either game. One email per
 * competition per round, as before.
 *
 * @param {object} [opts]
 * @param {number} [opts.competition_id]
 * @returns {Promise<Array>}
 */
async function findCandidates(opts = {}) {
  const competitionId = opts.competition_id || null;
  const [lms, matchday] = await Promise.all([
    findLmsCandidates({ competition_id: competitionId }),
    query(MATCHDAY_SQL, [
      groupFor(EMAIL_TYPE),        // $1
      String(REPORT_WINDOW_HOURS), // $2
      competitionId,               // $3
      String(REPORT_CUTOFF_HOURS)  // $4
    ]).then((result) => result.rows)
  ]);
  return [...lms, ...matchday].sort((a, b) =>
    Number(b.outstanding_count) - Number(a.outstanding_count) || a.competition_id - b.competition_id);
}

/** Matchday's subject: the same shape as LMS's, in Matchday's word. */
const matchdaySubjectFor = (outstandingCount, lockTime, competitionName) =>
  outstandingCount > 0
    ? `${outstandingCount} still to predict by ${formatUkShort(lockTime)} — ${competitionName}`
    : `All predicted for ${formatUkShort(lockTime)} — ${competitionName}`;

/** The subject for either game, from the template data. */
const subjectForData = (data) => (data.game_type === 'matchday' ? matchdaySubjectFor : subjectFor)(
  data.outstanding_count, data.lock_time, data.competition_name);

/** How many of the table's top rows the summary shows. */
const TABLE_TOP = 5;

/**
 * The template data for a Matchday report: who has not predicted, and - once the previous round
 * is settled - its best score and the top of the table (services/matchdayTable.js, §4.2).
 */
async function matchdayTemplateData(candidate) {
  const token = await getOrCreateToken(candidate.user_id);
  const unsubscribe = token ? unsubscribeLinks(token, groupFor(EMAIL_TYPE)) : null;
  const names = candidate.player_names || [];

  let last_round = null;
  if (candidate.last_round_id) {
    /*
    The round's best score, and everybody who made it. Names are the organiser's own names for
    their players (player_display_name), as in the outstanding list.
    */
    const best = await query(`
      WITH scores AS (
        SELECT cu.player_display_name AS display_name, SUM(p.points) AS points
        FROM prediction p
        INNER JOIN competition_user cu
          ON cu.competition_id = p.competition_id AND cu.user_id = p.user_id
        WHERE p.round_id = $1 AND p.points IS NOT NULL
        GROUP BY cu.player_display_name
      )
      SELECT points, ARRAY_AGG(display_name ORDER BY display_name) AS names
      FROM scores
      WHERE points = (SELECT MAX(points) FROM scores)
      GROUP BY points
    `, [candidate.last_round_id]);

    const table = await getRecentMatchdayTable(candidate.competition_id);
    last_round = {
      round_number: Number(candidate.last_round_number),
      best_points: best.rows.length ? Number(best.rows[0].points) : null,
      best_names: best.rows.length ? best.rows[0].names : [],
      table_top: (table ? table.rows : []).slice(0, TABLE_TOP).map((r) => ({
        position: r.position,
        display_name: r.display_name,
        total: r.total
      }))
    };
  }

  return {
    game_type: 'matchday',
    email_tracking_id: `${EMAIL_TYPE}_${candidate.competition_id}_${candidate.round_id}_${Date.now()}`,
    unsubscribe,
    user_email: candidate.user_email,
    user_display_name: candidate.user_display_name,
    competition_id: candidate.competition_id,
    competition_name: candidate.competition_name,
    round_number: Number(candidate.round_number),
    rounds_total: candidate.rounds_total ? Number(candidate.rounds_total) : null,
    lock_time: candidate.lock_time,
    correct_at: formatUk(new Date(), { hour: 'numeric', minute: '2-digit', hour12: true }),
    player_count: Number(candidate.player_count),
    outstanding_count: Number(candidate.outstanding_count),
    players: {
      count: Number(candidate.outstanding_count),
      shown: names.slice(0, NAME_CAP),
      others: Math.max(0, names.length - NAME_CAP)
    },
    last_round
  };
}

/**
 * Build the template data one report needs, for whichever game the competition is.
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
 * The template data for an LMS report. Names and summary come from findCandidates, avoiding an N+1.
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
    cannot_pick_names,
    last_round_number,
    survivors_sample,
    out_count,
    out_sample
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
    round_number: Number(round_number),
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
    },

    /* Null drops the whole summary from the template, which is different from a count of zero. */
    last_round: last_round_number == null ? null : {
      round_number: Number(last_round_number),
      out_count: Number(out_count) || 0,
      out_sample: out_sample || null,
      /* Names only: the count is player_count. */
      survivors_sample: survivors_sample || null
    }
  };
}

/**
 * Queue one report, and open its tracking row.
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
    console.error('organiserRound.queueCandidate failed:', {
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
  REPORT_WINDOW_HOURS,
  NAME_CAP,
  SAMPLE_SIZE,
  findCandidates,
  buildTemplateData,
  queueCandidate
};
