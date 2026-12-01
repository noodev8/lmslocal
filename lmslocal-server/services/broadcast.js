/*
=======================================================================================================================================
Broadcast Service
=======================================================================================================================================
Purpose: The one definition of who receives an admin broadcast, and the guards around sending one.
         Outline row: All | Info | Broadcast from Admin.

UNLIKE EVERY OTHER EMAIL HERE, THE CONTENT IS TYPED BY A PERSON. The other eleven derive both
recipients and words from the data, which is what makes them safe to fire from a button. This one
takes a subject and a message and sends them to as many as 200-odd people, so it is deliberately
NOT in services/emailCatalog.js: the catalog's shape is findCandidates() with no arguments, and
bending it to carry operator text would have put a free-text blast behind the same one-click
button as a pick reminder.

Three audiences:
  ACTIVE       - every account with a real email that has been involved lately, minus opt-outs
  ALL          - every account with a real email, minus opt-outs
  COMPETITION  - the members of one competition, minus opt-outs

USERS (2026-12-01) is a hand-picked list of user ids, for a message meant for particular people -
first, the Matchday beta announcement to twenty chosen organisers. No activity filter: the operator
has already decided who it is for. Opt-outs still apply, as everywhere, with competition 0 as for
the platform-wide audiences.

ACTIVE was added 2026-11-28 and is the screen's default. Every other email already reaches only
people in a live competition, so a broadcast to ALL was the one thing still mailing accounts last
seen a season ago - about 180 of ~590 at the time. Old addresses are where bounces and spam
complaints come from, and a newsletter from a site you have forgotten is how a complaint starts.
ALL stays for the message that is FOR lapsed players (the new season is starting); it is a choice
the operator makes, not the default.

The answer was a narrower audience, not opting those accounts out: an opt-out row records the
person's own decision (services/emailPreference.js), and writing it for them would also silence
their welcome emails when they come back next season.

Opt-outs are applied HERE and again at deliver(). Belt and braces on purpose: this is the email
where ignoring an unsubscribe would be least forgivable, since nothing about it is transactional
and nobody asked for it.

THE DAILY LIMIT IS PART OF THE DESIGN, not an operational detail. Resend allows 100 sends a day on
the current plan and the platform has well over 200 accounts, so a single "send to all" cannot
physically complete. Rather than firing 100 and failing 116 - leaving no record of who missed out -
every recipient is QUEUED first, the first SEND_CAP are sent now, and the rest stay pending for
/send-email to drain on a later day. Queue rows are the record of who is still owed it.
=======================================================================================================================================
*/

const { query } = require('../database');
const { notOptedOutSql, groupFor, getOrCreateToken, unsubscribeLinks } = require('./emailPreference');

const EMAIL_TYPE = 'broadcast_admin';

/*
How many go out in one press. Below Resend's 100/day so a broadcast cannot consume the entire
allowance and starve the reminders that actually matter that day.
*/
const SEND_CAP = Number(process.env.BROADCAST_SEND_CAP || 80);

const AUDIENCES = { ACTIVE: 'active', ALL: 'all', COMPETITION: 'competition', USERS: 'users' };

const isAudience = (value) => Object.values(AUDIENCES).includes(value);

/*
The most ids a USERS broadcast takes. A chosen list is a handful of people; anything near the size
of the platform is the ACTIVE or ALL audience typed out by hand, and should be sent as that.
*/
const MAX_CHOSEN_USERS = 200;

/**
 * The user_ids of a USERS broadcast, cleaned: whole positive numbers, each once, in the order given.
 *
 * @param {unknown} value - the request's user_ids
 * @returns {number[]|null} the ids, or null if the value is not a usable list
 */
function parseUserIds(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_CHOSEN_USERS) return null;
  if (!value.every((id) => Number.isInteger(id) && id > 0)) return null;
  return [...new Set(value)];
}

/*
How recent "involved lately" has to be for ACTIVE. Three months spans an international break and
the summer gap between a competition ending and the next one being set up, without reaching back
into last season.
*/
const ACTIVE_MONTHS = 3;

/*
Involved lately: signed up, used the site or app, or joined a competition within ACTIVE_MONTHS -
or is in, or organises, a competition that is still running however quiet they have been.
last_active_at is touched by every authenticated request (middleware/auth.js), so it already
covers making a pick or a prediction. A running competition is not archived and not COMPLETE, the
same test every competition email uses for "this game is still going".
*/
function activeSql(userAlias) {
  const since = `NOW() - INTERVAL '${ACTIVE_MONTHS} months'`;
  return `(
    GREATEST(${userAlias}.created_at, ${userAlias}.last_active_at) > ${since}
    OR EXISTS (
      SELECT 1 FROM competition_user acu
      WHERE acu.user_id = ${userAlias}.id AND acu.joined_at > ${since}
    )
    OR EXISTS (
      SELECT 1 FROM competition_user acu
      INNER JOIN competition ac ON ac.id = acu.competition_id
      WHERE acu.user_id = ${userAlias}.id
        AND ac.archived_at IS NULL AND ac.status <> 'COMPLETE'
    )
    OR EXISTS (
      SELECT 1 FROM competition ac
      WHERE ac.organiser_id = ${userAlias}.id
        AND ac.archived_at IS NULL AND ac.status <> 'COMPLETE'
    )
  )`;
}

