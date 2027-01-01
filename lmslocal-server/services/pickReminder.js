/*
=======================================================================================================================================
Pick Reminder Service
=======================================================================================================================================
Purpose: Who gets a pick reminder, and how it is built. One email per PERSON, listing every
         competition where they still owe this round a choice, in either game. docs/matchday.md §9.

Who qualifies:
- competition not COMPLETE and not archived; player still active, with a real email
- round has fixtures and locks within REMINDER_WINDOW_HOURS
- no pick yet (LMS), or no prediction at all (Matchday)
- LMS: has a team they COULD pick. On a short round some cannot, and a reminder would ask for the
  impossible (Andreas, 2026-12-13; docs/allowed-teams.md §6)
- not already queued for this round, not opted out

routes/load-pick-reminder.js reads the LMS half only.
=======================================================================================================================================
*/

const { query } = require('../database');
const { notOptedOutSql, groupFor, getOrCreateToken, unsubscribeLinks } = require('./emailPreference');
const { formatUkShort } = require('./dateFormat');
const { notArchivedSql } = require('./competitionEngagement');
const { isLmsSql, isMatchdaySql } = require('./gameType');
const { getMatchdayTable } = require('./matchdayTable');
const { groupByPerson, queueBundle, lmsFirst } = require('./emailBundle');
const { hasPickableTeamSql } = require('./allowedTeams');

/**
 * The subject leads with the deadline: a phone shows about 40 characters, and the deadline is the
 * message. lock_time is never null or past here.
 */
const subjectFor = (competitionName, lockTime) =>
  `Pick by ${formatUkShort(lockTime)} — ${competitionName}`;

/* Matchday's subject: same shape, and "predict", never "pick" (docs/matchday.md §2). */
const matchdaySubjectFor = (competitionName, lockTime) =>
  `Predict by ${formatUkShort(lockTime)} — ${competitionName}`;


/*
How close to the lock a round must be. 30 since 2026-08-28, so a Saturday 11:30 lock is chased on
Friday morning rather than 2.5 hours before. Wider would chase evening locks a day early, and each
player only gets one reminder per round.

KEEP THIS ABOVE THE GAP BETWEEN CRON RUNS, or some lock times are never chased, silently.
*/
const REMINDER_WINDOW_HOURS = 30;


/*
One row per competition where a person owes a choice; findCandidates groups them by person, led by
the earliest deadline.
*/

const LMS_ITEMS_SQL = `
    SELECT
      'lms'                  AS game_type,
      cu.user_id,
      u.email                AS user_email,
      u.display_name         AS user_display_name,
      c.id                   AS competition_id,
      c.name                 AS competition_name,
      r.id                   AS round_id,
      r.round_number,
      r.lock_time,
      org.display_name       AS organizer_name

    FROM competition c

    INNER JOIN round r
      ON r.competition_id = c.id
      AND UPPER(c.status) != 'COMPLETE'
      -- Archived competitions get no email at all. See notArchivedSql.
      AND ${notArchivedSql('c')}
      -- Last Man Standing's half. Matchday's is MATCHDAY_ITEMS_SQL. See isLmsSql.
      AND ${isLmsSql('c')}

    INNER JOIN competition_user cu
      ON cu.competition_id = c.id
      AND cu.status = 'active'

    INNER JOIN app_user u
      ON u.id = cu.user_id
      AND u.email IS NOT NULL
      AND u.email != ''
      AND u.email NOT LIKE '%@lms-guest.com'

    LEFT JOIN app_user org
      ON org.id = c.organiser_id

    LEFT JOIN pick p
      ON p.user_id = u.id
      AND p.round_id = r.id

    WHERE p.id IS NULL
      AND r.lock_time IS NOT NULL
      AND r.lock_time > NOW()
      AND r.lock_time <= NOW() + ($3 || ' hours')::interval
      AND EXISTS (
        SELECT 1 FROM fixture f WHERE f.round_id = r.id
      )
      -- Something to pick. On a short round (a cup weekend) a player whose unused teams are all
      -- sitting it out cannot pick, and "pick by Saturday" would be an instruction they cannot
      -- follow. See hasPickableTeamSql and docs/allowed-teams.md §6.
      AND ${hasPickableTeamSql({ competition: 'c', userId: 'u.id', membership: 'cu', roundId: 'r.id' })}
      -- Already queued for this exact round. Covers sent rows too, so a reminder is not
      -- repeated by pressing the button twice.
      AND NOT EXISTS (
        SELECT 1
        FROM email_queue eq
        WHERE eq.user_id = u.id
          AND eq.competition_id = c.id
          AND eq.round_id = r.id
          AND eq.email_type = 'pick_reminder'
      )
      -- Opt-outs, defined once in services/emailPreference.js
      AND ${notOptedOutSql({ userColumn: 'u.id', competitionColumn: 'c.id', groupParam: '$2' })}
      -- Optional competition filter. Passing NULL leaves every competition in.
      AND ($1::int IS NULL OR c.id = $1)

    ORDER BY c.id, r.round_number, u.id
`;

