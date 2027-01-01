/*
=======================================================================================================================================
Hints Service
=======================================================================================================================================
Purpose: Occasional tips for organisers: one feature, one email. A hint is an entry in HINTS; the
         query, template and queueing are shared.

- Once per organiser per hint, ever, not per competition: a hint teaches the person.
- One hint per organiser per week, so several never land together.
- Each hint has an applicability rule, since some advice is impossible for some competitions.
=======================================================================================================================================
*/

const { query } = require('../database');
const { ONE_OFF_WINDOW_DAYS } = require('./emailExpiry');
const { notOptedOutSql, groupFor, getOrCreateToken, unsubscribeLinks } = require('./emailPreference');
const { notArchivedSql } = require('./competitionEngagement');
const { isLmsSql, isMatchdaySql } = require('./gameType');

// No organiser gets two hints closer together than this, whatever their offsets say.
const HINT_SPACING_DAYS = 7;

/*
matchday: true lets Matchday competitions qualify. Off until the copy and the page it links to have
been checked against Matchday.

extraSql may only reference c (competition), and should decide whether the advice is POSSIBLE, not
whether it is useful.
*/
const HINTS = {
  promote_competition: {
    afterDays: 3,
    // Both games link to /game/[id]/promote, which branches to each game's own page.
    matchday: true,
    extraSql: null,
    subject: 'Getting players into your competition',
    heading: 'There is a page that writes your invites for you',
    /* Name only what exists on /game/[id]/promote. Broadcasting to members was dropped, so leave it out. */
    body: [
      'Getting people to join is the hardest part of running a competition, and it is the part we can actually help with.',
      'Your competition has a Promote page with ready-made WhatsApp messages you can edit and copy, an image for Facebook or Instagram, a QR code for a poster behind the bar, and your join link ready to paste anywhere.',
      'Most organisers find one good WhatsApp message to the right group does more than anything else.'
    ],
    ctaLabel: 'Open your Promote page',
    ctaPath: (competitionId) => `/game/${competitionId}/promote`
  },

  update_scores_mid_round_tip: {
    afterDays: 7,
    /* Only organisers who enter their own results, and only once there are fixtures to enter them against. */
    extraSql: `
      c.fixture_service = false
      AND EXISTS (
        SELECT 1 FROM round r
        INNER JOIN fixture f ON f.round_id = r.id
        WHERE r.competition_id = c.id
      )
    `,
    subject: 'You do not have to wait for the whole round',
    heading: 'Enter results as the matches finish',
    body: [
      'You can put results in as they come in, rather than waiting for the last match of the round to kick off.',
      'Enter a result and process it, and anyone whose team has lost is out there and then - they find out on Saturday evening instead of Sunday night, and the players still in can see where they stand.',
      'The rest of the round carries on as normal. You can keep adding results as the matches finish.'
    ],
    ctaLabel: 'Open your current round',
    ctaPath: (competitionId) => `/game/${competitionId}/round`
  },

  personal_names_tip: {
    afterDays: 14,
    // True of every competition in either game, and it links to the dashboard.
    matchday: true,
    /* True of every competition, so no extraSql. */
    extraSql: null,
    subject: 'You can change your name, and what you call each competition',
    heading: 'Two names you can set for yourself',
    /*
    Written to the organiser as a player. The second tip is easily confused with really renaming the
    competition, so the copy says nobody else sees it.
    */
    body: [
      'The name you play under does not have to be the same everywhere. You can set a different one for each competition you are in - the name the pub knows you by is not always the one the office does.',
      'Change it in Settings on the web, under Profile, or on the Profile tab in the app: your name is there, and under it a name for each competition.',
      'You can also give a competition a name of your own. Tap the pencil beside its name on your dashboard, on the web or in the app, and call it whatever tells you which one it is. Only you see that name - everyone else still sees the one the organiser chose, and the competition itself is not renamed.'
    ],
    ctaLabel: 'Open your dashboard',
    ctaPath: () => '/dashboard'
  }
};

/** Every hint key. Used for the shared weekly-spacing guard. */
const HINT_TYPES = Object.keys(HINTS);

/**
 * The subject line for a hint.
 * @param {string} hintKey
 * @returns {string}
 */
const subjectFor = (hintKey) => HINTS[hintKey]?.subject || 'A tip for your competition';

/**
 * Find every organiser due one particular hint. DISTINCT ON because the guard is once per person.
 *
 * @param {string} hintKey
 * @returns {Promise<Array>} candidate rows
 */
