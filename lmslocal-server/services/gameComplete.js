/*
=======================================================================================================================================
Game Complete Service
=======================================================================================================================================
Purpose: Tells everyone who took part that a competition has finished, and how. Both games.

Who qualifies: every member with a real email, winner or eliminated, of a competition that became
COMPLETE recently. Once ever per player per competition, not opted out.

LMS outcome is the number of players still active: 1 is a named winner; 0 or 2+ is a draw with
nobody named, because what that means is the organiser's to decide.
=======================================================================================================================================
*/

const { query } = require('../database');
const { GAME_COMPLETE_WINDOW_DAYS } = require('./emailExpiry');
const { notOptedOutSql, groupFor, getOrCreateToken, unsubscribeLinks } = require('./emailPreference');
const { notArchivedSql } = require('./competitionEngagement');
const { isLmsSql, isMatchdaySql } = require('./gameType');
const { getRecentMatchdayTable } = require('./matchdayTable');

const EMAIL_TYPE = 'game_complete';

/**
 * The result is in the subject because it is the news, and a winner should not read their own win in
 * the third person. No outcome gives the plain form.
 *
 * @param {string} competitionName
 * @param {object} [outcome] - { survivor_count, winner_names, recipient_survived }
 */
const subjectFor = (competitionName, outcome = null) => {
  if (!outcome) return `${competitionName} has finished`;

  const { survivor_count, winner_names, recipient_survived } = outcome;

  if (survivor_count === 1) {
    return recipient_survived ? `You won ${competitionName}` : `${winner_names} won ${competitionName}`;
  }
  // Every other ending is a draw, and a draw names nobody.
  return `${competitionName} ends with no winner`;
};

/**
 * Matchday's subject. A tie at the top is a shared win with names, not a draw (docs/matchday.md §5.3).
 *
 * @param {string} competitionName
 * @param {object} [outcome] - { winner_names, winner_count, recipient_won }
 */
const matchdaySubjectFor = (competitionName, outcome = null) => {
  if (!outcome) return `${competitionName} has finished`;
  const { winner_names, winner_count, recipient_won } = outcome;
  if (winner_count === 1) {
    return recipient_won ? `You won ${competitionName}` : `${winner_names} won ${competitionName}`;
  }
  return recipient_won ? `You share the win in ${competitionName}` : `${competitionName} ends in a shared win`;
};

/** The subject for either game, from the template data. */
const subjectForData = (data) => (data.game_type === 'matchday'
  ? matchdaySubjectFor(data.competition_name, data)
  : subjectFor(data.competition_name, data));

/**
 * The push that goes with this email, in the email's own words. No round: this is about a competition.
 *
 * @param {object} templateData - as built by buildTemplateData
 * @returns {{type: string, title: string, body: string, data: object, record: object}}
 */
function pushFor(templateData) {
  // Required here, not at the top: emailService requires this file at load for its subjects.
  const { lmsGameCompleteLines, matchdayGameCompleteLines } = require('./emailService');
  const body = templateData.game_type === 'matchday'
    ? matchdayGameCompleteLines(templateData).body
    : lmsGameCompleteLines(templateData).outcomeLine;
  const record = { competition_id: templateData.competition_id, round_id: null, round_number: null };
  return { type: EMAIL_TYPE, title: subjectForData(templateData), body, data: record, record };
}

/**
 * Everyone who should be told their LMS competition has finished.
 *
 * @param {object} [opts]
 * @param {number} [opts.competition_id] - restrict to one competition. Omit to scan them all.
 * @returns {Promise<Array>} candidate rows, each carrying everything buildTemplateData needs
 */
