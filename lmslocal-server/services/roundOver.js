/*
=======================================================================================================================================
Round Over Service
=======================================================================================================================================
Purpose: Tells players a round is settled and the next is open. One email per PERSON across both
         games (docs/matchday.md §9.1). email_type is 'results'.

Who qualifies:
- the latest fully processed round is followed by one that has fixtures and has NOT locked. Without
  a next round it is a dead end; after lock it is too late to be useful. No exemptions (2026-09-12)
- became ready within ROUND_OVER_WINDOW_DAYS
- was in the settled round (player_progress), so earlier eliminations are not told again
- has not already picked in the next round; the LMS organiser is exempt, as their copy is the report
- real email, competition not archived, not already queued for this round, not opted out

"Did your team win?" is player_progress.outcome; "are you still in?" is competition_user.status. A
player with a life left loses and stays in, so neither gives the other.
=======================================================================================================================================
*/

const { query } = require('../database');
const { ROUND_OVER_WINDOW_DAYS } = require('./emailExpiry');
const { notOptedOutSql, groupFor, getOrCreateToken, unsubscribeLinks } = require('./emailPreference');
const { notArchivedSql } = require('./competitionEngagement');
const { isLmsSql, isMatchdaySql } = require('./gameType');
const { getRecentMatchdayTable } = require('./matchdayTable');
const { groupByPerson, queueBundle, lmsFirst } = require('./emailBundle');

const EMAIL_TYPE = 'results';

// How many names are listed each way. Counts are always exact; this caps only the sample.
const SAMPLE_SIZE = 5;

/**
 * A function because the tracking row and the template must carry the same subject.
 */
const subjectFor = (competitionName, roundNumber) => `${competitionName} — Round ${roundNumber} results`;

/**
 * LMS items, one row per player per competition. Always platform-wide: findCandidates needs every
 * competition a person has news in, and applies the scope after grouping.
 *
 * @returns {Promise<Array>} item rows, each carrying everything lmsTemplateData needs
 */