async function findCandidatesFor(hintKey) {
  const hint = HINTS[hintKey];
  if (!hint) return [];

  const result = await query(`
    SELECT DISTINCT ON (c.organiser_id)
      c.organiser_id   AS user_id,
      u.email          AS user_email,
      u.display_name   AS user_display_name,
      c.id             AS competition_id,
      c.name           AS competition_name,
      c.created_at

    FROM competition c

    INNER JOIN app_user u
      ON u.id = c.organiser_id
      AND u.email IS NOT NULL
      AND u.email != ''
      AND u.email NOT LIKE '%@lms-guest.com'

    WHERE UPPER(c.status) != 'COMPLETE'
      -- Archived competitions get no email at all. See notArchivedSql.
      AND ${notArchivedSql('c')}
      -- Which games' competitions can carry this hint - see matchday on the HINTS entries.
      AND ${hint.matchday ? `(${isLmsSql('c')} OR ${isMatchdaySql('c')})` : isLmsSql('c')}
      AND c.created_at <= NOW() - ($1 || ' days')::interval
      -- ...and not long after. See ONE_OFF_WINDOW_DAYS.
      AND c.created_at > NOW() - ($1 || ' days')::interval - ($5 || ' days')::interval
      ${hint.extraSql ? `AND (${hint.extraSql})` : ''}

      -- Once per organiser per hint, ever. Not scoped to the competition: the same person does
      -- not need the same lesson again because they made another competition.
      AND NOT EXISTS (
        SELECT 1 FROM email_queue eq
        WHERE eq.user_id = c.organiser_id
          AND eq.email_type = '${hintKey}'
      )

      -- And not within a week of any other hint.
      AND NOT EXISTS (
        SELECT 1 FROM email_queue eq
        WHERE eq.user_id = c.organiser_id
          AND eq.email_type = ANY($2::text[])
          AND eq.created_at > NOW() - ($3 || ' days')::interval
      )

      -- Opt-outs, defined once in services/emailPreference.js
      AND ${notOptedOutSql({ userColumn: 'u.id', competitionColumn: 'c.id', groupParam: '$4' })}

    -- Oldest competition per organiser: the one they are most likely to think of as theirs.
    ORDER BY c.organiser_id, c.created_at, c.id
  `, [String(hint.afterDays), HINT_TYPES, String(HINT_SPACING_DAYS), groupFor(hintKey), String(ONE_OFF_WINDOW_DAYS)]);

  return result.rows.map((row) => ({ ...row, hint_key: hintKey }));
}

/**
 * Build the template data one hint email needs.
 *
 * @param {object} candidate - a row from findCandidatesFor, carrying hint_key
 * @returns {Promise<object>} template data, stored on email_queue.template_data
 */
async function buildTemplateData(candidate) {
  const { user_id, user_email, user_display_name, competition_id, competition_name, hint_key } = candidate;

  const hint = HINTS[hint_key];
  const token = await getOrCreateToken(user_id);
  const unsubscribe = token ? unsubscribeLinks(token, groupFor(hint_key)) : null;

  return {
    email_tracking_id: `${hint_key}_${competition_id}_${Date.now()}`,
    unsubscribe,
    user_email,
    user_display_name,
    competition_id,
    competition_name,
    /* Stored at queue time, so editing the list does not change an email already queued. */
    hint_key,
    heading: hint.heading,
    body: hint.body,
    cta_label: hint.ctaLabel,
    cta_path: hint.ctaPath(competition_id),
    user_id
  };
}

/**
 * Queue one hint, and open its tracking row.
 *
 * @param {object} candidate - a row from findCandidatesFor
 * @returns {Promise<{success: boolean, queue_id?: number, template_data?: object, error?: string}>}
 */
async function queueCandidate(candidate) {
  try {
    const templateData = await buildTemplateData(candidate);

    const queueResult = await query(`
      INSERT INTO email_queue (
        user_id, competition_id, round_id, email_type,
        scheduled_send_at, template_data, status, attempts
      ) VALUES ($1, $2, NULL, $3, NOW(), $4, 'pending', 0)
      RETURNING id
    `, [candidate.user_id, candidate.competition_id, candidate.hint_key, JSON.stringify(templateData)]);

    await query(`
      INSERT INTO email_tracking (email_id, user_id, competition_id, email_type, subject)
      VALUES ($1, $2, $3, $4, $5)
    `, [
      templateData.email_tracking_id,
      candidate.user_id,
      candidate.competition_id,
      candidate.hint_key,
      subjectFor(candidate.hint_key)
    ]);

    return { success: true, queue_id: queueResult.rows[0].id, template_data: templateData };
  } catch (error) {
    console.error('hints.queueCandidate failed:', { hint: candidate.hint_key, competition_id: candidate.competition_id, error: error.message });
    return { success: false, error: error.message };
  }
}

/**
 * The catalog-shaped service for one hint.
 *
 * @param {string} hintKey
 * @returns {{findCandidates: Function, buildTemplateData: Function, queueCandidate: Function, EMAIL_TYPE: string}}
 */
function serviceFor(hintKey) {
  return {
    EMAIL_TYPE: hintKey,
    findCandidates: () => findCandidatesFor(hintKey),
    buildTemplateData,
    queueCandidate
  };
}

module.exports = {
  HINTS,
  HINT_TYPES,
  HINT_SPACING_DAYS,
  subjectFor,
  findCandidatesFor,
  buildTemplateData,
  queueCandidate,
  serviceFor
};