/*
Matchday's half. Any one prediction counts as having chosen: skipping a match is never penalised
(docs/matchday.md §1).
*/
const MATCHDAY_ITEMS_SQL = `
    SELECT
      'matchday'             AS game_type,
      cu.user_id,
      u.email                AS user_email,
      u.display_name         AS user_display_name,
      c.id                   AS competition_id,
      c.name                 AS competition_name,
      c.end_value            AS rounds_total,
      r.id                   AS round_id,
      r.round_number,
      r.lock_time,
      org.display_name       AS organizer_name

    FROM competition c

    INNER JOIN round r
      ON r.competition_id = c.id
      AND UPPER(c.status) != 'COMPLETE'
      AND ${notArchivedSql('c')}
      AND ${isMatchdaySql('c')}

    INNER JOIN competition_user cu
      ON cu.competition_id = c.id
      AND cu.status = 'active'

    INNER JOIN app_user u
      ON u.id = cu.user_id
      AND u.email IS NOT NULL
      AND u.email != ''
      AND u.email NOT LIKE '%@lms-guest.com'

    LEFT JOIN app_user org
      ON org.id = c.organiser_id

    WHERE r.lock_time IS NOT NULL
      AND r.lock_time > NOW()
      AND r.lock_time <= NOW() + ($3 || ' hours')::interval
      AND EXISTS (
        SELECT 1 FROM fixture f WHERE f.round_id = r.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM prediction pr
        WHERE pr.user_id = u.id
          AND pr.round_id = r.id
      )
      AND NOT EXISTS (
        SELECT 1
        FROM email_queue eq
        WHERE eq.user_id = u.id
          AND eq.competition_id = c.id
          AND eq.round_id = r.id
          AND eq.email_type = 'pick_reminder'
      )
      AND ${notOptedOutSql({ userColumn: 'u.id', competitionColumn: 'c.id', groupParam: '$2' })}
      AND ($1::int IS NULL OR c.id = $1)

    ORDER BY c.id, r.round_number, u.id
`;

const itemParams = (competitionId) =>
  [competitionId, groupFor('pick_reminder'), String(REMINDER_WINDOW_HOURS)];

/**
 * LMS items only, one row per player per competition, for routes/load-pick-reminder.js.
 *
 * @param {object} [opts]
 * @param {number} [opts.competition_id]
 * @returns {Promise<Array>}
 */
async function findLmsCandidates(opts = {}) {
  const result = await query(LMS_ITEMS_SQL, itemParams(opts.competition_id ?? null));
  return result.rows;
}

/**
 * Every PERSON who should get a pick reminder, with every competition they owe a choice in.
 *
 * Per person because the quiet period would kill a second email. For the same reason the scope picks
 * who, not what: each person still carries all their items.
 *
 * @param {object} [opts]
 * @param {number} [opts.competition_id] - only people with an item in this competition
 * @returns {Promise<Array>} one candidate per person: the lead item's fields, plus `items`
 */