async function findLmsItems() {
  const competition_id = null;

  const result = await query(`
    SELECT
      'lms'                  AS game_type,
      pp.player_id           AS user_id,
      u.email                AS user_email,
      u.display_name         AS user_display_name,
      c.id                   AS competition_id,
      c.name                 AS competition_name,
      UPPER(c.status)         AS competition_status,

      last_round.id          AS round_id,
      last_round.round_number,
      last_round.settled_at,

      -- This player's own round: what they picked and how it went.
      pp.chosen_team,

      /*
      The full team name, looked up in this competition's own list because short names repeat across
      lists. NULL for NO-PICK or a removed team; the template then uses the code.
      */
      (
        SELECT t.name
        FROM team t
        WHERE t.team_list_id = c.team_list_id
          AND t.short_name = pp.chosen_team
        LIMIT 1
      ) AS chosen_team_name,
      pp.outcome,
      -- Their match was VOID: they went through without winning, and the email must not say they won.
      (SELECT f.result = 'VOID' FROM fixture f WHERE f.id = pp.fixture_id) AS pick_void,
      cu.status              AS player_status,
      cu.lives_remaining,

      /* Adds an organiser block to their copy. A separate email would lose to this one in the quiet period. */
      (pp.player_id = c.organiser_id) AS is_organiser,

      -- The shape of the competition after this round. Constant per competition, so these are
      -- subqueries rather than a per-recipient lookup - see the N+1 rule in CLAUDE.md.
      (
        SELECT COUNT(*) FROM competition_user s
        WHERE s.competition_id = c.id AND s.status = 'active'
      ) AS survivors_count,
      (
        SELECT COUNT(*) FROM player_progress pp2
        INNER JOIN competition_user cu2
          ON cu2.competition_id = c.id AND cu2.user_id = pp2.player_id
        WHERE pp2.round_id = last_round.id
          AND pp2.outcome = 'LOSE'
          AND cu2.status = 'out'
      ) AS out_this_round_count,
      (
        SELECT string_agg(x.display_name, ', ')
        FROM (
          SELECT su.display_name
          FROM competition_user s
          INNER JOIN app_user su ON su.id = s.user_id
          WHERE s.competition_id = c.id AND s.status = 'active'
          ORDER BY su.display_name
          LIMIT ${SAMPLE_SIZE}
        ) x
      ) AS survivors_sample,
      (
        SELECT string_agg(x.display_name, ', ')
        FROM (
          SELECT ou.display_name
          FROM player_progress pp3
          INNER JOIN competition_user cu3
            ON cu3.competition_id = c.id AND cu3.user_id = pp3.player_id
          INNER JOIN app_user ou ON ou.id = pp3.player_id
          WHERE pp3.round_id = last_round.id
            AND pp3.outcome = 'LOSE'
            AND cu3.status = 'out'
          ORDER BY ou.display_name
          LIMIT ${SAMPLE_SIZE}
        ) x
      ) AS out_this_round_sample,

      -- What happens next. Null throughout when the competition has finished.
      next_round.id           AS next_round_id,
      next_round.round_number AS next_round_number,
      next_round.lock_time    AS next_deadline,
      (
        SELECT json_agg(json_build_object(
                 'home', f.home_team,
                 'away', f.away_team,
                 'kickoff', f.kickoff_time
               ) ORDER BY f.kickoff_time, f.id)
        FROM fixture f WHERE f.round_id = next_round.id
      ) AS next_fixtures

    FROM competition c

    /* The highest round with every fixture processed. LATERAL so only that round is aggregated. */
    INNER JOIN LATERAL (
      SELECT
        r.id,
        r.round_number,
        /* For the admin screen's date column; the template does not use it. */
        (SELECT MAX(f2.processed) FROM fixture f2 WHERE f2.round_id = r.id) AS settled_at
      FROM round r
      WHERE r.competition_id = c.id
        AND EXISTS (SELECT 1 FROM fixture f WHERE f.round_id = r.id)
        AND NOT EXISTS (SELECT 1 FROM fixture f WHERE f.round_id = r.id AND f.processed IS NULL)
      ORDER BY r.round_number DESC
      LIMIT 1
    ) last_round ON true

    /* The next round, only if it has fixtures. */
    LEFT JOIN LATERAL (
      SELECT r.id, r.round_number, r.lock_time, r.created_at
      FROM round r
      WHERE r.competition_id = c.id
        AND r.round_number = last_round.round_number + 1
        AND EXISTS (SELECT 1 FROM fixture f WHERE f.round_id = r.id)
      LIMIT 1
    ) next_round ON true

    -- Who was in that round. This is the recipient list.
    INNER JOIN player_progress pp
      ON pp.round_id = last_round.id

    INNER JOIN competition_user cu
      ON cu.competition_id = c.id
      AND cu.user_id = pp.player_id

    INNER JOIN app_user u
      ON u.id = pp.player_id
      AND u.email IS NOT NULL
      AND u.email != ''
      AND u.email NOT LIKE '%@lms-guest.com'

    WHERE
      -- Archived competitions get no email at all. See notArchivedSql.
      ${notArchivedSql('c')} AND
      -- Last Man Standing's copy: no other game receives it. See isLmsSql.
      ${isLmsSql('c')} AND

      /* The next round must exist. A competition's ending belongs to game_complete. */
      next_round.id IS NOT NULL

      /*
      Already picked in the next round -> not sent: they are back in the app. The organiser is exempt
      because their copy reports on the whole competition.
      */
      AND (
        pp.player_id = c.organiser_id
        OR NOT EXISTS (
          SELECT 1 FROM pick pk
          WHERE pk.round_id = next_round.id
            AND pk.user_id = pp.player_id
        )
      )

      /*
      Nobody is told once the next round locks (2026-09-12): by then the news is stale and the deadline
      has gone. A missing lock_time counts as open.
      */
      AND (
        next_round.lock_time IS NULL
        OR next_round.lock_time > NOW()
      )

      -- Became ready recently - see ROUND_OVER_WINDOW_DAYS. GREATEST skips the NULL next round
      -- of a finished competition, leaving the settle.
      AND GREATEST(last_round.settled_at, next_round.created_at) > NOW() - ($3 || ' days')::interval

      -- Once per player per round.
      AND NOT EXISTS (
        SELECT 1 FROM email_queue eq
        WHERE eq.user_id = u.id
          AND eq.competition_id = c.id
          AND eq.round_id = last_round.id
          AND eq.email_type = '${EMAIL_TYPE}'
      )

      -- Opt-outs, defined once in services/emailPreference.js
      AND ${notOptedOutSql({ userColumn: 'u.id', competitionColumn: 'c.id', groupParam: '$2' })}

      -- Optional competition filter. Passing NULL leaves every competition in.
      AND ($1::int IS NULL OR c.id = $1)

    ORDER BY c.id, u.id
  `, [competition_id, groupFor(EMAIL_TYPE), String(ROUND_OVER_WINDOW_DAYS)]);

  return result.rows;
}

