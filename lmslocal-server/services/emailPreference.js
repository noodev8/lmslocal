/*
=======================================================================================================================================
Email Preference Service
=======================================================================================================================================
Purpose: The one definition of what a person has opted out of.

Storage in email_preference:
  email_type      a group key below, or 'all' for the global switch
  competition_id  0 for a global preference; a real id mutes one competition
  enabled         false means opted out. A MISSING ROW MEANS SUBSCRIBED.

Transactional email (password reset, payment confirmation, contact form) never consults this.
=======================================================================================================================================
*/

const { query } = require('../database');

// The global kill switch. Kept as 'all' because it predates the group model and already works.
const ALL = 'all';

/* The values stored in email_preference.email_type. */
const GROUPS = {
  GAME: 'game',
  INFO: 'info'
};

/*
Two groups, Andreas's decision 2026-08-11. Accepted cost: an organiser who also plays has one
switch for both roles.
*/
const EMAIL_GROUPS = {
  // Section: Game
  results: GROUPS.GAME,
  pick_reminder: GROUPS.GAME,
  game_complete: GROUPS.GAME,
  game_start_reminder: GROUPS.GAME,
  share_reminder: GROUPS.GAME,
  result_reminder: GROUPS.GAME,
  fixture_reminder: GROUPS.GAME,
  /* Game: it is about one round and carries a deadline. */
  organiser_nudge: GROUPS.GAME,
  /* Game, as organiser_nudge. */
  organiser_round: GROUPS.GAME,

  // Section: Info - which now carries the welcome emails, the outline having dropped Welcome as
  // a section of its own.
  welcome: GROUPS.INFO,
  created_comp: GROUPS.INFO,
  join_lms: GROUPS.INFO,
  /* Info: nobody has joined, so there is no game in it to mute. */
  empty_comp: GROUPS.INFO,
  /* Info, not transactional: that it earns us money is no reason to overrule an opt-out. */
  join_blocked: GROUPS.INFO,
  promote_competition: GROUPS.INFO,
  update_scores_mid_round_tip: GROUPS.INFO,
  personal_names_tip: GROUPS.INFO,

  /*
  An email missing from this map is treated as transactional and never suppressed, so a broadcast
  must be listed.
  */
  broadcast_admin: GROUPS.INFO,

  /*
  Must stay mapped: unmapped, a platform-wide blast would reach people who unsubscribed. The unused
  entries below are kept for the same reason.
  */
  competition_announcement: GROUPS.INFO,
  official_game_invite: GROUPS.INFO,
  news: GROUPS.INFO
};

/*
How each group is described on the unsubscribe page. Switching Game off stops the pick reminder
too; the page says so and respects the choice.
*/
const GROUP_LABELS = {
  [GROUPS.GAME]: {
    section: 'Game',
    label: 'Game',
    blurb: 'Pick reminders, results, and reminders about running a competition you organise.'
  },
  [GROUPS.INFO]: {
    section: 'Info',
    label: 'Info',
    blurb: 'Welcome emails, new competitions to join, and occasional news.'
  }
};

/**
 * Which group an email belongs to.
 * @param {string} emailType - key from EMAIL_GROUPS, or a group key already
 * @returns {string|null} group key, or null if the email is unknown
 */
function groupFor(emailType) {
  if (!emailType) return null;
  if (Object.values(GROUPS).includes(emailType)) return emailType;
  return EMAIL_GROUPS[emailType] || null;
}

/**
 * SQL excluding anyone who has opted out: the global switch, the group, or one muted competition.
 * Every candidate query uses it, so a count and its send cannot disagree.
 *
 * @param {object} params
 * @param {string} params.userColumn - SQL expression for the user id, e.g. 'u.id'
 * @param {string} params.competitionColumn - SQL expression for the competition id, e.g. 'c.id'
 * @param {string} params.groupParam - the bind placeholder holding the group key, e.g. '$2'
 * @returns {string} a SQL condition, safe to AND into a WHERE clause
 */
function notOptedOutSql({ userColumn, competitionColumn, groupParam }) {
  return `
    NOT EXISTS (
      SELECT 1 FROM email_preference ep
      WHERE ep.user_id = ${userColumn}
        AND ep.competition_id = 0
        AND ep.email_type = '${ALL}'
        AND ep.enabled = false
    )
    AND NOT EXISTS (
      SELECT 1 FROM email_preference ep
      WHERE ep.user_id = ${userColumn}
        AND ep.competition_id = 0
        AND ep.email_type = ${groupParam}
        AND ep.enabled = false
    )
    AND NOT EXISTS (
      SELECT 1 FROM email_preference ep
      WHERE ep.user_id = ${userColumn}
        AND ep.competition_id = ${competitionColumn}
        AND ep.email_type IS NULL
        AND ep.enabled = false
    )
  `;
}