async function findCandidates(opts = {}) {
  const [lms, matchday] = await Promise.all([
    query(LMS_ITEMS_SQL, itemParams(null)),
    query(MATCHDAY_ITEMS_SQL, itemParams(null))
  ]);

  return groupByPerson([...lms.rows, ...matchday.rows], {
    competitionId: opts.competition_id || null,
    // Earliest deadline first; LMS before Matchday on a tie, since a missed pick costs a life.
    order: (a, b) =>
      new Date(a.lock_time) - new Date(b.lock_time)
      || lmsFirst(a) - lmsFirst(b)
      || a.competition_id - b.competition_id
  });
}

/* One LMS competition only: rendered as it was before Matchday. */
const isLegacyLms = (candidate) =>
  !candidate.items || (candidate.items.length === 1 && candidate.items[0].game_type === 'lms');

/** The round's fixtures, in kickoff order. */
async function fixturesFor(roundId) {
  const result = await query(`
    SELECT id, home_team, away_team, home_team_short, away_team_short, kickoff_time
    FROM fixture
    WHERE round_id = $1
    ORDER BY kickoff_time ASC
  `, [roundId]);
  return result.rows;
}

/* Derived from the player's own picks, never a stored list: docs/allowed-teams.md. */
async function teamsUsedFor(userId, competitionId, roundNumber) {
  const result = await query(`
    SELECT DISTINCT p.team
    FROM pick p
    INNER JOIN round prev_r ON prev_r.id = p.round_id
    WHERE p.user_id = $1
      AND prev_r.competition_id = $2
      AND prev_r.round_number < $3
    ORDER BY p.team
  `, [userId, competitionId, roundNumber]);
  return result.rows.map((row) => row.team);
}

/** One LMS competition's part of the email. */
async function lmsItemData(userId, item) {
  return {
    game_type: 'lms',
    competition_id: item.competition_id,
    competition_name: item.competition_name,
    organizer_name: item.organizer_name || 'Competition Organizer',
    round_id: item.round_id,
    round_number: item.round_number,
    lock_time: item.lock_time,
    fixtures: await fixturesFor(item.round_id),
    teams_used: await teamsUsedFor(userId, item.competition_id, item.round_number)
  };
}

/* One Matchday competition's part of the email. Position is null until a round has settled. */
async function matchdayItemData(userId, item) {
  const table = await getMatchdayTable(item.competition_id);
  const row = table ? table.rows.find((r) => r.user_id === userId) : null;
  const started = Boolean(table && table.rounds_settled > 0 && row);

  return {
    game_type: 'matchday',
    competition_id: item.competition_id,
    competition_name: item.competition_name,
    organizer_name: item.organizer_name || 'Competition Organizer',
    round_id: item.round_id,
    round_number: item.round_number,
    rounds_total: item.rounds_total,
    lock_time: item.lock_time,
    fixtures: await fixturesFor(item.round_id),
    position: started ? row.position : null,
    total: started ? row.total : null,
    player_count: table ? table.rows.length : null
  };
}

/**
 * Build the template data for one candidate. Without items, the template renders the single-LMS email.
 *
 * @param {object} candidate - a row from findCandidates (or findLmsCandidates)
 * @returns {Promise<object>} template data, stored on email_queue.template_data
 */
async function buildTemplateData(candidate) {
  const { user_id, user_email, user_display_name, competition_id, round_id } = candidate;

  /* Resolved at queue time, so a queued email still renders correctly later. */
  const token = await getOrCreateToken(user_id);
  const unsubscribe = token ? unsubscribeLinks(token, groupFor('pick_reminder')) : null;
  const email_tracking_id = `pick_reminder_${user_id}_${competition_id}_${round_id}_${Date.now()}`;

  if (isLegacyLms(candidate)) {
    const lms = await lmsItemData(user_id, candidate);
    return {
      email_tracking_id,
      unsubscribe,
      user_email,
      user_display_name,
      competition_name: lms.competition_name,
      organizer_name: lms.organizer_name,
      round_number: lms.round_number,
      lock_time: lms.lock_time,
      fixtures: lms.fixtures,
      teams_used: lms.teams_used,
      competition_id,
      round_id,
      user_id
    };
  }

  const items = [];
  for (const item of candidate.items) {
    items.push(item.game_type === 'matchday'
      ? await matchdayItemData(user_id, item)
      : await lmsItemData(user_id, item));
  }

  return {
    email_tracking_id,
    unsubscribe,
    user_email,
    user_display_name,
    competition_id,
    round_id,
    lock_time: items[0].lock_time,
    user_id,
    items
  };
}