async function findLmsCandidates(opts = {}) {
  const { competition_id = null } = opts;

  const result = await query(`
    SELECT
      cu.user_id,
      u.email                AS user_email,
      u.display_name         AS user_display_name,
      cu.status              AS user_status,
      c.id                   AS competition_id,
      c.name                 AS competition_name,

      -- How the competition ended. Same for every recipient; see the note above.
      (
        SELECT COUNT(*) FROM competition_user s
        WHERE s.competition_id = c.id AND s.status = 'active'
      ) AS survivor_count,

      /* When the last result was processed, not the last lock: a round can sit unsettled for days. */
      (
        SELECT MAX(f.processed)
        FROM fixture f
        INNER JOIN round r ON r.id = f.round_id
        WHERE r.competition_id = c.id
      ) AS finished_at,
      (
        SELECT string_agg(su.display_name, ', ' ORDER BY su.display_name)
        FROM competition_user s
        INNER JOIN app_user su ON su.id = s.user_id
        WHERE s.competition_id = c.id AND s.status = 'active'
      ) AS winner_names,
      (
        SELECT COUNT(*) FROM competition_user p WHERE p.competition_id = c.id
      ) AS player_count,
      (
        SELECT MAX(r.round_number) FROM round r WHERE r.competition_id = c.id
      ) AS rounds_played,

      /* The round this recipient went out in. A missed pick is a LOSE row too. NULL for a survivor. */
      (
        SELECT MAX(pp.round_number)
        FROM player_progress pp
        WHERE pp.player_id = cu.user_id
          AND pp.competition_id = c.id
          AND pp.outcome = 'LOSE'
      ) AS eliminated_round

    FROM competition c

    INNER JOIN competition_user cu
      ON cu.competition_id = c.id

    INNER JOIN app_user u
      ON u.id = cu.user_id
      AND u.email IS NOT NULL
      AND u.email != ''
      AND u.email NOT LIKE '%@lms-guest.com'

    WHERE UPPER(c.status) = 'COMPLETE'

      /*
      There is no completed_at, so the last result stands in. Without this, pruning email_queue would
      resend to every player of every finished competition.
      */
      AND (
        SELECT MAX(pp.created_at) FROM player_progress pp WHERE pp.competition_id = c.id
      ) > NOW() - ($3 || ' days')::interval

      /* Archiving before this goes costs the players their result for good. Andreas's call, 2026-09-04. */
      AND ${notArchivedSql('c')}
      -- Last Man Standing's copy: no other game receives it. See isLmsSql.
      AND ${isLmsSql('c')}

      -- Once ever, per player per competition. No cooldown: a competition finishes once.
      AND NOT EXISTS (
        SELECT 1 FROM email_queue eq
        WHERE eq.user_id = u.id
          AND eq.competition_id = c.id
          AND eq.email_type = '${EMAIL_TYPE}'
      )

      -- Opt-outs, defined once in services/emailPreference.js
      AND ${notOptedOutSql({ userColumn: 'u.id', competitionColumn: 'c.id', groupParam: '$2' })}

      -- Optional competition filter. Passing NULL leaves every competition in.
      AND ($1::int IS NULL OR c.id = $1)

    ORDER BY c.id, u.id
  `, [competition_id, groupFor(EMAIL_TYPE), String(GAME_COMPLETE_WINDOW_DAYS)]);

  return result.rows;
}

/*
Matchday's half. The outcome is not here: it comes from services/matchdayTable.js, the one place
the table is derived.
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
      (
        SELECT MAX(f.processed)
        FROM fixture f
        INNER JOIN round r ON r.id = f.round_id
        WHERE r.competition_id = c.id
      ) AS finished_at

    FROM competition c

    INNER JOIN competition_user cu
      ON cu.competition_id = c.id

    INNER JOIN app_user u
      ON u.id = cu.user_id
      AND u.email IS NOT NULL
      AND u.email != ''
      AND u.email NOT LIKE '%@lms-guest.com'

    WHERE UPPER(c.status) = 'COMPLETE'
      AND (
        SELECT MAX(f.processed)
        FROM fixture f
        INNER JOIN round r ON r.id = f.round_id
        WHERE r.competition_id = c.id
      ) > NOW() - ($3 || ' days')::interval
      AND ${notArchivedSql('c')}
      AND ${isMatchdaySql('c')}
      AND NOT EXISTS (
        SELECT 1 FROM email_queue eq
        WHERE eq.user_id = u.id
          AND eq.competition_id = c.id
          AND eq.email_type = '${EMAIL_TYPE}'
      )
      AND ${notOptedOutSql({ userColumn: 'u.id', competitionColumn: 'c.id', groupParam: '$2' })}
      AND ($1::int IS NULL OR c.id = $1)

    ORDER BY c.id, u.id
`;

/**
 * Everyone who should be told a competition has finished, in either game. One email per competition,
 * not per person: two endings inside 48 hours are rare (docs/matchday.md §9.1).
 *
 * @param {object} [opts]
 * @param {number} [opts.competition_id] - restrict to one competition. Omit to scan them all.
 * @returns {Promise<Array>}
 */
async function findCandidates(opts = {}) {
  const competitionId = opts.competition_id || null;
  const [lms, matchday] = await Promise.all([
    findLmsCandidates({ competition_id: competitionId }),
    query(MATCHDAY_SQL, [competitionId, groupFor(EMAIL_TYPE), String(GAME_COMPLETE_WINDOW_DAYS)])
      .then((result) => result.rows)
  ]);
  return [...lms, ...matchday].sort((a, b) => a.competition_id - b.competition_id || a.user_id - b.user_id);
}