/**
 * The template data for one LMS competition, alone or inside a bundled email.
 *
 * @param {object} candidate - an LMS item row from findLmsItems
 * @returns {Promise<object>}
 */
async function lmsTemplateData(candidate) {
  const {
    user_id,
    user_email,
    user_display_name,
    competition_id,
    competition_name,
    competition_status,
    round_id,
    round_number,
    chosen_team,
    chosen_team_name,
    outcome,
    pick_void,
    player_status,
    lives_remaining,
    survivors_count,
    out_this_round_count,
    survivors_sample,
    out_this_round_sample,
    next_round_number,
    next_deadline,
    next_fixtures,
    is_organiser
  } = candidate;

  const token = await getOrCreateToken(user_id);
  const unsubscribe = token ? unsubscribeLinks(token, groupFor(EMAIL_TYPE)) : null;

  const survivors = Number(survivors_count) || 0;

  /* Always false, since a next round is required. Kept because the template reads these keys. */
  const isComplete = competition_status === 'COMPLETE';

  return {
    email_tracking_id: `${EMAIL_TYPE}_${competition_id}_${round_id}_${user_id}_${Date.now()}`,
    unsubscribe,
    user_email,
    user_display_name,
    competition_id,
    competition_name,
    round_id,
    round_number: Number(round_number),

    /* missed_pick comes from the raw code: 'NO-PICK' is a real value with no team to look up. */
    chosen_team: chosen_team_name || chosen_team,
    outcome,
    pick_void: pick_void === true,
    missed_pick: chosen_team === 'NO-PICK',
    survived: player_status === 'active',
    lives_remaining: Number(lives_remaining) || 0,

    survivors_count: survivors,
    out_this_round_count: Number(out_this_round_count) || 0,
    survivors_sample: survivors_sample || null,
    out_this_round_sample: out_this_round_sample || null,

    /* A real boolean, because this is stored as JSON. */
    is_organiser: is_organiser === true,

    /* One survivor is a winner; none means everyone left went out together. */
    competition_complete: isComplete,
    winner_names: isComplete ? survivors_sample : null,
    is_draw: isComplete && survivors !== 1,

    // What happens next. All null when the competition has finished.
    next_round_number: next_round_number ? Number(next_round_number) : null,
    next_deadline: next_deadline || null,
    next_fixtures: next_fixtures || [],

    user_id
  };
}

/*
Matchday's half, with the same readiness rule. Recipients are all members, since nobody is
eliminated; any one prediction counts as already back; no organiser exemption, because their copy
has no organiser block.
*/
const MATCHDAY_ITEMS_SQL = `
    SELECT
      'matchday'             AS game_type,
      cu.user_id,
      u.email                AS user_email,
      u.display_name         AS user_display_name,
      c.id                   AS competition_id,
      c.name                 AS competition_name,
      UPPER(c.status)        AS competition_status,
      c.end_value            AS rounds_total,

      last_round.id          AS round_id,
      last_round.round_number,
      last_round.settled_at,

      next_round.id           AS next_round_id,
      next_round.round_number AS next_round_number,
      next_round.lock_time    AS next_deadline,
      (
        SELECT json_agg(json_build_object(
                 'home', f.home_team,
                 'away', f.away_team,
                 'kickoff', f.kickoff_time
               ) ORDER BY f.kickoff_time, f.id)
        FROM fixture f WHERE f.round_id = next_round.id
      ) AS next_fixtures

    FROM competition c

    INNER JOIN LATERAL (
      SELECT
        r.id,
        r.round_number,
        (SELECT MAX(f2.processed) FROM fixture f2 WHERE f2.round_id = r.id) AS settled_at
      FROM round r
      WHERE r.competition_id = c.id
        AND EXISTS (SELECT 1 FROM fixture f WHERE f.round_id = r.id)
        AND NOT EXISTS (SELECT 1 FROM fixture f WHERE f.round_id = r.id AND f.processed IS NULL)
      ORDER BY r.round_number DESC
      LIMIT 1
    ) last_round ON true

    LEFT JOIN LATERAL (
      SELECT r.id, r.round_number, r.lock_time, r.created_at
      FROM round r
      WHERE r.competition_id = c.id
        AND r.round_number = last_round.round_number + 1
        AND EXISTS (SELECT 1 FROM fixture f WHERE f.round_id = r.id)
      LIMIT 1
    ) next_round ON true

    INNER JOIN competition_user cu
      ON cu.competition_id = c.id
      AND cu.status = 'active'

    INNER JOIN app_user u
      ON u.id = cu.user_id
      AND u.email IS NOT NULL
      AND u.email != ''
      AND u.email NOT LIKE '%@lms-guest.com'

    WHERE
      ${notArchivedSql('c')} AND
      ${isMatchdaySql('c')} AND
      next_round.id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM prediction pr
        WHERE pr.round_id = next_round.id
          AND pr.user_id = cu.user_id
      )
      AND (
        next_round.lock_time IS NULL
        OR next_round.lock_time > NOW()
      )
      AND GREATEST(last_round.settled_at, next_round.created_at) > NOW() - ($3 || ' days')::interval
      AND NOT EXISTS (
        SELECT 1 FROM email_queue eq
        WHERE eq.user_id = u.id
          AND eq.competition_id = c.id
          AND eq.round_id = last_round.id
          AND eq.email_type = '${EMAIL_TYPE}'
      )
      AND ${notOptedOutSql({ userColumn: 'u.id', competitionColumn: 'c.id', groupParam: '$2' })}
      AND ($1::int IS NULL OR c.id = $1)

    ORDER BY c.id, u.id
`;

