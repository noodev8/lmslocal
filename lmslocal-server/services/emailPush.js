/*
=======================================================================================================================================
Email Push Service
=======================================================================================================================================
Purpose: Sends a push WITH an email, to people who have the app. See docs/mobile-notifications.md §1.

The email decides everything (Andreas, 2026-11-27): a push goes only to someone whose email was
sent in this run, so it needs no rules, guards or opt-out of its own. Player emails only, because
the app is player-only. mobile_notification_queue is now just the record of pushes sent.
=======================================================================================================================================
*/

const { query } = require('../database');
const { sendPushes } = require('./fcmService');
const { typeFor } = require('./emailCatalog');

/**
 * Each person's devices, as a Map of user_id -> [token].
 *
 * A token belongs to whoever registered it LAST: signing out does not remove it, so a shared phone
 * would otherwise get another player's push.
 *
 * @param {number[]} userIds
 * @returns {Promise<Map<number, string[]>>}
 */
async function tokensFor(userIds) {
  const byUser = new Map();
  if (userIds.length === 0) return byUser;

  const result = await query(`
    SELECT latest.user_id, latest.fcm_token
    FROM (
      SELECT DISTINCT ON (dt.fcm_token) dt.user_id, dt.fcm_token
      FROM device_tokens dt
      WHERE dt.fcm_token IN (SELECT fcm_token FROM device_tokens WHERE user_id = ANY($1::int[]))
      ORDER BY dt.fcm_token, dt.updated_at DESC NULLS LAST, dt.id DESC
    ) latest
    WHERE latest.user_id = ANY($1::int[])
  `, [userIds]);

  for (const row of result.rows) {
    if (!byUser.has(row.user_id)) byUser.set(row.user_id, []);
    byUser.get(row.user_id).push(row.fcm_token);
  }
  return byUser;
}

/**
 * Which of these people have the app - for the admin screen's counts. Same ownership rule as the
 * send, so "has the app" here means "would get a push".
 *
 * @param {number[]} userIds
 * @returns {Promise<Set<number>>}
 */
async function usersWithApp(userIds) {
  const unique = [...new Set(userIds)];
  return new Set((await tokensFor(unique)).keys());
}

/**
 * Push to everyone whose email was just sent.
 *
 * Never throws: a push failure must not turn a successful send into an error.
 *
 * @param {object} entry - the catalog entry, carrying `push(templateData)`
 * @param {Array<{candidate: object, templateData: object}>} emailed - sent in this run
 * @returns {Promise<{pushed: number, failed: number, error?: string}>} counted in people, not devices
 */
async function pushWithEmails(entry, emailed) {
  if (!entry.push || emailed.length === 0) return { pushed: 0, failed: 0 };

  try {
    const tokens = await tokensFor(emailed.map((e) => e.candidate.user_id));

    const people = [];
    const messages = [];

    for (const { candidate, templateData } of emailed) {
      const userTokens = tokens.get(candidate.user_id);
      if (!userTokens) continue;

      const push = entry.push(templateData);
      const person = { user_id: candidate.user_id, push, from: messages.length, count: userTokens.length };
      people.push(person);

      for (const token of userTokens) {
        messages.push({ token, type: push.type, title: push.title, body: push.body, data: push.data });
      }
    }

    if (people.length === 0) return { pushed: 0, failed: 0 };

    const { results } = await sendPushes(messages);

    // Delivered to a person if ANY of their devices took it.
    const sentFlags = people.map((p) =>
      results.slice(p.from, p.from + p.count).some((r) => r.success)
    );

    const deadTokens = messages.filter((m, i) => results[i]?.dead).map((m) => m.token);

    /* One row per person, not per device: the record answers "did this player get the push". */
    await query(`
      INSERT INTO mobile_notification_queue
        (user_id, type, competition_id, round_id, round_number, status, created_at, sent_at)
      SELECT u, t, c, r, n, s, NOW(), NOW()
      FROM unnest($1::int[], $2::text[], $3::int[], $4::int[], $5::int[], $6::text[]) AS x(u, t, c, r, n, s)
    `, [
      people.map((p) => p.user_id),
      people.map(() => typeFor(entry)),
      people.map((p) => p.push.record.competition_id),
      people.map((p) => p.push.record.round_id),
      people.map((p) => p.push.record.round_number),
      sentFlags.map((ok) => (ok ? 'sent' : 'failed'))
    ]);

    /* Firebase says these are dead. Left in place they would count as "has the app" forever. */
    if (deadTokens.length > 0) {
      await query(`DELETE FROM device_tokens WHERE fcm_token = ANY($1::text[])`, [deadTokens]);
    }

    const pushed = sentFlags.filter(Boolean).length;
    return { pushed, failed: people.length - pushed };
  } catch (error) {
    console.error('emailPush.pushWithEmails failed:', error.message);
    return { pushed: 0, failed: emailed.length, error: error.message };
  }
}

/**
 * The push the first candidate would get, sent to the operator's own phone. Writes nothing.
 *
 * @param {object} entry - the catalog entry
 * @param {object} templateData - built for the sample candidate
 * @param {number} userId - the operator's own app_user id
 * @returns {Promise<{devices: number, sent: number, reasons?: string[], error?: string}>}
 */
async function sendTestPush(entry, templateData, userId) {
  if (!entry.push) return { devices: 0, sent: 0 };

  try {
    const userTokens = (await tokensFor([userId])).get(userId) || [];
    if (userTokens.length === 0) return { devices: 0, sent: 0 };

    const push = entry.push(templateData);
    const { results } = await sendPushes(userTokens.map((token) => ({
      token, type: push.type, title: push.title, body: push.body, data: push.data
    })));

    /* Say why a device failed: a missing Firebase key otherwise looks like dead phones. */
    const sent = results.filter((r) => r.success).length;
    const reasons = [...new Set(results.filter((r) => !r.success).map((r) => (r.dead ? 'no longer registered' : r.error)))];
    return { devices: userTokens.length, sent, ...(reasons.length ? { reasons } : {}) };
  } catch (error) {
    console.error('emailPush.sendTestPush failed:', error.message);
    return { devices: 0, sent: 0, error: error.message };
  }
}

module.exports = { tokensFor, usersWithApp, pushWithEmails, sendTestPush };
