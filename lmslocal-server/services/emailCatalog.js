/*
=======================================================================================================================================
Email Catalog
=======================================================================================================================================
Purpose: Which emails are wired up, and what each is made of. Adding one is an entry here plus its
         service and template; the routes do not change.

scoped: the email is about one competition, so the admin's competition picker applies.
push: a push notification goes with the email (services/emailPush.js).
quietExempt: ignores the 48-hour quiet period (services/emailQuiet.js).

Whether the cron sends an email is not recorded here: the crontab is the only switch.
=======================================================================================================================================
*/

const pickReminder = require('./pickReminder');
const joinLms = require('./joinLms');
const emptyComp = require('./emptyComp');
const organiserNudge = require('./organiserNudge');
const organiserRound = require('./organiserRound');
const createdComp = require('./createdComp');
const joinComp = require('./joinComp');
// gameStartReminder is not imported: unwired on purpose - see the note where its entry was.
// shareReminder is not imported: it is unwired on purpose - see the note where its entry was.
const fixtureReminder = require('./fixtureReminder');
const resultReminder = require('./resultReminder');
const gameComplete = require('./gameComplete');
const roundOver = require('./roundOver');
const hints = require('./hints');
const joinBlocked = require('./joinBlocked');
const {
  buildPickReminderEmail,
  sendPickReminderEmail,
  buildJoinLmsEmail,
  sendJoinLmsEmail,
  buildEmptyCompEmail,
  buildOrganiserNudgeEmail,
  sendOrganiserNudgeEmail,
  buildOrganiserRoundEmail,
  sendOrganiserRoundEmail,
  sendEmptyCompEmail,
  buildCreatedCompEmail,
  sendCreatedCompEmail,
  buildWelcomeCompetitionEmail,
  sendWelcomeCompetitionEmail,
  buildFixtureReminderEmail,
  sendFixtureReminderEmail,
  buildResultReminderEmail,
  sendResultReminderEmail,
  buildGameCompleteEmail,
  sendGameCompleteEmail,
  buildRoundOverEmail,
  sendRoundOverEmail,
  buildHintEmail,
  sendHintEmail,
  buildJoinBlockedEmail,
  sendJoinBlockedEmail
} = require('./emailService');

/* Keys match email_queue.email_type and the admin OUTLINE. An absent email is refused by the routes. */
const CATALOG = {
  /* One email per PERSON, covering both games. */
  /* quietExempt because missing this costs a life or a round's points (Andreas, 2026-12-01). */
  pick_reminder: {
    scoped: true,
    quietExempt: true,
    service: pickReminder,
    build: buildPickReminderEmail,
    send: sendPickReminderEmail,
    push: pickReminder.pushFor
  },
  /* quietExempt because it runs through the afternoon, where crontab order cannot give it priority. */
  organiser_nudge: {
    scoped: true,
    quietExempt: true,
    service: organiserNudge,
    build: buildOrganiserNudgeEmail,
    send: sendOrganiserNudgeEmail
  },
  /*
  Overlaps results and organiser_nudge on purpose (Andreas, 2026-09-01): it is the cheap alternative
  to mailing every player, and which ones run is chosen each week.
  */
  organiser_round: {
    scoped: true,
    service: organiserRound,
    build: buildOrganiserRoundEmail,
    send: sendOrganiserRoundEmail
  },
  join_lms: {
    scoped: false,
    service: joinLms,
    build: buildJoinLmsEmail,
    send: sendJoinLmsEmail
  },
  /* One per competition, since it carries that competition's join code. */
  empty_comp: {
    scoped: true,
    service: emptyComp,
    build: buildEmptyCompEmail,
    send: sendEmptyCompEmail
  },
  created_comp: {
    scoped: true,
    service: createdComp,
    build: buildCreatedCompEmail,
    send: sendCreatedCompEmail
  },
  welcome: {
    scoped: true,
    service: joinComp,
    build: buildWelcomeCompetitionEmail,
    send: sendWelcomeCompetitionEmail
  },
  /*
  game_start_reminder is UNWIRED (2026-08-14): an organiser idle for a fortnight ignores email, and a
  dashboard notice would suit better. services/gameStartReminder.js is kept; if revived, keep its
  getCompetitionStartOutlook check.
  */
  /*
  share_reminder is UNWIRED (2026-08-14): most late joins happen without prompting, and sharing a link
  is the least likely fix with two days left. services/shareReminder.js is kept.
  */

  /* Platform-wide: the operator wants the list of who is holding players up. */
  fixture_reminder: {
    scoped: false,
    service: fixtureReminder,
    build: buildFixtureReminderEmail,
    send: sendFixtureReminderEmail
  },
  /* Platform-wide, as fixture_reminder. */
  result_reminder: {
    scoped: false,
    service: resultReminder,
    build: buildResultReminderEmail,
    send: sendResultReminderEmail
  },
  /* Scoped: it is about one competition and everybody in it. */
  game_complete: {
    scoped: true,
    service: gameComplete,
    build: buildGameCompleteEmail,
    send: sendGameCompleteEmail,
    // With a push to the app since 2026-11-27, as pick_reminder. No round: see gameComplete pushFor.
    push: gameComplete.pushFor
  },
  /* Round Over. The key stays 'results' because existing rows use it. */
  results: {
    scoped: true,
    service: roundOver,
    build: buildRoundOverEmail,
    send: sendRoundOverEmail,
    // With a push to the app since 2026-11-27, as pick_reminder.
    push: roundOver.pushFor
  },

  /*
  One entry per hint so each can be sent on its own; the service and template are shared. Unscoped,
  because a hint is about an organiser.
  */
  promote_competition: {
    scoped: false,
    service: hints.serviceFor('promote_competition'),
    build: buildHintEmail,
    send: sendHintEmail
  },
  update_scores_mid_round_tip: {
    scoped: false,
    service: hints.serviceFor('update_scores_mid_round_tip'),
    build: buildHintEmail,
    send: sendHintEmail
  },
  personal_names_tip: {
    scoped: false,
    service: hints.serviceFor('personal_names_tip'),
    build: buildHintEmail,
    send: sendHintEmail
  },

  /*
  Not a hint: it is an event, it recurs, and it must not wait behind the weekly hint spacing.
  Unscoped, because the free limit spans everything an organiser runs.
  */
  join_blocked: {
    scoped: false,
    service: joinBlocked,
    build: buildJoinBlockedEmail,
    send: sendJoinBlockedEmail
  }
};

/**
 * The catalog entry for an email type, or null if it is not wired up.
 * @param {string} emailType
 * @returns {object|null}
 */
function entryFor(emailType) {
  if (!emailType) return null;
  return CATALOG[emailType] || null;
}

/**
 * Every wired email type.
 * @returns {string[]}
 */
function wiredTypes() {
  return Object.keys(CATALOG);
}

/**
 * The key an entry is filed under. Looked up rather than passed in, so a caller cannot forget it and
 * file skips under the wrong type. By object identity: the hints share functions but not entries.
 *
 * @param {object} entry - a CATALOG entry
 * @returns {string|null}
 */
function typeFor(entry) {
  const found = Object.entries(CATALOG).find(([, value]) => value === entry);
  return found ? found[0] : null;
}

module.exports = { CATALOG, entryFor, wiredTypes, typeFor };