/**
 * Every PERSON who should be told a round is settled, with every competition that has news for them.
 * The lead item is the one whose next round locks first.
 *
 * @param {object} [opts]
 * @param {number} [opts.competition_id] - only people with news in this competition
 * @returns {Promise<Array>} one candidate per person: the lead item's fields, plus `items`
 */
async function findCandidates(opts = {}) {
  const params = [null, groupFor(EMAIL_TYPE), String(ROUND_OVER_WINDOW_DAYS)];
  const [lms, matchday] = await Promise.all([
    findLmsItems(),
    query(MATCHDAY_ITEMS_SQL, params).then((result) => result.rows)
  ]);

  const deadline = (item) => (item.next_deadline ? new Date(item.next_deadline).getTime() : Infinity);

  return groupByPerson([...lms, ...matchday], {
    competitionId: opts.competition_id || null,
    order: (a, b) =>
      deadline(a) - deadline(b)
      || lmsFirst(a) - lmsFirst(b)
      || a.competition_id - b.competition_id
  });
}

/* One LMS competition only: rendered as it was before Matchday. Older queued rows have no items. */
const isLegacyLms = (candidate) =>
  !candidate.items || (candidate.items.length === 1 && candidate.items[0].game_type === 'lms');

/** How many of the table's top rows the email shows. Everyone else sees their own line. */
const TABLE_TOP = 5;

/**
 * One Matchday competition's part of the email. Totals come from services/matchdayTable.js.
 */
async function matchdayItemData(item) {
  const own = await query(`
    SELECT
      COUNT(*)                                  AS predictions,
      COALESCE(SUM(points), 0)                  AS points,
      COUNT(*) FILTER (WHERE points = 3)        AS right_count,
      -- A draw scores only on the away team (docs/matchday.md §1), so this counts away draws.
      COUNT(*) FILTER (WHERE points = 1)        AS draw_count
    FROM prediction
    WHERE user_id = $1 AND round_id = $2
  `, [item.user_id, item.round_id]);

  const table = await getRecentMatchdayTable(item.competition_id);
  const rows = table ? table.rows : [];
  const mine = rows.find((r) => r.user_id === item.user_id) || null;
  const o = own.rows[0];

  return {
    game_type: 'matchday',
    competition_id: item.competition_id,
    competition_name: item.competition_name,
    round_id: item.round_id,
    round_number: Number(item.round_number),
    rounds_total: item.rounds_total ? Number(item.rounds_total) : null,

    predictions: Number(o.predictions) || 0,
    round_points: Number(o.points) || 0,
    right_count: Number(o.right_count) || 0,
    draw_count: Number(o.draw_count) || 0,

    position: mine ? mine.position : null,
    position_shared: mine ? rows.filter((r) => r.position === mine.position).length > 1 : false,
    total: mine ? mine.total : null,
    player_count: rows.length,
    table_top: rows.slice(0, TABLE_TOP).map((r) => ({
      position: r.position,
      display_name: r.display_name,
      total: r.total,
      is_me: r.user_id === item.user_id
    })),

    next_round_number: item.next_round_number ? Number(item.next_round_number) : null,
    next_deadline: item.next_deadline || null,
    next_fixtures: item.next_fixtures || []
  };
}

/**
 * Build the template data one email needs. Without items, the template renders the single-LMS email.
 *
 * @param {object} candidate - from findCandidates
 * @returns {Promise<object>} template data, stored on email_queue.template_data
 */
