/*
=======================================================================================================================================
Email Expiry Service
=======================================================================================================================================
Purpose: Decides whether a queued email has become FALSE since it was queued, so the two-press
         queue-then-drain path refuses it. Also holds the send windows for each email.

Status 'expired' is separate from skipped, suppressed and failed so "why did this not go?" stays
answerable. Only add an email here if it becomes wrong once its moment passes, not merely late.
=======================================================================================================================================
*/

/**
 * When each email stops being true. Null or absent means it never expires.
 */
const EXPIRES_AT = {
  /* A missing lock_time is left alone: with no known deadline it cannot be proven stale. */
  pick_reminder: (templateData) => templateData?.lock_time || null
};

/**
 * Has this queued email gone off?
 *
 * @param {string} emailType - the catalog key on the queue row
 * @param {object} templateData - the row's template_data
 * @param {Date} [now] - injectable for testing
 * @returns {{expired: boolean, deadline: Date|null}}
 */
function checkExpiry(emailType, templateData, now = new Date()) {
  const read = EXPIRES_AT[emailType];
  if (!read) return { expired: false, deadline: null };

  const raw = read(templateData);
  if (!raw) return { expired: false, deadline: null };

  const deadline = new Date(raw);
  // An unparseable timestamp is not evidence of staleness - treat it the way a missing one is
  // treated, and let the send proceed rather than silently binning somebody's reminder.
  if (Number.isNaN(deadline.getTime())) return { expired: false, deadline: null };

  return { expired: deadline <= now, deadline };
}

/*
Maximum age of the join, signup or creation behind a welcome (2026-10-23). A backstop: without it,
clearing email_queue would make every existing member a candidate again.
*/
const WELCOME_MAX_AGE_DAYS = 4;

/*
The same backstop for hints and Empty Competition, measured from when each becomes due. A missed
window means it never goes: too few beats too many. Keep email_queue rows longer than any window.
*/
const ONE_OFF_WINDOW_DAYS = 7;

/* A result announced more than four days late is old news. */
const GAME_COMPLETE_WINDOW_DAYS = 4;

/*
Counted from when Round Over became READY (the later of the settle and the next round's creation),
since fixtures can land days after the settle. Two days, not four (2026-12-17): later in the week
it crowds out more timely email.
*/
const ROUND_OVER_WINDOW_DAYS = 2;

module.exports = {
  checkExpiry,
  EXPIRES_AT,
  WELCOME_MAX_AGE_DAYS,
  ONE_OFF_WINDOW_DAYS,
  GAME_COMPLETE_WINDOW_DAYS,
  ROUND_OVER_WINDOW_DAYS
};