/**
 * The subject for any reminder. More than one competition is game-neutral and leads with the earliest
 * deadline (docs/matchday.md §2).
 *
 * @param {object} templateData - as built by buildTemplateData
 * @returns {string}
 */
function subjectForData(templateData) {
  const { items } = templateData;
  if (!items) return subjectFor(templateData.competition_name, templateData.lock_time);
  if (items.length === 1) {
    const only = items[0];
    return only.game_type === 'matchday'
      ? matchdaySubjectFor(only.competition_name, only.lock_time)
      : subjectFor(only.competition_name, only.lock_time);
  }
  return `Before ${formatUkShort(items[0].lock_time)} — ${items.length} competitions need you`;
}

/**
 * The push that goes with this email. Title and body are the email's own words: change the wording in
 * services/emailService.js and change it here. With more than one competition it names none, so a tap
 * just opens the app.
 *
 * @param {object} templateData - as built by buildTemplateData
 * @returns {{type: string, title: string, body: string, data: object, record: object}}
 *          `record` is the competition and round the record row is filed under - the lead item,
 *          the earliest deadline, even when the tap itself names no competition.
 */
function pushFor(templateData) {
  const { items } = templateData;
  const title = subjectForData(templateData);

  // One LMS competition, the pre-Matchday shape: no `items`.
  if (!items) {
    const record = {
      competition_id: templateData.competition_id,
      round_id: templateData.round_id,
      round_number: templateData.round_number
    };
    return {
      type: 'pick_reminder',
      title,
      body: `Time to make your pick for Round ${templateData.round_number}.`,
      data: record,
      record
    };
  }

  const lead = items[0];
  const record = {
    competition_id: lead.competition_id,
    round_id: lead.round_id,
    round_number: lead.round_number
  };

  if (items.length === 1) {
    const body = lead.game_type === 'matchday'
      ? `Make your predictions for ${lead.rounds_total
          ? `Round ${lead.round_number} of ${lead.rounds_total}`
          : `Round ${lead.round_number}`}.`
      : `Time to make your pick for Round ${lead.round_number}.`;
    return { type: 'pick_reminder', title, body, data: record, record };
  }

  return {
    type: 'pick_reminder',
    title,
    body: `${items.length} of your competitions are waiting on you this round.`,
    data: {},
    record
  };
}

/**
 * Queue one reminder, and open its tracking row. One queue row per competition in the email - see
 * queueBundle in services/emailBundle.js.
 *
 * @param {object} candidate - a row from findCandidates
 * @returns {Promise<{success: boolean, queue_id?: number, queue_ids?: number[], template_data?: object, error?: string}>}
 */
async function queueCandidate(candidate) {
  try {
    const templateData = await buildTemplateData(candidate);
    const { queue_id, queue_ids } = await queueBundle({
      emailType: 'pick_reminder',
      candidate,
      templateData,
      subject: subjectForData(templateData)
    });
    return { success: true, queue_id, queue_ids, template_data: templateData };
  } catch (error) {
    console.error('pickReminder.queueCandidate failed:', { user_id: candidate.user_id, error: error.message });
    return { success: false, error: error.message };
  }
}

module.exports = {
  REMINDER_WINDOW_HOURS,
  subjectFor,
  matchdaySubjectFor,
  subjectForData,
  pushFor,
  findCandidates,
  findLmsCandidates,
  buildTemplateData,
  queueCandidate
};