/**
 * Is this address opted out of this email, right now?
 *
 * The send-time twin of notOptedOutSql: somebody can unsubscribe after being queued. Keep the two in
 * step. An address with no account is never suppressed.
 *
 * @param {string} email - recipient address
 * @param {string} emailType - email_type or group key; unknown types are never suppressed
 * @param {number|null} [competitionId] - to honour a per-competition mute when known
 * @returns {Promise<boolean>} true if this email must not be sent
 */
async function isOptedOut(email, emailType, competitionId = null) {
  const group = groupFor(emailType);

  /* No group means transactional mail, which always goes. */
  if (!email || !group) return false;

  const result = await query(
    `SELECT ep.email_type, ep.competition_id, ep.enabled
     FROM app_user u
     INNER JOIN email_preference ep ON ep.user_id = u.id
     WHERE LOWER(u.email) = LOWER($1)
       AND ep.enabled = false
       AND (
         (ep.competition_id = 0 AND ep.email_type IN ($2, $3))
         OR ($4::int IS NOT NULL AND ep.competition_id = $4 AND ep.email_type IS NULL)
       )
     LIMIT 1`,
    [email, ALL, group, competitionId]
  );

  return result.rows.length > 0;
}

/**
 * Read every preference for one user, filled in with the defaults.
 *
 * Absent rows come back as enabled, so a caller never has to know the missing-row rule.
 *
 * @param {number} userId
 * @returns {Promise<{all: boolean, groups: Object<string, boolean>}>}
 */
async function getPreferences(userId) {
  const result = await query(
    `SELECT email_type, enabled FROM email_preference WHERE user_id = $1 AND competition_id = 0`,
    [userId]
  );

  const stored = new Map(result.rows.map((r) => [r.email_type, r.enabled]));

  const groups = {};
  for (const key of Object.values(GROUPS)) {
    groups[key] = stored.has(key) ? stored.get(key) : true;
  }

  return {
    all: stored.has(ALL) ? stored.get(ALL) : true,
    groups
  };
}

/**
 * Turn one group (or 'all') on or off for a user.
 *
 * Not ON CONFLICT: the table has no unique constraint to target.
 *
 * @param {number} userId
 * @param {string} key - a group key, or 'all'
 * @param {boolean} enabled
 */
async function setPreference(userId, key, enabled) {
  const existing = await query(
    `SELECT id FROM email_preference WHERE user_id = $1 AND competition_id = 0 AND email_type = $2`,
    [userId, key]
  );

  if (existing.rows.length > 0) {
    await query(
      `UPDATE email_preference SET enabled = $1, updated_at = NOW() WHERE id = $2`,
      [enabled, existing.rows[0].id]
    );
  } else {
    await query(
      `INSERT INTO email_preference (user_id, competition_id, email_type, enabled, updated_at)
       VALUES ($1, 0, $2, $3, NOW())`,
      [userId, key, enabled]
    );
  }
}

/**
 * Find a user from an unsubscribe token.
 *
 * A stored token rather than a JWT: the link must work forever and be revocable on its own.
 *
 * @param {string} token
 * @returns {Promise<{id: number, email: string, display_name: string}|null>}
 */
async function findUserByToken(token) {
  if (!token || typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token)) return null;

  const result = await query(
    `SELECT id, email, display_name FROM app_user WHERE unsubscribe_token = $1`,
    [token]
  );

  return result.rows[0] || null;
}

/**
 * The unsubscribe token for a user, generating one if the account predates the column.
 * @param {number} userId
 * @returns {Promise<string|null>}
 */
async function getOrCreateToken(userId) {
  const existing = await query(`SELECT unsubscribe_token FROM app_user WHERE id = $1`, [userId]);
  if (existing.rows.length === 0) return null;
  if (existing.rows[0].unsubscribe_token) return existing.rows[0].unsubscribe_token;

  const generated = await query(
    `UPDATE app_user
     SET unsubscribe_token = replace(gen_random_uuid()::text, '-', '')
     WHERE id = $1
     RETURNING unsubscribe_token`,
    [userId]
  );

  return generated.rows[0]?.unsubscribe_token || null;
}

/**
 * The links an email footer and its List-Unsubscribe headers need.
 *
 * The group is in the URL because one-click unsubscribe (RFC 8058), which Gmail and Yahoo require,
 * must act without a form.
 *
 * @param {string} token
 * @param {string} group
 * @returns {{url: string, headers: object}}
 */
function unsubscribeLinks(token, group) {
  const base = process.env.EMAIL_VERIFICATION_URL || '';
  const url = `${base}/unsubscribe?token=${token}&group=${encodeURIComponent(group)}`;

  return {
    url,
    headers: {
      'List-Unsubscribe': `<${url}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
    }
  };
}

module.exports = {
  ALL,
  GROUPS,
  GROUP_LABELS,
  EMAIL_GROUPS,
  groupFor,
  notOptedOutSql,
  isOptedOut,
  getPreferences,
  setPreference,
  findUserByToken,
  getOrCreateToken,
  unsubscribeLinks
};