async function buildTemplateData(candidate) {
  if (isLegacyLms(candidate)) return lmsTemplateData(candidate);

  const { user_id, user_email, user_display_name, competition_id, round_id } = candidate;
  const token = await getOrCreateToken(user_id);
  const unsubscribe = token ? unsubscribeLinks(token, groupFor(EMAIL_TYPE)) : null;

  const items = [];
  for (const item of candidate.items) {
    if (item.game_type === 'matchday') {
      items.push(await matchdayItemData(item));
    } else {
      const lms = await lmsTemplateData(item);
      delete lms.unsubscribe;
      delete lms.email_tracking_id;
      items.push({ game_type: 'lms', ...lms });
    }
  }

  return {
    email_tracking_id: `${EMAIL_TYPE}_${competition_id}_${round_id}_${user_id}_${Date.now()}`,
    unsubscribe,
    user_email,
    user_display_name,
    competition_id,
    round_id,
    user_id,
    items
  };
}

/**
 * The subject for any Round Over, from its template data. One competition keeps its subject,
 * which names no game ("X — Round 3 results") and so serves both. More than one names neither
 * competition: there is no room for two names in what a phone shows.
 *
 * @param {object} templateData - as built by buildTemplateData
 * @returns {string}
 */
function subjectForData(templateData) {
  const { items } = templateData;
  if (!items) return subjectFor(templateData.competition_name, templateData.round_number);
  if (items.length === 1) return subjectFor(items[0].competition_name, items[0].round_number);
  return `Your results — ${items.length} competitions`;
}

/**
 * The push notification that goes WITH this email, for someone who has the app (2026-11-27).
 *
 * THE EMAIL IS THE MASTER. services/emailPush.js sends it only when this email was sent, and it
 * says what the email says: the subject as its title, the email's opening sentence - this player's
 * own round - as its body. The sentences are the template's own functions, not copies.
 *
 * THE TAP GOES WHERE THE EMAIL GOES. One competition: its page (`type: results` is not one the app
 * names, so it takes the default, the competition's own page - where the result and the next round
 * are). More than one: the email's button is the dashboard, so the push names no competition and
 * the app just opens.
 *
 * @param {object} templateData - as built by buildTemplateData
 * @returns {{type: string, title: string, body: string, data: object, record: object}}
 */
function pushFor(templateData) {
  // Required here, not at the top: emailService requires this file at load for its subjects.
  const { lmsRoundOverResultLine, matchdayRoundOverResultLine, roundOverBundleIntro } = require('./emailService');
  const { items } = templateData;
  const title = subjectForData(templateData);

  if (!items) {
    const record = {
      competition_id: templateData.competition_id,
      round_id: templateData.round_id,
      round_number: templateData.round_number
    };
    return { type: EMAIL_TYPE, title, body: lmsRoundOverResultLine(templateData), data: record, record };
  }

  const lead = items[0];
  const record = { competition_id: lead.competition_id, round_id: lead.round_id, round_number: lead.round_number };

  if (items.length === 1) {
    // A single item is always Matchday: one LMS competition is the no-`items` shape above.
    const body = lead.game_type === 'matchday'
      ? matchdayRoundOverResultLine(lead)
      : lmsRoundOverResultLine(lead);
    return { type: EMAIL_TYPE, title, body, data: record, record };
  }

  return { type: EMAIL_TYPE, title, body: roundOverBundleIntro(items), data: {}, record };
}

/**
 * Queue one email, and open its tracking row. One queue row per competition in the email - see
 * queueBundle in services/emailBundle.js.
 *
 * @param {object} candidate - from findCandidates
 * @returns {Promise<{success: boolean, queue_id?: number, queue_ids?: number[], template_data?: object, error?: string}>}
 */
async function queueCandidate(candidate) {
  try {
    const templateData = await buildTemplateData(candidate);
    const { queue_id, queue_ids } = await queueBundle({
      emailType: EMAIL_TYPE,
      candidate,
      templateData,
      subject: subjectForData(templateData)
    });
    return { success: true, queue_id, queue_ids, template_data: templateData };
  } catch (error) {
    console.error('roundOver.queueCandidate failed:', { competition_id: candidate.competition_id, user_id: candidate.user_id, error: error.message });
    return { success: false, error: error.message };
  }
}

module.exports = {
  EMAIL_TYPE,
  SAMPLE_SIZE,
  subjectFor,
  subjectForData,
  pushFor,
  findCandidates,
  buildTemplateData,
  queueCandidate
};