/**
 * Who would receive this broadcast.
 *
 * @param {object} params
 * @param {string} params.audience - 'active', 'all', 'competition' or 'users'
 * @param {number|null} [params.competition_id] - required for the competition audience
 * @param {number[]|null} [params.user_ids] - required for the users audience, from parseUserIds
 * @returns {Promise<Array>} recipient rows
 */
async function findRecipients({ audience, competition_id = null, user_ids = null }) {
  const group = groupFor(EMAIL_TYPE);

  if (audience === AUDIENCES.USERS) {
    const result = await query(`
      SELECT
        u.id           AS user_id,
        u.email        AS user_email,
        u.display_name AS user_display_name
      FROM app_user u
      WHERE u.id = ANY($2::int[])
        AND u.email IS NOT NULL
        AND u.email != ''
        AND u.email NOT LIKE '%@lms-guest.com'
        AND ${notOptedOutSql({ userColumn: 'u.id', competitionColumn: '0', groupParam: '$1' })}
      ORDER BY u.id
    `, [group, user_ids]);

    return result.rows;
  }

  if (audience === AUDIENCES.COMPETITION) {
    const result = await query(`
      SELECT DISTINCT
        u.id           AS user_id,
        u.email        AS user_email,
        u.display_name AS user_display_name
      FROM competition_user cu
      INNER JOIN app_user u
        ON u.id = cu.user_id
        AND u.email IS NOT NULL
        AND u.email != ''
        AND u.email NOT LIKE '%@lms-guest.com'
      INNER JOIN competition c ON c.id = cu.competition_id
      WHERE cu.competition_id = $1
        AND ${notOptedOutSql({ userColumn: 'u.id', competitionColumn: 'c.id', groupParam: '$2' })}
      ORDER BY u.id
    `, [competition_id, group]);

    return result.rows;
  }

  /*
  Everyone, or everyone involved lately. competition_id is passed as 0 to the per-competition mute clause, which no real
  competition has - a platform-wide broadcast is not about any one of them, so muting a single
  competition should not silence it.
  */
  const result = await query(`
    SELECT
      u.id           AS user_id,
      u.email        AS user_email,
      u.display_name AS user_display_name
    FROM app_user u
    WHERE u.email IS NOT NULL
      AND u.email != ''
      AND u.email NOT LIKE '%@lms-guest.com'
      AND ${notOptedOutSql({ userColumn: 'u.id', competitionColumn: '0', groupParam: '$1' })}
      ${audience === AUDIENCES.ACTIVE ? `AND ${activeSql('u')}` : ''}
    ORDER BY u.id
  `, [group]);

  return result.rows;
}

/**
 * Build the template data for one recipient of a broadcast.
 *
 * @param {object} recipient - a row from findRecipients
 * @param {object} content - { subject, message }
 * @param {number|null} [competitionId] - named on the queue row when the audience is one competition
 * @returns {Promise<object>}
 */
async function buildTemplateData(recipient, content, competitionId = null) {
  const { user_id, user_email, user_display_name } = recipient;

  const token = await getOrCreateToken(user_id);
  const unsubscribe = token ? unsubscribeLinks(token, groupFor(EMAIL_TYPE)) : null;

  return {
    email_tracking_id: `${EMAIL_TYPE}_${user_id}_${Date.now()}`,
    unsubscribe,
    user_email,
    user_display_name,
    competition_id: competitionId,
    subject: content.subject,
    message: content.message,
    user_id
  };
}

/**
 * Queue one broadcast email, and open its tracking row.
 *
 * Everyone is queued whether or not they are sent in this press - see the note on SEND_CAP. A
 * pending row is the only record that somebody is still owed the message.
 *
 * @param {object} recipient
 * @param {object} content - { subject, message }
 * @param {number|null} [competitionId]
 * @returns {Promise<{success: boolean, queue_id?: number, template_data?: object, error?: string}>}
 */
async function queueRecipient(recipient, content, competitionId = null) {
  try {
    const templateData = await buildTemplateData(recipient, content, competitionId);

    const queueResult = await query(`
      INSERT INTO email_queue (
        user_id, competition_id, round_id, email_type,
        scheduled_send_at, template_data, status, attempts
      ) VALUES ($1, $2, NULL, '${EMAIL_TYPE}', NOW(), $3, 'pending', 0)
      RETURNING id
    `, [recipient.user_id, competitionId, JSON.stringify(templateData)]);

    await query(`
      INSERT INTO email_tracking (email_id, user_id, competition_id, email_type, subject)
      VALUES ($1, $2, $3, '${EMAIL_TYPE}', $4)
    `, [templateData.email_tracking_id, recipient.user_id, competitionId, content.subject]);

    return { success: true, queue_id: queueResult.rows[0].id, template_data: templateData };
  } catch (error) {
    console.error('broadcast.queueRecipient failed:', { user_id: recipient.user_id, error: error.message });
    return { success: false, error: error.message };
  }
}

module.exports = {
  EMAIL_TYPE,
  SEND_CAP,
  AUDIENCES,
  ACTIVE_MONTHS,
  MAX_CHOSEN_USERS,
  isAudience,
  parseUserIds,
  activeSql,
  findRecipients,
  buildTemplateData,
  queueRecipient
};