/** How many of the final table's top rows the email shows. The recipient is added if lower. */
const FINAL_TABLE_TOP = 5;

/**
 * The template data for a Matchday ending: the winners, this player's finish, and the top of the
 * final table, all read from services/matchdayTable.js.
 */
async function matchdayTemplateData(candidate) {
  const { user_id, user_email, user_display_name, competition_id, competition_name, rounds_total } = candidate;

  const token = await getOrCreateToken(user_id);
  const unsubscribe = token ? unsubscribeLinks(token, groupFor(EMAIL_TYPE)) : null;

  const table = await getRecentMatchdayTable(competition_id);
  const rows = table ? table.rows : [];
  const winners = rows.filter((r) => r.position === 1);
  const mine = rows.find((r) => r.user_id === user_id) || null;

  const top = rows.slice(0, FINAL_TABLE_TOP);
  if (mine && !top.includes(mine)) top.push(mine);

  return {
    game_type: 'matchday',
    email_tracking_id: `${EMAIL_TYPE}_${competition_id}_${user_id}_${Date.now()}`,
    unsubscribe,
    user_email,
    user_display_name,
    competition_id,
    competition_name,
    rounds_played: Number(rounds_total) || (table ? table.rounds_settled : 0),
    player_count: rows.length,

    winner_count: winners.length,
    // "Jo", "Jo and Sam", "Jo, Sam and Alex" - read out in a sentence, never a bare list.
    winner_names: winners.length
      ? winners.map((w) => w.display_name).join(', ').replace(/, ([^,]*)$/, ' and $1')
      : null,
    winning_total: winners.length ? winners[0].total : null,
    /* By user_id, never by name: two players can share one. */
    recipient_won: winners.some((w) => w.user_id === user_id),

    position: mine ? mine.position : null,
    position_shared: mine ? rows.filter((r) => r.position === mine.position).length > 1 : false,
    total: mine ? mine.total : null,
    final_table: top.map((r) => ({
      position: r.position,
      display_name: r.display_name,
      total: r.total,
      is_me: r.user_id === user_id
    })),
    user_id
  };
}

/**
 * Build the template data one email needs, for whichever game the competition is.
 *
 * @param {object} candidate - a row from findCandidates
 * @returns {Promise<object>} template data, stored on email_queue.template_data
 */
async function buildTemplateData(candidate) {
  return candidate.game_type === 'matchday'
    ? matchdayTemplateData(candidate)
    : lmsTemplateData(candidate);
}

/**
 * The template data for an LMS ending - unchanged since before Matchday.
 *
 * @param {object} candidate - a row from findLmsCandidates
 * @returns {Promise<object>} template data, stored on email_queue.template_data
 */
async function lmsTemplateData(candidate) {
  const {
    user_id,
    user_email,
    user_display_name,
    user_status,
    competition_id,
    competition_name,
    survivor_count,
    winner_names,
    player_count,
    rounds_played,
    eliminated_round
  } = candidate;

  const token = await getOrCreateToken(user_id);
  const unsubscribe = token ? unsubscribeLinks(token, groupFor(EMAIL_TYPE)) : null;

  const survivors = Number(survivor_count) || 0;

  return {
    email_tracking_id: `${EMAIL_TYPE}_${competition_id}_${user_id}_${Date.now()}`,
    unsubscribe,
    user_email,
    user_display_name,
    competition_id,
    competition_name,
    survivor_count: survivors,
    // Null when nobody survived, which the template reads as the no-winner ending.
    winner_names: winner_names || null,
    /* From their own membership row, never by name: two players can share one. */
    recipient_survived: user_status === 'active',
    player_count: Number(player_count) || 0,
    rounds_played: Number(rounds_played) || 0,
    /* Gated on their membership, so a survivor is never told they went out. */
    eliminated_round: user_status === 'active' ? null : (Number(eliminated_round) || null),
    user_id
  };
}

/**
 * Queue one email, and open its tracking row.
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
      subjectForData(templateData)
    ]);

    return { success: true, queue_id: queueResult.rows[0].id, template_data: templateData };
  } catch (error) {
    console.error('gameComplete.queueCandidate failed:', { competition_id: candidate.competition_id, user_id: candidate.user_id, error: error.message });
    return { success: false, error: error.message };
  }
}

module.exports = {
  EMAIL_TYPE,
  subjectFor,
  matchdaySubjectFor,
  subjectForData,
  pushFor,
  findCandidates,
  buildTemplateData,
  queueCandidate
};
