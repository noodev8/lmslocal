/*
=======================================================================================================================================
Email Bundle Service - one email per person, covering several competitions
=======================================================================================================================================
Purpose: Groups a player's items into one email per PERSON, queued as one email_queue row per
         competition it covers. Why per person: docs/matchday.md §9.1.

A candidate is the lead item's fields plus items, every item for that person.
=======================================================================================================================================
*/

const { query } = require('../database');

/**
 * Group items into one candidate per person.
 *
 * The scope picks WHO, not what: each person keeps all their items, or the quiet period would kill
 * the email about their other competition.
 *
 * @param {Array<object>} items - every game's items, each carrying user_id and competition_id
 * @param {object} opts
 * @param {number|null} [opts.competitionId] - only people with an item in this competition
 * @param {function} opts.order - comparator for one person's items; the first is the lead
 * @returns {Array<object>} candidates, ordered by lead competition then user
 */
function groupByPerson(items, { competitionId = null, order }) {
  const scope = competitionId ? parseInt(competitionId) : null;

  const byUser = new Map();
  for (const item of items) {
    if (!byUser.has(item.user_id)) byUser.set(item.user_id, []);
    byUser.get(item.user_id).push(item);
  }

  const candidates = [];
  for (const own of byUser.values()) {
    if (scope !== null && !own.some((i) => i.competition_id === scope)) continue;
    own.sort(order);
    candidates.push({ ...own[0], items: own });
  }

  candidates.sort((a, b) => a.competition_id - b.competition_id || a.user_id - b.user_id);
  return candidates;
}

/**
 * Queue one bundled email and open its tracking row.
 *
 * The lead row is the one sent. The others are 'bundled', never 'pending', or they would be drained
 * as emails of their own.
 *
 * @param {object} args
 * @param {string} args.emailType - email_queue.email_type
 * @param {object} args.candidate - from groupByPerson (or a plain single-competition row)
 * @param {object} args.templateData - carries email_tracking_id
 * @param {string} args.subject - for the tracking row
 * @returns {Promise<{queue_id: number, queue_ids: number[]}>}
 */
async function queueBundle({ emailType, candidate, templateData, subject }) {
  const lead = await query(`
    INSERT INTO email_queue (
      user_id, competition_id, round_id, email_type,
      scheduled_send_at, template_data, status, attempts
    ) VALUES ($1, $2, $3, $4, NOW(), $5, 'pending', 0)
    RETURNING id
  `, [candidate.user_id, candidate.competition_id, candidate.round_id, emailType, JSON.stringify(templateData)]);

  const leadId = lead.rows[0].id;
  const queueIds = [leadId];

  const others = (candidate.items || []).slice(1);
  if (others.length > 0) {
    const bundled = await query(`
      INSERT INTO email_queue (
        user_id, competition_id, round_id, email_type,
        scheduled_send_at, template_data, status, attempts
      )
      SELECT $1, o.competition_id, o.round_id, $2, NOW(),
             jsonb_build_object('bundled_into', $3::int), 'bundled', 0
      FROM UNNEST($4::int[], $5::int[]) AS o(competition_id, round_id)
      RETURNING id
    `, [
      candidate.user_id,
      emailType,
      leadId,
      others.map((o) => o.competition_id),
      others.map((o) => o.round_id)
    ]);
    queueIds.push(...bundled.rows.map((row) => row.id));
  }

  await query(`
    INSERT INTO email_tracking (email_id, user_id, competition_id, email_type, subject)
    VALUES ($1, $2, $3, $4, $5)
  `, [templateData.email_tracking_id, candidate.user_id, candidate.competition_id, emailType, subject]);

  return { queue_id: leadId, queue_ids: queueIds };
}

/*
LMS before any other game when two items tie, since a missed LMS pick costs a life. Shared so both
emails break ties the same way.
*/
const lmsFirst = (item) => (item.game_type === 'lms' ? 0 : 1);

module.exports = { groupByPerson, queueBundle, lmsFirst };
