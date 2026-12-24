/*
=======================================================================================================================================
Email Service - Resend Integration
=======================================================================================================================================
Purpose: Handle email sending for verification and password reset using Resend API
=======================================================================================================================================
*/

const { Resend } = require('resend');

/*
The subject lives with the service that queues the email, not here, because the tracking row is
written there before the template is built and the two have to say the same thing.
*/
const { SUBJECT: JOIN_LMS_SUBJECT } = require('./joinLms');
const { subjectFor: emptyCompSubjectFor } = require('./emptyComp');
const { subjectFor: createdCompSubjectFor } = require('./createdComp');
const { subjectFor: shareReminderSubjectFor } = require('./shareReminder');
const { subjectFor: joinCompSubjectFor } = require('./joinComp');
const { subjectFor: gameStartSubjectFor } = require('./gameStartReminder');
const { subjectFor: fixtureReminderSubjectFor } = require('./fixtureReminder');
const { subjectFor: resultReminderSubjectFor } = require('./resultReminder');
const { subjectFor: gameCompleteSubjectFor, subjectForData: gameCompleteSubjectForData } = require('./gameComplete');
const { subjectFor: roundOverSubjectFor, subjectForData: roundOverSubjectForData } = require('./roundOver');
const { subjectFor: hintSubjectFor } = require('./hints');
const { subjectFor: joinBlockedSubjectFor } = require('./joinBlocked');
const { subjectFor: pickReminderSubjectFor, subjectForData: pickReminderSubjectForData } = require('./pickReminder');
const { subjectFor: organiserNudgeSubjectFor, subjectForData: organiserNudgeSubjectForData } = require('./organiserNudge');
/*
SAMPLE_SIZE comes across as well as the subject, which none of the others need. The summary block
says "3 players are out" and then names some of them, and whether that list is the lot or a sample
decides whether the line reads "Bob, Sue" or "including Bob, Sue" - a difference the template
cannot work out for itself without knowing the cap the query applied.
*/
const {
  subjectFor: organiserRoundSubjectFor,
  subjectForData: organiserRoundSubjectForData,
  SAMPLE_SIZE: organiserRoundSampleSize
} = require('./organiserRound');
const { isOptedOut } = require('./emailPreference');
const { query } = require('../database');
const { formatUk, formatUkDate, formatUkDateTime, formatUkShort } = require('./dateFormat');

const resend = new Resend(process.env.RESEND_API_KEY);

/*
Stamped on every email_send_log row. A constant rather than a guess, so the day of the SES cutover
can be counted per provider instead of as one undifferentiated total.
*/
const EMAIL_PROVIDER = 'resend';

// Where a test send is redirected. Overridable so this is not a hardcoded personal address.
const TEST_RECIPIENT = process.env.EMAIL_TEST_RECIPIENT || 'aandreou25@gmail.com';

/**
 * First word of a display name, for greetings only.
 *
 * display_name is free text the user typed, and about two thirds of them are a full name, so
 * "Hi Andreas Andreou," reads like a letter from a bank. This is a presentation rule, not a data
 * change: the stored name is untouched and anywhere we identify a person - admin screens, audit
 * log, the players list - still shows it in full.
 *
 * Deliberately just the first whitespace-separated word. No attempt to understand titles,
 * particles or double-barrelled names: over-cleverness here mangles real names, and the failure
 * mode of taking one word too few is a friendly greeting rather than a wrong one.
 *
 * @param {string} name - display_name as stored
 * @returns {string} first word, or 'there' if there is nothing usable
 */
const firstName = (name) => {
  const first = String(name || '').trim().split(/\s+/)[0];
  return first || 'there';
};

/**
 * The single point every email leaves through.
 *
 * This replaces a hardcoded `emailData.to = [...]` that sat in a wrapper called by only five of
 * the twelve senders. The other seven - including pick reminder, results and welcome - called
 * resend.emails.send directly and so were never redirected at all, despite the comment claiming
 * ALL EMAILS. Anyone reading that line reasonably concluded nothing could reach a real inbox;
 * three of the live player emails always could.
 *
 * It is now literally true: verification, password reset and the payment confirmation were the
 * last holding their own `resend.emails.send`, and they come through here as well. What they gain is the reply-to default and one place to repoint at a new
 * provider - NOT test mode, which needs an `options` argument none of their callers can pass;
 * nobody can ask for a test copy of an email triggered by their own signup. This is now the ONLY place in the codebase that constructs a Resend client or
 * calls `resend.emails.send`, which is what makes a change of provider one function rather than
 * a search. Keep it that way - a new sender builds a payload and hands it to deliver().
 *
 * Two standalone CLI scripts held their own client and were deleted rather than ported:
 * `send-reminder.js` (a one-off that mailed a hand-made CSV) and
 * `scripts/send-competition-announcement.js`. Neither was imported by anything, and neither
 * honoured opt-outs or carried an unsubscribe footer - running either would have mailed people
 * who had unsubscribed. If a bulk send by hand is ever wanted again, build it on the candidate
 * query + catalog pipeline (services/pickReminder.js is the worked example), not on a second
 * client.
 *
 * Test mode is now a parameter rather than a line to comment out, so it can be driven from the
 * admin screen per send, and there is one place to check rather than twelve.
 *
 * @param {object} emailData - payload for resend.emails.send
 * @param {object} [options]
 * @param {boolean} [options.testMode] - redirect to the test address instead of the real one
 * @param {string} [options.testRecipient] - override the test address
 */
const deliver = async (emailData, options = {}) => {
  const { testMode = false, testRecipient = TEST_RECIPIENT } = options;

  /*
  The opt-out check, here and not in the callers.

  Every candidate query already excludes people who have unsubscribed, but that is a decision made
  at QUEUE time and this is a promise about SEND time. Three ways an unsubscribed person could
  still be emailed without this:

    - a queued email waits days before /send-email drains it, and they unsubscribe in between
    - the legacy senders (results, competition_announcement, update_scores_mid_round_tip) queue
      rows without consulting any candidate query
    - anything new that sends directly, which is what happened last time a rule lived in the
      callers rather than at the exit

  Recipient and email type come off the payload itself - `to` and the email_type tag - so no
  caller has to pass anything, and a sender that forgets is not a hole. A payload with no
  email_type tag is treated as transactional and always sent; that is the right default for
  password resets and verification, and it means this can never silently swallow account mail.

  Deliberately applied in test mode too. Test mode is for seeing what a send would do, and an
  opted-out recipient is part of what it would do.
  */
  const recipient = Array.isArray(emailData.to) ? emailData.to[0] : emailData.to;
  const emailType = emailData.tags?.find((t) => t.name === 'email_type')?.value || null;
  const taggedCompetition = emailData.tags?.find((t) => t.name === 'competition_id')?.value;
  const competitionId = taggedCompetition ? Number(taggedCompetition) : null;

  if (emailType && (await isOptedOut(recipient, emailType, competitionId))) {
    console.log('Suppressed - recipient opted out:', { email_type: emailType, competition_id: competitionId });
    return { suppressed: true, reason: 'opted_out' };
  }

  /*
  Everything goes out from a noreply address, so without this a reply lands nowhere - a player
  answering "I can't see my fixtures" would get silence, and often not even a bounce. Set here
  rather than in each template so no sender can forget it.

  Only filled in when the caller has not set its own: the contact form deliberately replies to
  the person who wrote in, not to us.
  */
  /*
  No real email with a link to this machine (added 2026-11-29). A send from a local server builds
  every button from the local .env - PLAYER_FRONTEND_URL=https://localhost:3000 - and the database
  is production, so real players get the email and a link that only works on the sender's laptop.
  It happened: a Round Over and game_complete batch went out from the local admin that way.

  Judged on the email itself rather than on one env var, so it catches every base URL a template
  uses. Test copies still go: they land with whoever is testing, where a localhost link works.
  Returned in Resend's error shape, so readSendResult and every caller record it as a failed send
  with this message, the same as a provider rejection.
  */
  const LOCAL_LINK = /https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?=[:/?#"'\s]|$)/i;
  if (!testMode && LOCAL_LINK.test(`${emailData.html || ''}\n${emailData.text || ''}`)) {
    console.error('Refused - email links to localhost; send from production:', { email_type: emailType, competition_id: competitionId });
    return { error: { message: 'Refused: email contains localhost links - send it from the production admin, not a local server' } };
  }

  // camelCase: the Resend SDK (v4+) silently drops reply_to, so replies would go to noreply.
  const replyTo = process.env.EMAIL_REPLY_TO;
  if (replyTo && !emailData.replyTo) {
    emailData = { ...emailData, replyTo };
  }

  /*
  Subject is prefixed as well as the recipient swapped. Test copies of an email land in the same
  inbox as real ones for whoever is testing, and without the marker there is no way to tell a
  redirected send from a genuine one after the fact.
  */
  const payload = testMode
    ? { ...emailData, to: [testRecipient], subject: `[TEST] ${emailData.subject}` }
    : emailData;

  const result = await resend.emails.send(payload);

  await recordSend({ emailType, testMode, result });

  return result;
};

/*
One row on email_send_log per provider call, for the volume counter.

WHY HERE AND NOT AT THE QUEUE. admin/get-email-volume counted email_queue rows with status='sent',
which is every send that was QUEUED. Its own header listed what that misses: the transactional
mail - password reset, verification, contact form, onboarding, Stripe confirmation - which is
sent directly and never queued, and every [TEST] copy, which spends a provider send exactly like
a real one. It called logging inside deliver() the right fix. That only became safe once deliver()
was actually the single exit point; while five senders still called resend.emails.send directly,
a counter here would have looked complete and quietly missed precisely the mail it was added for.

WRITTEN AFTER THE CALL, deliberately, so the row records what the provider actually did rather
than what we intended. The cost is that a process killed between the send and this insert
undercounts by one. That is the right way round: an undercount of one is a smaller lie than a row
claiming a send that never happened, which is the same argument emailSkip.js makes about status.

SUPPRESSIONS ARE NOT LOGGED. deliver() returns before the provider call when a recipient has
unsubscribed, so nothing was sent and no allowance was spent. This table means "we called the
provider", and it has to keep meaning exactly that to be worth counting.

RETENTION IS 90 DAYS, via scripts/prune-email-send-log.js on the crontab. Long enough to span the
SES migration's dual-running phases, short enough that the table does not reach a gigabyte. For
some mail - the Stripe confirmation, the contact form, onboarding - this row is the ONLY record
that it was ever sent, so a longer window is the thing to extend if that ever matters.

IT MUST NEVER BREAK A SEND. The email has already gone by the time this runs; throwing here would
turn a delivered email into a caller-visible failure and, for a queued one, into a retry that
sends it twice. Any error is logged and swallowed.
*/
const recordSend = async ({ emailType, testMode, result }) => {
  try {
    await query(
      `INSERT INTO email_send_log (provider, email_type, test_mode, accepted, message_id, error)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        EMAIL_PROVIDER,
        emailType,
        testMode,
        !result?.error,
        result?.data?.id || null,
        result?.error ? (result.error.message || result.error.name || String(result.error)) : null
      ]
    );
  } catch (error) {
    console.error('email_send_log insert failed (email itself was sent):', error.message);
  }
};

/*
Kept so the senders that already read as sendEmail(...) do not all have to change. New code
should call deliver directly.
*/
const sendEmail = async (emailData, options = {}) => deliver(emailData, options);

/*
Who operates the service. UK PECR requires marketing mail to identify the sender and give a
valid address, and the same details are on every signed-out page for the same reason - see
lmslocal-web/src/components/public/PublicFooter.tsx. Kept in step with that file by hand;
there is no shared source between the server and the web app.
*/
const COMPANY = {
  name: 'Noodev8 Ltd',
  number: '16222537',
  address: '3 Cumberland Place, Welshpool, SY21 7SB'
};

/**
 * The footer every email ends with: who we are, and how to stop receiving this.
 *
 * Shared rather than pasted into each template because it carries the legal identification -
 * fourteen copies would mean fourteen places to miss when the company details change, and the
 * one that got missed would be the one still sending.
 *
 * @param {string|null} unsubscribeUrl - omit for transactional mail, which is not unsubscribable
 * @returns {{html: string, text: string}}
 */
/**
 * The note that goes above the footer on emails sent "as" the organiser.
 *
 * The FROM line reads "{organiser} via LMS Local", which is honest about who this is on behalf
 * of, but players read it as an email from their organiser personally and reply to it as such -
 * every reply lands in the platform's inbox, not the organiser's. Interim fix (2026-08-18) ahead
 * of a proper reply routing system: say plainly where a reply goes and where competition
 * questions actually belong.
 *
 * @param {string} organizerName
 * @returns {{html: string, text: string}}
 */
const buildOrganiserReplyNote = (organizerName) => {
  const html = `
    <p style="color: #94a3b8; font-size: 12px; margin: 24px 0 0 0; line-height: 1.5;">
      For questions about the competition, contact ${organizerName} directly. Replying to this
      email reaches LMS Local platform support.
    </p>
  `;

  const text = `For questions about the competition, contact ${organizerName} directly. Replying to this email reaches LMS Local platform support.`;

  return { html, text };
};

const buildEmailFooter = (unsubscribeUrl = null) => {
  const html = `
    <div style="background-color: #f8fafc; padding: 20px 30px; border-top: 1px solid #e2e8f0;">
      <p style="color: #94a3b8; font-size: 12px; margin: 0 0 4px 0;">
        LMS Local - Football competitions
      </p>
      ${unsubscribeUrl ? `
      <p style="font-size: 12px; margin: 0 0 12px 0;">
        <a href="${unsubscribeUrl}" style="color: #2563eb; text-decoration: underline;">Unsubscribe</a>
      </p>
      ` : ''}
      <p style="color: #cbd5e1; font-size: 11px; line-height: 1.5; margin: 0;">
        ${COMPANY.name}, company number ${COMPANY.number}<br>
        ${COMPANY.address}
      </p>
    </div>
  `;

  const text = `---
LMS Local - Football competitions
${unsubscribeUrl ? `\nUnsubscribe: ${unsubscribeUrl}\n` : ''}
${COMPANY.name}, company number ${COMPANY.number}
${COMPANY.address}`;

  return { html, text };
};

/**
 * Normalise a Resend response into a result the callers can trust.
 *
 * Resend RESOLVES with { data: { id }, error } rather than throwing, so a rejected send looks
 * identical to a successful one unless `error` is checked explicitly. Every caller here used to
 * hardcode `success: true` on any resolved promise and read `result.id`, which does not exist —
 * the id lives at `result.data.id`. The effect was that bounced and rejected sends were recorded
 * as sent, with a null message id, and nobody could tell the difference afterwards.
 */
const readSendResult = (result) => {
  /*
  deliver() refused to send because the recipient has unsubscribed. Neither a success nor a
  failure: nothing went wrong, and nothing was sent. Callers that record an outcome must treat it
  as its own thing - marking it sent would put a message id of null against an email nobody got,
  and marking it failed would have the queue retry it forever against someone's explicit wish.
  */
  if (result?.suppressed) {
    return { success: false, suppressed: true, error: 'Recipient has unsubscribed from this email' };
  }

  if (result?.error) {
    const message = result.error.message || result.error.name || String(result.error);
    return { success: false, error: message };
  }

  const messageId = result?.data?.id || result?.id || null;
  return { success: true, messageId, resend_message_id: messageId };
};

/**
 * Send email verification link
 * @param {string} email - User's email address
 * @param {string} token - Verification token
 * @param {string} displayName - User's display name
 */
const sendVerificationEmail = async (email, token, displayName) => {
  try {
    const verificationUrl = `${process.env.EMAIL_VERIFICATION_URL}/verify-email?token=${token}`;
    
    const htmlContent = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>Email Verification - LMS Local</title>
        </head>
        <body style="font-family: Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f4f4f4;">
          <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 20px;">
            <div style="text-align: center; margin-bottom: 30px;">
              <h1 style="color: #2563eb; margin: 0;">LMS Local</h1>
              <p style="color: #666; margin: 5px 0 0 0;">Football competitions</p>
            </div>
            
            <div style="background: linear-gradient(135deg, #f3f4f6 0%, #e5e7eb 100%); padding: 30px; border-radius: 10px; text-align: center;">
              <h2 style="color: #1f2937; margin-top: 0;">Verify Your Email Address</h2>
              <p style="color: #4b5563; margin-bottom: 25px;">Hi ${firstName(displayName)},</p>
              <p style="color: #4b5563; margin-bottom: 25px;">
                Welcome to LMS Local! Please click the button below to verify your email address and activate your account.
              </p>
              
              <a href="${verificationUrl}" 
                 style="display: inline-block; background-color: #2563eb; color: #ffffff; padding: 12px 30px; text-decoration: none; border-radius: 5px; font-weight: bold; margin: 20px 0;">
                Verify Email Address
              </a>
              
              <p style="color: #6b7280; font-size: 14px; margin-top: 25px;">
                This verification link will expire in 24 hours.
              </p>
              
              <p style="color: #6b7280; font-size: 12px; margin-top: 20px;">
                If you didn't create an account with LMS Local, you can safely ignore this email.
              </p>
            </div>
            
            <div style="text-align: center; margin-top: 20px; color: #9ca3af; font-size: 12px;">
              <p>LMS Local - Football competitions</p>
            </div>
          </div>
        </body>
      </html>
    `;

    const textContent = `
      LMS Local - Verify Your Email Address
      
      Hi ${firstName(displayName)},
      
      Welcome to LMS Local! Please visit the following link to verify your email address:
      
      ${verificationUrl}
      
      This verification link will expire in 24 hours.
      
      If you didn't create an account with LMS Local, you can safely ignore this email.
      
      ---
      LMS Local - Football competitions
    `;

    /*
    Through deliver() like everything else, so there is one exit point to repoint if we ever
    leave Resend, and one place where the reply-to default is applied.

    No email_type tag, deliberately: this is account mail, and deliver() treats an untagged
    payload as transactional and never suppresses it. Somebody who has muted Game or Info still
    has to be able to verify their address.

    Note this sender takes no `options`, so test mode cannot reach it - unlike the catalog
    senders, nothing can press "send me a test copy" of a verification email, because it is
    triggered by the recipient signing up. Same for the other three account emails below. Do not
    add an options parameter until something actually passes one.
    */
    const result = await deliver({
      from: `${process.env.EMAIL_NAME} <${process.env.EMAIL_FROM}>`,
      to: [email],
      subject: 'Verify your email address - LMS Local',
      html: htmlContent,
      text: textContent,
    });

    return readSendResult(result);

  } catch (error) {
    console.error('Failed to send verification email:', error);
    return { success: false, error: error.message };
  }
};

/**
 * Send password reset email
 * @param {string} email - User's email address
 * @param {string} token - Reset token
 * @param {string} displayName - User's display name
 */
const sendPasswordResetEmail = async (email, token, displayName) => {
  try {
    // Use PLAYER_FRONTEND_URL (web app) instead of EMAIL_VERIFICATION_URL
    const resetUrl = `${process.env.PLAYER_FRONTEND_URL}/reset-password?token=${token}`;
    
    const htmlContent = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>Password Reset - LMS Local</title>
        </head>
        <body style="font-family: Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f4f4f4;">
          <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 20px;">
            <div style="text-align: center; margin-bottom: 30px;">
              <h1 style="color: #2563eb; margin: 0;">LMS Local</h1>
              <p style="color: #666; margin: 5px 0 0 0;">Football competitions</p>
            </div>
            
            <div style="background: linear-gradient(135deg, #f3f4f6 0%, #e5e7eb 100%); padding: 30px; border-radius: 10px; text-align: center;">
              <h2 style="color: #1f2937; margin-top: 0;">Reset Your Password</h2>
              <p style="color: #4b5563; margin-bottom: 25px;">Hi ${firstName(displayName)},</p>
              <p style="color: #4b5563; margin-bottom: 25px;">
                You requested a password reset for your LMS Local account. Click the button below to create a new password.
              </p>
              
              <a href="${resetUrl}" 
                 style="display: inline-block; background-color: #2563eb; color: #ffffff; padding: 12px 30px; text-decoration: none; border-radius: 5px; font-weight: bold; margin: 20px 0;">
                Reset Password
              </a>
              
              <p style="color: #6b7280; font-size: 14px; margin-top: 25px;">
                This reset link will expire in 1 hour for security.
              </p>
              
              <p style="color: #6b7280; font-size: 12px; margin-top: 20px;">
                If you didn't request a password reset, you can safely ignore this email.
              </p>
            </div>
            
            <div style="text-align: center; margin-top: 20px; color: #9ca3af; font-size: 12px;">
              <p>LMS Local - Football competitions</p>
            </div>
          </div>
        </body>
      </html>
    `;

    const textContent = `
      LMS Local - Reset Your Password
      
      Hi ${firstName(displayName)},
      
      You requested a password reset for your LMS Local account. Please visit the following link to create a new password:
      
      ${resetUrl}
      
      This reset link will expire in 1 hour for security.
      
      If you didn't request a password reset, you can safely ignore this email.
      
      ---
      LMS Local - Football competitions
    `;

    // Untagged and no options - account mail, always sent, no test mode. See
    // sendVerificationEmail for why.
    const result = await deliver({
      from: `${process.env.EMAIL_NAME} <${process.env.EMAIL_FROM}>`,
      to: [email],
      subject: 'Reset your password - LMS Local',
      html: htmlContent,
      text: textContent,
    });

    // Resend SDK v2+ returns { data: { id }, error } format
    const messageId = result?.data?.id || result?.id || 'unknown';

    // Log only in development to avoid cluttering production logs
    if (process.env.NODE_ENV !== 'production') {
      console.log('✅ Password reset email sent:', {
        messageId,
        recipient: email,
        displayName
      });
    }

    return readSendResult(result);

  } catch (error) {
    console.error('Failed to send password reset email:', error);
    return { success: false, error: error.message };
  }
};

/**
 * Send payment confirmation email
 * @param {string} email - User's email address
 * @param {string} displayName - User's display name
 * @param {string} planName - Plan name (starter, pro)
 * @param {number} amount - Payment amount
 * @param {string} expiryDate - Plan expiry date
 */
const sendPaymentConfirmationEmail = async (email, displayName, planName, amount, expiryDate) => {
  try {
    const planEmoji = planName === 'starter' ? '🚀' : '🏢';
    const formattedAmount = `£${amount.toFixed(2)}`;
    const formattedExpiry = formatUk(expiryDate, {
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    });

    const htmlContent = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>Payment Confirmed - LMS Local</title>
        </head>
        <body style="font-family: Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f4f4f4;">
          <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 20px;">
            <div style="text-align: center; margin-bottom: 30px;">
              <h1 style="color: #2563eb; margin: 0;">LMS Local</h1>
              <p style="color: #666; margin: 5px 0 0 0;">Football competitions</p>
            </div>

            <div style="background: linear-gradient(135deg, #f3f4f6 0%, #e5e7eb 100%); padding: 30px; border-radius: 10px; text-align: center;">
              <h2 style="color: #1f2937; margin-top: 0;">${planEmoji} Payment Confirmed!</h2>
              <p style="color: #4b5563; margin-bottom: 25px;">Hi ${firstName(displayName)},</p>
              <p style="color: #4b5563; margin-bottom: 25px;">
                Thank you for upgrading to the <strong>${planName.charAt(0).toUpperCase() + planName.slice(1)} plan</strong>! Your payment has been processed successfully.
              </p>

              <div style="background: #ffffff; border-radius: 8px; padding: 20px; margin: 25px 0; border: 1px solid #e5e7eb;">
                <h3 style="color: #1f2937; margin-top: 0; font-size: 18px;">Payment Details</h3>
                <div style="text-align: left;">
                  <p style="margin: 8px 0; color: #4b5563;"><strong>Plan:</strong> ${planName.charAt(0).toUpperCase() + planName.slice(1)} ${planEmoji}</p>
                  <p style="margin: 8px 0; color: #4b5563;"><strong>Amount:</strong> ${formattedAmount}</p>
                  <p style="margin: 8px 0; color: #4b5563;"><strong>Valid until:</strong> ${formattedExpiry}</p>
                  <p style="margin: 8px 0; color: #4b5563;"><strong>Access:</strong> 12 months (no auto-renewal)</p>
                </div>
              </div>

              <p style="color: #2563eb; font-weight: bold; margin: 20px 0;">
                🎉 Your plan upgrade is now active!
              </p>

              <p style="color: #6b7280; font-size: 14px; margin-top: 25px;">
                Your increased player limits are now active and ready to use.
              </p>

              <p style="color: #6b7280; font-size: 12px; margin-top: 20px;">
                Questions? Contact us at lmslocal8@gmail.com (please don't reply to this email)
              </p>
            </div>

            <div style="text-align: center; margin-top: 20px; color: #9ca3af; font-size: 12px;">
              <p>LMS Local - Football competitions</p>
            </div>
          </div>
        </body>
      </html>
    `;

    const textContent = `
      LMS Local - Payment Confirmed!

      Hi ${firstName(displayName)},

      Thank you for upgrading to the ${planName.charAt(0).toUpperCase() + planName.slice(1)} plan! Your payment has been processed successfully.

      Payment Details:
      - Plan: ${planName.charAt(0).toUpperCase() + planName.slice(1)}
      - Amount: ${formattedAmount}
      - Valid until: ${formattedExpiry}
      - Access: 12 months (no auto-renewal)

      Your increased player limits are now active and ready to use.

      Your plan upgrade is now active!

      Questions? Contact us at lmslocal8@gmail.com (please don't reply to this email)

      ---
      LMS Local - Football competitions
    `;

    // Untagged and no options - see sendVerificationEmail. A receipt for money taken is not
    // something a preference should be able to switch off.
    const result = await deliver({
      from: `${process.env.EMAIL_NAME} <${process.env.EMAIL_FROM}>`,
      to: [email],
      subject: `Payment confirmed - ${planName.charAt(0).toUpperCase() + planName.slice(1)} plan activated`,
      html: htmlContent,
      text: textContent,
    });

    return readSendResult(result);

  } catch (error) {
    console.error('Failed to send payment confirmation email:', error);
    return { success: false, error: error.message };
  }
};

/*
The LMS fixture list with the player's used teams struck through, as rows. Shared by the
one-competition reminder and the LMS section of the bundled one, so the two cannot drift.
*/
const lmsFixtureRowsHtml = (fixtures, teams_used) => fixtures.map((f, index) => {
      // Check if either team has been used already
      const homeTeamUsed = teams_used && teams_used.includes(f.home_team_short);
      const awayTeamUsed = teams_used && teams_used.includes(f.away_team_short);

      return `
      <div style="padding: 14px 16px; ${index < fixtures.length - 1 ? 'border-bottom: 1px solid #e2e8f0;' : ''}">
        <span style="color: ${homeTeamUsed ? '#94a3b8' : '#0f172a'}; font-weight: 500; font-size: 15px; ${homeTeamUsed ? 'text-decoration: line-through;' : ''}">${f.home_team}</span>
        <span style="color: #94a3b8; margin: 0 10px; font-size: 14px;">vs</span>
        <span style="color: ${awayTeamUsed ? '#94a3b8' : '#0f172a'}; font-weight: 500; font-size: 15px; ${awayTeamUsed ? 'text-decoration: line-through;' : ''}">${f.away_team}</span>
      </div>
      `;
    }).join('');

const lmsFixtureRowsText = (fixtures, teams_used) => fixtures.map(f => {
      const homeTeamUsed = teams_used && teams_used.includes(f.home_team_short);
      const awayTeamUsed = teams_used && teams_used.includes(f.away_team_short);

      let homeTeam = f.home_team;
      let awayTeam = f.away_team;

      // Add [USED] marker for teams already picked
      if (homeTeamUsed) homeTeam = `${homeTeam} [USED]`;
      if (awayTeamUsed) awayTeam = `${awayTeam} [USED]`;

      return `  • ${homeTeam} vs ${awayTeam}`;
    }).join('\n');

/** 1st, 2nd, 3rd, 4th ... 11th, 12th, 13th, 21st. */
const ordinal = (n) => {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' })[n % 10] || 'th'}`;
};

/*
One competition's section of the bundled reminder, in its own game's words (docs/matchday.md §2:
a Matchday section never says "pick"; an LMS section never says "predict" or "points"). A third
game is a third section here, plus its finder in services/pickReminder.js.
*/
const reminderSectionFor = (item, trackingId) => {
  const deadline = formatUkDateTime(item.lock_time);
  const fixtureRowStyle = (index, count) =>
    `padding: 14px 16px; ${index < count - 1 ? 'border-bottom: 1px solid #e2e8f0;' : ''}`;

  if (item.game_type === 'matchday') {
    const url = `${process.env.PLAYER_FRONTEND_URL}/game/${item.competition_id}/coupon?email_id=${trackingId}`;
    const roundLabel = item.rounds_total
      ? `Round ${item.round_number} of ${item.rounds_total}`
      : `Round ${item.round_number}`;
    const standing = item.position
      ? `You're ${ordinal(item.position)} of ${item.player_count}, on ${item.total} ${item.total === 1 ? 'point' : 'points'}.`
      : 'The table starts with this round.';
    const rule = 'Predict the winner of each match: a right result scores 3, and a draw scores 1 if you predicted the away team. A match you leave scores nothing.';

    const rows = item.fixtures.map((f, index) => `
      <div style="${fixtureRowStyle(index, item.fixtures.length)}">
        <span style="color: #0f172a; font-weight: 500; font-size: 15px;">${f.home_team}</span>
        <span style="color: #94a3b8; margin: 0 10px; font-size: 14px;">vs</span>
        <span style="color: #0f172a; font-weight: 500; font-size: 15px;">${f.away_team}</span>
      </div>`).join('');

    return {
      organiser: item.organizer_name,
      html: `
              <div style="margin: 0 0 40px 0;">
                <p style="color: #64748b; font-size: 12px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; margin: 0 0 4px 0;">Matchday</p>
                <h3 style="color: #0f172a; margin: 0 0 12px 0; font-size: 18px; font-weight: 600;">${item.competition_name}</h3>
                <p style="color: #334155; font-size: 15px; margin: 0 0 16px 0; line-height: 1.5;">
                  Make your predictions for ${roundLabel}. ${standing}
                </p>
                <div style="background: #f1f5f9; border-left: 4px solid #475569; padding: 16px 20px; margin: 0 0 20px 0;">
                  <p style="margin: 0 0 8px 0; color: #0f172a; font-size: 15px;"><strong>Deadline:</strong> ${deadline}</p>
                  <p style="margin: 0 0 8px 0; color: #475569; font-size: 14px;">${rule}</p>
                  <p style="margin: 0; color: #475569; font-size: 14px;">Organised by ${item.organizer_name}</p>
                </div>
                <div style="border: 1px solid #e2e8f0; border-radius: 6px; overflow: hidden; margin: 0 0 20px 0;">
                  ${rows}
                </div>
                <a href="${url}"
                   style="display: block; background-color: #475569; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px; text-align: center;">
                  Make Your Predictions
                </a>
              </div>`,
      text: `MATCHDAY - ${item.competition_name}

Make your predictions for ${roundLabel}. ${standing}

DEADLINE: ${deadline}
${rule}
ORGANISED BY: ${item.organizer_name}

${item.fixtures.map((f) => `  • ${f.home_team} vs ${f.away_team}`).join('\n')}

Make your predictions here:
${url}`
    };
  }

  const url = `${process.env.PLAYER_FRONTEND_URL}/game/${item.competition_id}/pick?email_id=${trackingId}`;
  return {
    organiser: item.organizer_name,
    html: `
              <div style="margin: 0 0 40px 0;">
                <p style="color: #64748b; font-size: 12px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; margin: 0 0 4px 0;">Last Man Standing</p>
                <h3 style="color: #0f172a; margin: 0 0 12px 0; font-size: 18px; font-weight: 600;">${item.competition_name}</h3>
                <p style="color: #334155; font-size: 15px; margin: 0 0 16px 0; line-height: 1.5;">
                  Time to make your pick for Round ${item.round_number}.
                </p>
                <div style="background: #f1f5f9; border-left: 4px solid #475569; padding: 16px 20px; margin: 0 0 20px 0;">
                  <p style="margin: 0 0 8px 0; color: #0f172a; font-size: 15px;"><strong>Deadline:</strong> ${deadline}</p>
                  <p style="margin: 0; color: #475569; font-size: 14px;">Organised by ${item.organizer_name}</p>
                </div>
                <div style="border: 1px solid #e2e8f0; border-radius: 6px; overflow: hidden; margin: 0 0 20px 0;">
                  ${lmsFixtureRowsHtml(item.fixtures, item.teams_used)}
                </div>
                <a href="${url}"
                   style="display: block; background-color: #475569; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px; text-align: center;">
                  Make Your Pick
                </a>
              </div>`,
    text: `LAST MAN STANDING - ${item.competition_name}

Time to make your pick for Round ${item.round_number}.

DEADLINE: ${deadline}
ORGANISED BY: ${item.organizer_name}

${lmsFixtureRowsText(item.fixtures, item.teams_used)}

Make your pick here:
${url}`
  };
};

/*
One competition's line in a reminder covering several: the game, the competition (linked to its
own page) and the deadline, in that game's verb. No fixtures - the app has them.
*/
const reminderLineFor = (item, trackingId) => {
  const matchday = item.game_type === 'matchday';
  const url = `${process.env.PLAYER_FRONTEND_URL}/game/${item.competition_id}/${matchday ? 'coupon' : 'pick'}?email_id=${trackingId}`;
  const game = matchday ? 'Matchday' : 'Last Man Standing';
  const due = `${matchday ? 'Predict' : 'Pick'} by ${formatUkShort(item.lock_time)}`;

  return {
    organiser: item.organizer_name,
    html: `
                <a href="${url}" style="display: block; padding: 14px 16px; border-bottom: 1px solid #e2e8f0; text-decoration: none;">
                  <span style="display: block; color: #64748b; font-size: 12px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase;">${game}</span>
                  <span style="display: block; color: #0f172a; font-size: 16px; font-weight: 600;">${item.competition_name}</span>
                  <span style="display: block; color: #475569; font-size: 14px;">${due}</span>
                </a>`,
    text: `  • ${game} - ${item.competition_name} - ${due}\n    ${url}`
  };
};

/**
 * The person-level reminder: one Matchday competition, or several competitions of either game,
 * in one email (services/pickReminder.js, docs/matchday.md §9.1). One competition gets its full
 * section; several get a line each and a button to the dashboard.
 *
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/pickReminder.js, with `items`
 */
const buildBundledReminderEmail = (email, templateData) => {
  const { user_display_name, items, competition_id, round_id, email_tracking_id, unsubscribe } = templateData;
  const footer = buildEmailFooter(unsubscribe?.url || null);
  const single = items.length === 1;

  /*
  ONE COMPETITION GETS THE FULL SECTION, MORE THAN ONE GET A LINE EACH (Andreas, 2026-11-26).
  Someone in five competitions would otherwise get five fixture lists, about fifty lines of
  matches the app already shows better. The email's job at that point is to say which
  competitions need them and get them into the app, so it stays the same size however many there
  are: one line per competition, each linking to its own page, and one button to the dashboard.
  */
  const sections = single
    ? [reminderSectionFor(items[0], email_tracking_id)]
    : items.map((item) => reminderLineFor(item, email_tracking_id));

  const dashboardUrl = `${process.env.PLAYER_FRONTEND_URL}/dashboard?email_id=${email_tracking_id}`;
  const dashboardButton = single ? '' : `
              <div style="margin: 32px 0 40px 0;">
                <a href="${dashboardUrl}"
                   style="display: block; background-color: #475569; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px; text-align: center;">
                  Open LMS Local
                </a>
              </div>`;
  const dashboardText = single ? '' : `\n\nOpen LMS Local:\n${dashboardUrl}`;

  const subtitle = single ? items[0].competition_name : 'Your competitions this round';
  const introLine = `${items.length} of your competitions are waiting on you this round.`;
  const intro = single
    ? ''
    : `<p style="color: #334155; font-size: 16px; margin: 0 0 24px 0; line-height: 1.5;">${introLine}</p>`;
  const introText = single ? '' : `${introLine}\n\n`;

  /*
  The organiser signs off only when there is one. With two organisers neither can sign the whole
  email, so the reply note says "its organiser" instead of naming one.
  */
  const organisers = Array.from(new Set(sections.map((sec) => sec.organiser)));
  const oneOrganiser = organisers.length === 1 ? organisers[0] : null;
  const signOffHtml = oneOrganiser ? `Good luck,<br>\n                ${oneOrganiser}` : 'Good luck';
  const signOffText = oneOrganiser ? `Good luck,\n${oneOrganiser}` : 'Good luck';
  const replyNote = oneOrganiser
    ? buildOrganiserReplyNote(oneOrganiser)
    : {
      html: `
    <p style="color: #94a3b8; font-size: 12px; margin: 24px 0 0 0; line-height: 1.5;">
      For questions about a competition, contact its organiser directly. Replying to this
      email reaches LMS Local platform support.
    </p>
  `,
      text: 'For questions about a competition, contact its organiser directly. Replying to this email reaches LMS Local platform support.'
    };

  const html = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>Reminder - ${subtitle}</title>
        </head>
        <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f8fafc;">
          <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 0;">

            <div style="background-color: #1e293b; padding: 30px 20px; text-align: center;">
              <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">LMS Local <span style="color: #cbd5e1; font-size: 14px; font-weight: 400; display: inline-block;">&middot; Football competitions</span></h1>
              <p style="color: #cbd5e1; margin: 8px 0 0 0; font-size: 14px;">${subtitle}</p>
            </div>

            <div style="padding: 40px 30px;">

              <h2 style="color: #0f172a; margin: 0 0 16px 0; font-size: 20px; font-weight: 600;">Hi ${firstName(user_display_name)},</h2>

              ${intro}

              ${single ? sections[0].html : `<div style="border: 1px solid #e2e8f0; border-radius: 6px; overflow: hidden;">${sections.map((sec) => sec.html).join('')}</div>`}
              ${dashboardButton}

              <p style="color: #64748b; font-size: 14px; margin: 0; line-height: 1.5;">
                ${signOffHtml}
              </p>

              ${replyNote.html}

            </div>

            ${footer.html}

          </div>
        </body>
      </html>
    `;

  const text = `
Hi ${firstName(user_display_name)},

${introText}${sections.map((sec) => sec.text).join(single ? '' : '\n\n')}${dashboardText}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

${signOffText}

${replyNote.text}

${footer.text}
    `;

  return {
    from: `LMS Local <${process.env.EMAIL_FROM}>`,
    to: [email],
    subject: pickReminderSubjectForData(templateData),
    html,
    text,
    headers: {
      'X-Entity-Ref-ID': email_tracking_id,
      ...(unsubscribe?.headers || {})
    },
    tags: [
      { name: 'email_type', value: 'pick_reminder' },
      { name: 'competition_id', value: String(competition_id) },
      { name: 'round_id', value: String(round_id) }
    ]
  };
};

/**
 * Send pick reminder email to player
 * @param {string} email - User's email address
 * @param {object} templateData - All data needed for email template
 * @returns {Object} Result object with success status
 */
/**
 * Build the pick reminder email without sending it.
 *
 * Split out from sendPickReminderEmail so the admin screen can show the operator exactly what
 * would go out. A preview rendered from a second copy of the markup would drift from the real
 * thing the first time either was edited, which makes the preview worse than none at all.
 *
 * @param {string} email - recipient, shown in the plain-text footer
 * @param {object} templateData - as built by services/pickReminder.js
 * @returns {{subject: string, html: string, text: string, from: string, headers: object, tags: object[]}}
 */
const buildPickReminderEmail = (email, templateData) => {
  /*
  Branch once, at the top (docs/matchday.md §3.2). Template data with `items` is the person-level
  reminder: one Matchday competition, or more than one of either game. Without it - a person with
  one LMS competition, or a row queued before 2026-11-26 - the email below is exactly what it was.
  */
  if (templateData.items) {
    return buildBundledReminderEmail(email, templateData);
  }

  {
    // Extract template data for easier access
    const {
      user_display_name,
      competition_name,
      organizer_name,
      round_number,
      lock_time,
      fixtures,
      teams_used,
      competition_id,
      round_id,
      email_tracking_id,
      /*
      Built by services/pickReminder.js from the recipient's own token. Absent only if the
      account somehow has no token, in which case the footer link and the headers are simply
      omitted rather than rendering a link that would 404.
      */
      unsubscribe
    } = templateData;

    const unsubscribeUrl = unsubscribe?.url || null;
    const footer = buildEmailFooter(unsubscribeUrl);

    /*
    Europe/London, not the server's clock. This used to call toLocaleDateString with no timeZone,
    so on a UTC host it told players their round locked at 13:00 when it locked at 2pm - an hour
    early, every summer. Every human-facing date goes through services/dateFormat.js for exactly
    this reason.
    */
    const formattedLockTime = formatUkDateTime(lock_time);

    // Build fixtures list HTML with teams used indicators
    const fixturesHtml = lmsFixtureRowsHtml(fixtures, teams_used);

    // Teams used section removed - now shown inline with strikethrough in fixtures list

    // Build the make pick URL using PLAYER_FRONTEND_URL
    // Route is /game/[id]/pick where [id] is the competition_id
    const makePickUrl = `${process.env.PLAYER_FRONTEND_URL}/game/${competition_id}/pick?email_id=${email_tracking_id}`;

    // HTML email content
    const htmlContent = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>Pick Reminder - ${competition_name}</title>
        </head>
        <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f8fafc;">
          <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 0;">

            <!-- Header -->
            <div style="background-color: #1e293b; padding: 30px 20px; text-align: center;">
              <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">LMS Local <span style="color: #cbd5e1; font-size: 14px; font-weight: 400; display: inline-block;">&middot; Football competitions</span></h1>
              <p style="color: #cbd5e1; margin: 8px 0 0 0; font-size: 14px;">${competition_name}</p>
            </div>

            <!-- Main Content -->
            <div style="padding: 40px 30px;">

              <!-- Greeting -->
              <h2 style="color: #0f172a; margin: 0 0 16px 0; font-size: 20px; font-weight: 600;">Hi ${firstName(user_display_name)},</h2>

              <!-- Main Message -->
              <p style="color: #334155; font-size: 16px; margin: 0 0 24px 0; line-height: 1.5;">
                Time to make your pick for Round ${round_number}.
              </p>

              <!-- Key Info Box -->
              <div style="background: #f1f5f9; border-left: 4px solid #475569; padding: 20px; margin: 0 0 30px 0;">
                <p style="margin: 0 0 12px 0; color: #0f172a; font-size: 15px;"><strong>Deadline:</strong> ${formattedLockTime}</p>
                <p style="margin: 0; color: #475569; font-size: 14px;">Organised by ${organizer_name}</p>
              </div>

              <!-- Fixtures Section -->
              <div style="margin: 0 0 30px 0;">
                <h3 style="color: #0f172a; margin: 0 0 16px 0; font-size: 16px; font-weight: 600;">Round ${round_number} Fixtures</h3>
                <div style="border: 1px solid #e2e8f0; border-radius: 6px; overflow: hidden;">
                  ${fixturesHtml}
                </div>
              </div>

              <!-- Call to Action Button -->
              <div style="margin: 40px 0;">
                <a href="${makePickUrl}"
                   style="display: block; background-color: #475569; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px; text-align: center;">
                  Make Your Pick
                </a>
              </div>

              <!-- Sign Off -->
              <p style="color: #64748b; font-size: 14px; margin: 0; line-height: 1.5;">
                Good luck,<br>
                ${organizer_name}
              </p>

              ${buildOrganiserReplyNote(organizer_name).html}

            </div>

            ${footer.html}

          </div>
        </body>
      </html>
    `;

    // Plain text version for email clients that don't support HTML
    // Build fixtures list for plain text with used team indicators
    const fixturesText = lmsFixtureRowsText(fixtures, teams_used);

    const textContent = `
${competition_name} - Pick Reminder

Hi ${firstName(user_display_name)},

Time to make your pick for Round ${round_number}.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

DEADLINE: ${formattedLockTime}
ORGANISED BY: ${organizer_name}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

ROUND ${round_number} FIXTURES:

${fixturesText}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Make your pick here:
${makePickUrl}

Good luck,
${organizer_name}

${buildOrganiserReplyNote(organizer_name).text}

${footer.text}
    `;

    return {
      from: `LMS Local <${process.env.EMAIL_FROM}>`,
      to: [email],
      subject: pickReminderSubjectFor(competition_name, lock_time),
      html: htmlContent,
      text: textContent,
      headers: {
        'X-Entity-Ref-ID': email_tracking_id, // For webhook correlation
        /*
        List-Unsubscribe drives the mail client's own unsubscribe button, which is what Gmail
        and Yahoo have required of bulk senders since Feb 2024. The footer link serves the
        person; this serves the client. Both, not either.
        */
        ...(unsubscribe?.headers || {})
      },
      tags: [
        { name: 'email_type', value: 'pick_reminder' },
        { name: 'competition_id', value: String(competition_id) },
        { name: 'round_id', value: String(round_id) }
      ]
    };
  }
};

/**
 * Send a pick reminder.
 * @param {string} email - User's email address
 * @param {object} templateData - Email template data
 * @param {object} [options] - { testMode, testRecipient }, see deliver()
 */
const sendPickReminderEmail = async (email, templateData, options = {}) => {
  try {
    const result = await deliver(buildPickReminderEmail(email, templateData), options);
    return readSendResult(result);
  } catch (error) {
    console.error('Failed to send pick reminder email:', error);
    return {
      success: false,
      error: error.message
    };
  }
};

/**
 * Build the Join LMS welcome without sending it.
 *
 * Outline row: All | Welcome | Join LMS. Sent once, when someone first has an LMS Local account.
 *
 * One template for both audiences, which is a decision rather than a shortcut. A person registers
 * either by joining someone's competition or by creating their own, and which door they came
 * through says little about what they will do next - a player who joins a pub competition often
 * runs the next one. So the email explains the game once and offers both doors, rather than
 * branching on a signal that goes stale within a week.
 *
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/joinLms.js
 * @returns {{subject: string, html: string, text: string, from: string, headers: object, tags: object[]}}
 */
const buildJoinLmsEmail = (email, templateData) => {
  const {
    user_display_name,
    email_tracking_id,
    /*
    Built by services/joinLms.js from the recipient's own token. Absent only if the account
    somehow has no token, in which case the footer link and the headers are omitted rather than
    rendering a link that would 404.
    */
    unsubscribe
  } = templateData;

  const footer = buildEmailFooter(unsubscribe?.url || null);

  const base = process.env.PLAYER_FRONTEND_URL;
  /*
  The landing page, not /join - there is no bare /join page, only /join/[code], and linking to it
  404s. The landing page carries a sticky "Got a code?" bar at the very top which takes the code
  and forwards to /join/[code], and it works signed in or signed out, which a link out of an email
  has to.
  */
  const joinUrl = `${base}/?email_id=${email_tracking_id}`;
  const createUrl = `${base}/competition/create?email_id=${email_tracking_id}`;
  const howToPlayUrl = `${base}/help/how-to-play`;

  const htmlContent = `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Welcome to LMS Local</title>
      </head>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f8fafc;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 0;">

          <!-- Header -->
          <div style="background-color: #1e293b; padding: 30px 20px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">LMS Local <span style="color: #cbd5e1; font-size: 14px; font-weight: 400; display: inline-block;">&middot; Football competitions</span></h1>
          </div>

          <!-- Main Content -->
          <div style="padding: 40px 30px;">

            <h2 style="color: #0f172a; margin: 0 0 16px 0; font-size: 20px; font-weight: 600;">Hi ${firstName(user_display_name)},</h2>

            <p style="color: #334155; font-size: 16px; margin: 0 0 24px 0; line-height: 1.5;">
              Welcome to LMS Local. Your account is ready.
            </p>

            <!-- How the game works -->
            <div style="background: #f1f5f9; border-left: 4px solid #475569; padding: 20px; margin: 0 0 30px 0;">
              <p style="margin: 0 0 12px 0; color: #0f172a; font-size: 15px; font-weight: 600;">How Last Man Standing works</p>
              <p style="margin: 0 0 10px 0; color: #475569; font-size: 14px;">
                Each round, pick one team you think will win. Win and you go through. Draw or lose and you are out.
              </p>
              <p style="margin: 0; color: #475569; font-size: 14px;">
                The catch: you cannot pick the same team twice until you have used them all. Last one standing wins.
              </p>
            </div>

            <!-- Two doors -->
            <p style="color: #334155; font-size: 16px; margin: 0 0 20px 0; line-height: 1.5;">
              There are two ways to use LMS Local, and plenty of people do both.
            </p>

            <div style="margin: 0 0 20px 0;">
              <a href="${joinUrl}"
                 style="display: block; background-color: #475569; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px; text-align: center;">
                Join a competition
              </a>
              <p style="color: #64748b; font-size: 13px; margin: 8px 0 0 0; text-align: center;">
                Got a code from your club, pub or workplace? Enter it here.
              </p>
            </div>

            <div style="margin: 0 0 30px 0;">
              <a href="${createUrl}"
                 style="display: block; background-color: #ffffff; color: #475569; padding: 15px 32px; text-decoration: none; border: 1px solid #cbd5e1; border-radius: 6px; font-weight: 600; font-size: 16px; text-align: center;">
                Run your own competition
              </a>
              <p style="color: #64748b; font-size: 13px; margin: 8px 0 0 0; text-align: center;">
                Set one up for your regulars. Fixtures and results are handled for you.
              </p>
            </div>

            <p style="color: #64748b; font-size: 14px; margin: 0; line-height: 1.5;">
              New to the game? <a href="${howToPlayUrl}" style="color: #2563eb;">How to play</a> covers it in a couple of minutes.
            </p>

          </div>

          ${footer.html}

        </div>
      </body>
    </html>
  `;

  const textContent = `
Welcome to LMS Local

Hi ${firstName(user_display_name)},

Welcome to LMS Local. Your account is ready.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

HOW LAST MAN STANDING WORKS

Each round, pick one team you think will win. Win and you go through.
Draw or lose and you are out.

The catch: you cannot pick the same team twice until you have used them
all. Last one standing wins.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

There are two ways to use LMS Local, and plenty of people do both.

JOIN A COMPETITION
Got a code from your club, pub or workplace? Enter it here:
${joinUrl}

RUN YOUR OWN COMPETITION
Set one up for your regulars. Fixtures and results are handled for you:
${createUrl}

New to the game? How to play covers it in a couple of minutes:
${howToPlayUrl}

${footer.text}
  `;

  return {
    from: `LMS Local <${process.env.EMAIL_FROM}>`,
    to: [email],
    subject: JOIN_LMS_SUBJECT,
    html: htmlContent,
    text: textContent,
    headers: {
      'X-Entity-Ref-ID': email_tracking_id,
      ...(unsubscribe?.headers || {})
    },
    tags: [{ name: 'email_type', value: 'join_lms' }]
  };
};

/**
 * Send the Join LMS welcome.
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/joinLms.js
 * @param {object} [options] - { testMode, testRecipient }, see deliver()
 */
const sendJoinLmsEmail = async (email, templateData, options = {}) => {
  try {
    const result = await deliver(buildJoinLmsEmail(email, templateData), options);
    return readSendResult(result);
  } catch (error) {
    console.error('Failed to send join LMS email:', error);
    return {
      success: false,
      error: error.message
    };
  }
};

/**
 * Build the empty-competition nudge without sending it.
 *
 * Outline row: Organiser | Info | Empty Competition. One per competition, ever, to the organiser
 * of one that has been set up for a week with nobody in it.
 *
 * IT ASKS, IT DOES NOT INSTRUCT. The first draft named the problem ("nobody has joined"), then
 * explained how to hand out a join code - poster, group chat, read it out - and closed by pointing
 * at everything they had left to do. Every line was true and the whole thing was patronising: it
 * told a person who had already set up a competition how to invite their own friends, and framed
 * a week of quiet as a failure needing correction. Andreas's read, 2026-08-18, and he was right.
 *
 * So it asks one question instead. We do not know why it is empty - they may have gone off the
 * idea, be waiting on somebody, or be stuck on something we could fix in a sentence - and the only
 * way to find out is to ask and make replying easy. No advice, because any we gave would be a
 * guess at which of those it is.
 *
 * NO JOIN CODE, deliberately, though template_data still carries it. Putting the code back in
 * would reintroduce the how-to-recruit framing that made the first version grate. The button goes
 * to the competition, where the code already is.
 *
 * deliver() sets replyTo to EMAIL_REPLY_TO on everything we send, so "reply to this email" is
 * true rather than a friendly-sounding dead end. If that variable is ever unset, this copy has to
 * change with it.
 *
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/emptyComp.js
 * @returns {{subject: string, html: string, text: string, from: string, headers: object, tags: object[]}}
 */
const buildEmptyCompEmail = (email, templateData) => {
  const {
    user_display_name,
    competition_name,
    competition_id,
    email_tracking_id,
    unsubscribe
  } = templateData;

  const footer = buildEmailFooter(unsubscribe?.url || null);

  const base = process.env.PLAYER_FRONTEND_URL;
  const manageUrl = `${base}/game/${competition_id}?email_id=${email_tracking_id}`;

  const htmlContent = `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Still planning to run it?</title>
      </head>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f8fafc;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 0;">

          <!-- Header -->
          <div style="background-color: #1e293b; padding: 30px 20px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">LMS Local <span style="color: #cbd5e1; font-size: 14px; font-weight: 400; display: inline-block;">&middot; Football competitions</span></h1>
          </div>

          <!-- Main Content -->
          <div style="padding: 40px 30px;">

            <h2 style="color: #0f172a; margin: 0 0 16px 0; font-size: 20px; font-weight: 600;">Hi ${firstName(user_display_name)},</h2>

            <p style="color: #334155; font-size: 16px; margin: 0 0 20px 0; line-height: 1.5;">
              You set up <strong>${competition_name}</strong> a little while ago. Just checking
              whether you are still planning to run it.
            </p>

            <p style="color: #334155; font-size: 16px; margin: 0 0 28px 0; line-height: 1.5;">
              If there is anything you are stuck on, or you have a question about how any of it
              works, reply to this email. It comes to a real person and we are happy to help.
            </p>

            <div style="margin: 0;">
              <a href="${manageUrl}"
                 style="display: block; background-color: #475569; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px; text-align: center;">
                Open your competition
              </a>
            </div>

          </div>

          ${footer.html}

        </div>
      </body>
    </html>
  `;

  const textContent = `
Still planning to run ${competition_name}?

Hi ${firstName(user_display_name)},

You set up ${competition_name} a little while ago. Just checking whether
you are still planning to run it.

If there is anything you are stuck on, or you have a question about how
any of it works, reply to this email. It comes to a real person and we
are happy to help.

Open your competition:
${manageUrl}

${footer.text}
  `;

  return {
    from: `LMS Local <${process.env.EMAIL_FROM}>`,
    to: [email],
    subject: emptyCompSubjectFor(competition_name),
    html: htmlContent,
    text: textContent,
    headers: {
      'X-Entity-Ref-ID': email_tracking_id,
      ...(unsubscribe?.headers || {})
    },
    tags: [{ name: 'email_type', value: 'empty_comp' }]
  };
};

/**
 * Send the empty-competition nudge.
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/emptyComp.js
 * @param {object} [options] - { testMode, testRecipient }, see deliver()
 */
const sendEmptyCompEmail = async (email, templateData, options = {}) => {
  try {
    const result = await deliver(buildEmptyCompEmail(email, templateData), options);
    return readSendResult(result);
  } catch (error) {
    console.error('Failed to send empty competition email:', error);
    return {
      success: false,
      error: error.message
    };
  }
};

/*
"Jo", "Jo and Sam", "Jo, Sam and Alex" - names read out in a sentence, never a bare list.
*/
const joinNames = (names) => (names || []).join(', ').replace(/, ([^,]*)$/, ' and $1');

/**
 * The Matchday organiser emails - the round report and the nudge (services/organiserRound.js,
 * services/organiserNudge.js, docs/matchday.md §9.1). One builder for both: they share the "who
 * has still to predict" half and differ in the opening and in the report's summary of the last
 * round. In Matchday's words (§2), and with no guest section - Matchday has no guests (§6).
 *
 * @param {string} email - recipient
 * @param {object} templateData - game_type 'matchday', from either service
 * @param {'organiser_round'|'organiser_nudge'} emailType
 */
const buildMatchdayOrganiserEmail = (email, templateData, emailType) => {
  const {
    user_display_name,
    competition_name,
    competition_id,
    round_number,
    lock_time,
    correct_at,
    player_count,
    outstanding_count,
    players,
    last_round,
    email_tracking_id,
    unsubscribe
  } = templateData;

  const footer = buildEmailFooter(unsubscribe?.url || null);
  const manageUrl = `${process.env.PLAYER_FRONTEND_URL}/game/${competition_id}?email_id=${email_tracking_id}`;
  const deadline = formatUkDateTime(lock_time);
  const isNudge = emailType === 'organiser_nudge';
  const pts = (n) => `${n} ${n === 1 ? 'point' : 'points'}`;

  // The summary of the round before - the report only, and only once it is settled.
  let summaryHtml = '';
  let summaryText = '';
  if (!isNudge && last_round) {
    const best = last_round.best_points !== null && last_round.best_names.length
      ? `Best score: ${joinNames(last_round.best_names)}, with ${pts(last_round.best_points)}.`
      : null;
    const top = last_round.table_top || [];
    summaryHtml = `
            <h3 style="color: #0f172a; margin: 0 0 8px 0; font-size: 17px; font-weight: 600;">Round ${last_round.round_number} is settled</h3>
            ${best ? `<p style="color: #334155; font-size: 15px; margin: 0 0 12px 0;">${best}</p>` : ''}
            <div style="background: #f1f5f9; border-left: 4px solid #475569; padding: 16px 20px; margin: 0 0 30px 0;">
              ${top.map((r) => `<p style="margin: 0 0 6px 0; color: #334155; font-size: 15px;">${r.position}. ${r.display_name} — ${r.total}</p>`).join('')}
            </div>`;
    summaryText = `ROUND ${last_round.round_number} IS SETTLED
${best ? `\n${best}\n` : ''}
${top.map((r) => `  ${r.position}. ${r.display_name} - ${r.total}`).join('\n')}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

`;
  }

  const allIn = outstanding_count === 0;
  const opening = isNudge
    ? `Round ${round_number} locks ${deadline}, and ${outstanding_count} of your ${player_count} players have not made any predictions yet.`
    : allIn
      ? `Everybody has made their predictions for Round ${round_number}. Predictions close ${deadline}.`
      : `${outstanding_count} of your ${player_count} players have not made any predictions for Round ${round_number} yet. Predictions close ${deadline}.`;
  const nameLine = players.shown.length
    ? `${players.shown.join(', ')}${players.others > 0 ? `, and ${players.others} ${players.others === 1 ? 'other' : 'others'}` : ''}`
    : '';
  const chase = 'A message in your group chat is usually the quickest way to reach them.';

  const html = `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>${competition_name} — Round ${round_number}</title>
      </head>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f8fafc;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 0;">

          <div style="background-color: #1e293b; padding: 30px 20px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">LMS Local <span style="color: #cbd5e1; font-size: 14px; font-weight: 400; display: inline-block;">&middot; Football competitions</span></h1>
            <p style="color: #cbd5e1; margin: 8px 0 0 0; font-size: 14px;">${competition_name} — Round ${round_number}</p>
          </div>

          <div style="padding: 40px 30px;">

            <h2 style="color: #0f172a; margin: 0 0 16px 0; font-size: 20px; font-weight: 600;">Hi ${firstName(user_display_name)},</h2>
            ${summaryHtml}
            <h3 style="color: #0f172a; margin: 0 0 8px 0; font-size: 17px; font-weight: 600;">Round ${round_number}</h3>
            <p style="color: #334155; font-size: 15px; margin: 0 0 12px 0;">${opening}</p>
            ${nameLine ? `
            <div style="background: #fef3c7; border-left: 4px solid #d97706; padding: 16px 20px; margin: 0 0 12px 0;">
              <p style="margin: 0; color: #0f172a; font-size: 15px;">${nameLine}</p>
            </div>
            <p style="color: #64748b; font-size: 13px; margin: 0 0 12px 0;">Correct at ${correct_at}. Some may have predicted since.</p>
            <p style="color: #334155; font-size: 15px; margin: 0 0 24px 0;">${chase}</p>` : ''}

            <div style="margin: 24px 0;">
              <a href="${manageUrl}"
                 style="display: block; background-color: #475569; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px; text-align: center;">
                Open your competition
              </a>
            </div>

          </div>

          ${footer.html}

        </div>
      </body>
    </html>
  `;

  const text = `
${competition_name} - Round ${round_number}

Hi ${firstName(user_display_name)},

${summaryText}ROUND ${round_number}

${opening}
${nameLine ? `
${nameLine}

Correct at ${correct_at}. Some may have predicted since.

${chase}
` : ''}
Open your competition:
${manageUrl}

${footer.text}
  `;

  return {
    from: `LMS Local <${process.env.EMAIL_FROM}>`,
    to: [email],
    subject: (isNudge ? organiserNudgeSubjectForData : organiserRoundSubjectForData)(templateData),
    html,
    text,
    headers: {
      'X-Entity-Ref-ID': email_tracking_id,
      ...(unsubscribe?.headers || {})
    },
    tags: [
      { name: 'email_type', value: emailType },
      { name: 'competition_id', value: String(competition_id) }
    ]
  };
};

/**
 * The "cannot pick this round" section of both LMS organiser emails (2026-12-13).
 *
 * On a short round - a cup weekend - a player whose unused teams are all sitting it out has
 * nothing to pick, and it is a missed pick (docs/allowed-teams.md §6). They are not in the
 * still-to-pick lists, so without this they would simply vanish from the email and the organiser
 * would wonder where they went. Last, and quiet: it is information, not a job.
 *
 * Template data queued before this existed has no cannot_pick, which renders as nothing.
 *
 * @param {{count: number, shown: string[], others: number}|undefined} section
 * @returns {{html: string, text: string}}
 */
const cannotPickSection = (section) => {
  if (!section || !section.count) return { html: '', text: '' };

  const names = section.others > 0
    ? `${section.shown.join(', ')} and ${section.others} ${section.others === 1 ? 'other' : 'others'}`
    : section.shown.join(', ');
  const heading = `${section.count} ${section.count === 1 ? 'player' : 'players'} cannot pick this round`;
  const note = 'None of the teams they have left are playing, so it counts as a missed pick. Nothing to chase.';

  return {
    html: `
            <div style="margin: 0 0 28px 0; padding: 20px; border: 1px solid #e2e8f0; border-radius: 6px;">
              <p style="color: #0f172a; font-size: 16px; font-weight: 600; margin: 0 0 8px 0;">
                ${heading}
              </p>
              <p style="color: #334155; font-size: 15px; margin: 0 0 8px 0; line-height: 1.5;">
                ${names}
              </p>
              <p style="color: #64748b; font-size: 14px; margin: 0; line-height: 1.5;">
                ${note}
              </p>
            </div>`,
    text: `
${heading}:
${names}
${note}
`
  };
};

/**
 * Build the organiser nudge without sending it.
 *
 * Outline row: Organiser | Game | Organiser nudge. A round locks within three hours and too many
 * of this competition's players have not picked. Eligibility and the two thresholds live in
 * services/organiserNudge.js.
 *
 * TWO SECTIONS, GUESTS FIRST, and the order is the point of the email rather than a layout
 * choice. A guest has no login, so their pick is a job in the organiser's own dashboard - only
 * they can do it, it takes a minute, and it is certain to work. Chasing real players is slow,
 * happens off-platform and may come to nothing. Putting the certain, quick, exclusive action
 * first is what stops the email reading as a list of other people's failures.
 *
 * Either section is omitted when empty. A competition with only guests outstanding gets an email
 * that is purely a to-do list, which is correct - it is still the only warning anyone gets.
 *
 * THE "CORRECT AT" LINE IS NOT DECORATION. The number moves while the email is in flight: on the
 * afternoon this was written, fourteen players picked in the ninety minutes after the morning
 * reminder went out. An organiser who reads a bare count, chases a name off it and is told "I did
 * that an hour ago" stops trusting the email. Stamping the time makes the staleness ours to own
 * rather than theirs to discover.
 *
 * @param {string} email - recipient (the organiser)
 * @param {object} templateData - as built by services/organiserNudge.js
 * @returns {{subject: string, html: string, text: string, from: string, headers: object, tags: object[]}}
 */
const buildOrganiserNudgeEmail = (email, templateData) => {
  // Branch once, at the top (docs/matchday.md §3.2). Everything below is LMS, unchanged.
  if (templateData.game_type === 'matchday') {
    return buildMatchdayOrganiserEmail(email, templateData, 'organiser_nudge');
  }
  const {
    user_display_name,
    competition_id,
    competition_name,
    lock_time,
    correct_at,
    player_count,
    outstanding_count,
    guests,
    players,
    cannot_pick,
    email_tracking_id,
    unsubscribe
  } = templateData;

  const footer = buildEmailFooter(unsubscribe?.url || null);
  const cannotPick = cannotPickSection(cannot_pick);

  const base = process.env.PLAYER_FRONTEND_URL;
  // The round screen, which is where admin-set-pick is driven from - so the guest section's
  // button lands on the thing it is asking them to do rather than on a dashboard.
  const roundUrl = `${base}/game/${competition_id}/round?email_id=${email_tracking_id}`;

  const nameLine = (section) =>
    section.others > 0
      ? `${section.shown.join(', ')} and ${section.others} ${section.others === 1 ? 'other' : 'others'}`
      : section.shown.join(', ');

  const guestHtml = guests.count === 0 ? '' : `
            <div style="margin: 0 0 28px 0; padding: 20px; background-color: #fef3c7; border-radius: 6px;">
              <p style="color: #0f172a; font-size: 16px; font-weight: 600; margin: 0 0 8px 0;">
                ${guests.count} guest ${guests.count === 1 ? 'pick' : 'picks'} still to enter — only you can do these
              </p>
              <p style="color: #334155; font-size: 15px; margin: 0; line-height: 1.5;">
                ${nameLine(guests)}
              </p>
            </div>`;

  const playerHtml = players.count === 0 ? '' : `
            <div style="margin: 0 0 28px 0; padding: 20px; background-color: #f1f5f9; border-radius: 6px;">
              <p style="color: #0f172a; font-size: 16px; font-weight: 600; margin: 0 0 8px 0;">
                ${players.count} ${players.count === 1 ? 'player has' : 'players have'} not picked — worth a nudge
              </p>
              <p style="color: #334155; font-size: 15px; margin: 0; line-height: 1.5;">
                ${nameLine(players)}
              </p>
            </div>`;

  const htmlContent = `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Still to pick</title>
      </head>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f8fafc;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 0;">

          <!-- Header -->
          <div style="background-color: #1e293b; padding: 30px 20px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">LMS Local <span style="color: #cbd5e1; font-size: 14px; font-weight: 400; display: inline-block;">&middot; Football competitions</span></h1>
          </div>

          <!-- Main Content -->
          <div style="padding: 40px 30px;">

            <h2 style="color: #0f172a; margin: 0 0 16px 0; font-size: 20px; font-weight: 600;">Hi ${firstName(user_display_name)},</h2>

            <p style="color: #334155; font-size: 16px; margin: 0 0 24px 0; line-height: 1.5;">
              <strong>${competition_name}</strong> locks at ${formatUkDateTime(lock_time)}, and
              ${outstanding_count} of your ${player_count} players still have to pick.
            </p>

            ${guestHtml}
            ${playerHtml}
            ${cannotPick.html}

            <div style="margin: 0 0 24px 0;">
              <a href="${roundUrl}"
                 style="display: block; background-color: #475569; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px; text-align: center;">
                Open the round
              </a>
            </div>

            <p style="color: #64748b; font-size: 14px; margin: 0; line-height: 1.5;">
              Correct at ${correct_at}. Some may have picked since — the app has the live list.
            </p>

          </div>

          ${footer.html}

        </div>
      </body>
    </html>
  `;

  const guestText = guests.count === 0 ? '' : `
${guests.count} guest ${guests.count === 1 ? 'pick' : 'picks'} still to enter - only you can do these:
${nameLine(guests)}
`;

  const playerText = players.count === 0 ? '' : `
${players.count} ${players.count === 1 ? 'player has' : 'players have'} not picked - worth a nudge:
${nameLine(players)}
`;

  const textContent = `
${organiserNudgeSubjectFor(outstanding_count, lock_time, competition_name)}

Hi ${firstName(user_display_name)},

${competition_name} locks at ${formatUkDateTime(lock_time)}, and ${outstanding_count} of
your ${player_count} players still have to pick.
${guestText}${playerText}${cannotPick.text}
Open the round:
${roundUrl}

Correct at ${correct_at}. Some may have picked since - the app has the live list.

${footer.text}
  `;

  return {
    from: `LMS Local <${process.env.EMAIL_FROM}>`,
    to: [email],
    subject: organiserNudgeSubjectFor(outstanding_count, lock_time, competition_name),
    html: htmlContent,
    text: textContent,
    headers: {
      'X-Entity-Ref-ID': email_tracking_id,
      ...(unsubscribe?.headers || {})
    },
    tags: [{ name: 'email_type', value: 'organiser_nudge' }]
  };
};

/**
 * Send the organiser nudge.
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/organiserNudge.js
 * @param {object} [options] - { testMode, testRecipient }, see deliver()
 */
const sendOrganiserNudgeEmail = async (email, templateData, options = {}) => {
  try {
    const result = await deliver(buildOrganiserNudgeEmail(email, templateData), options);
    return readSendResult(result);
  } catch (error) {
    console.error('Failed to send organiser nudge email:', error);
    return {
      success: false,
      error: error.message
    };
  }
};

/**
 * Build the organiser round report without sending it.
 *
 * Outline row: Organiser | Game | Organiser round report. One email per competition per round, to
 * the organiser: how the last round went, then who has still to pick in the open one. Eligibility
 * and the reasoning behind both halves live in services/organiserRound.js.
 *
 * IT IS WRITTEN TO BE FORWARDED, and that is the difference between this and every other template
 * here. The other organiser emails ask them to go and do something in the app; the summary half of
 * this one is a paragraph they can paste into a WhatsApp group as it stands. So it is
 * competition-wide throughout - no "your team", no "you are still in" - even though the organiser
 * is almost always playing too. Their own result is in the app, and mixing it in would spoil the
 * one block that travels.
 *
 * THE SUMMARY LEADS AND THE CHASE FOLLOWS, which is the opposite order to buildOrganiserNudgeEmail
 * above. That email is a last call three hours out, so it opens with the job. This one arrives a
 * day ahead as the week's report, and the deadline is already carried by the subject line - so
 * nothing urgent is lost by opening with the news, and the news is what gets it read.
 *
 * THE ALL-PICKED CASE IS A REAL BRANCH, not an empty section. "0 still to pick" as a heading over
 * nothing reads as a broken email; a competition where everybody is in is worth one line saying so
 * and no button.
 *
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/organiserRound.js
 * @returns {{subject: string, html: string, text: string, from: string, headers: object, tags: object[]}}
 */
const buildOrganiserRoundEmail = (email, templateData) => {
  // Branch once, at the top (docs/matchday.md §3.2). Everything below is LMS, unchanged.
  if (templateData.game_type === 'matchday') {
    return buildMatchdayOrganiserEmail(email, templateData, 'organiser_round');
  }
  const {
    user_display_name,
    competition_id,
    competition_name,
    round_number,
    lock_time,
    correct_at,
    player_count,
    outstanding_count,
    guests,
    players,
    cannot_pick,
    last_round,
    email_tracking_id,
    unsubscribe
  } = templateData;

  const footer = buildEmailFooter(unsubscribe?.url || null);
  const cannotPick = cannotPickSection(cannot_pick);

  const base = process.env.PLAYER_FRONTEND_URL;
  // The round screen, which is where admin-set-pick is driven from - so the guest section's button
  // lands on the thing it is asking them to do rather than on a dashboard.
  const roundUrl = `${base}/game/${competition_id}/round?email_id=${email_tracking_id}`;

  const nameLine = (section) =>
    section.others > 0
      ? `${section.shown.join(', ')} and ${section.others} ${section.others === 1 ? 'other' : 'others'}`
      : section.shown.join(', ');

  /*
  The tail of a summary line: the names, joined onto the count in a way that stays honest about
  whether they are all of them. The count is always exact and the names are capped at
  SAMPLE_SIZE, so "3 are out - Hal, Ines, Jo" and "12 still in, including Amy, Barry ..." are
  two different sentences and the template must not print the first when it means the second.

  Empty when there are no names at all, which is the zero case and also the guard against
  string_agg returning null.
  */
  const namesTail = (count, sample) => {
    if (!sample) return '.';
    return count > organiserRoundSampleSize ? `, including ${sample}.` : ` — ${sample}.`;
  };

  const outCount = last_round ? last_round.out_count : 0;
  /*
  player_count, not a survivors count of its own: the people still in after the last round and the
  people in the open round are the same set, because nothing eliminates anybody between a round
  being processed and the next one locking. services/organiserRound.js has the full note.
  */
  const survivorCount = player_count;

  // "0 players are out" is arithmetic; "nobody went out" is the news. A round where everybody
  // survived is worth saying plainly, and it happens whenever the round is a full slate of wins.
  const outLine = outCount === 0
    ? 'Nobody went out this round.'
    : `<strong>${outCount} ${outCount === 1 ? 'player is' : 'players are'} out</strong>${namesTail(outCount, last_round.out_sample)}`;

  const summaryHtml = !last_round ? '' : `
            <div style="margin: 0 0 28px 0; padding: 20px; background-color: #f1f5f9; border-radius: 6px;">
              <p style="color: #0f172a; font-size: 16px; font-weight: 600; margin: 0 0 12px 0;">
                Round ${last_round.round_number} is settled
              </p>
              <p style="color: #334155; font-size: 15px; margin: 0 0 8px 0; line-height: 1.5;">
                ${outLine}
              </p>
              <p style="color: #334155; font-size: 15px; margin: 0; line-height: 1.5;">
                <strong>${survivorCount} still in</strong>${namesTail(survivorCount, last_round.survivors_sample)}
              </p>
            </div>`;

  const guestHtml = guests.count === 0 ? '' : `
            <div style="margin: 0 0 28px 0; padding: 20px; background-color: #fef3c7; border-radius: 6px;">
              <p style="color: #0f172a; font-size: 16px; font-weight: 600; margin: 0 0 8px 0;">
                ${guests.count} guest ${guests.count === 1 ? 'pick' : 'picks'} still to enter — only you can do these
              </p>
              <p style="color: #334155; font-size: 15px; margin: 0; line-height: 1.5;">
                ${nameLine(guests)}
              </p>
            </div>`;

  const playerHtml = players.count === 0 ? '' : `
            <div style="margin: 0 0 28px 0; padding: 20px; background-color: #f1f5f9; border-radius: 6px;">
              <p style="color: #0f172a; font-size: 16px; font-weight: 600; margin: 0 0 8px 0;">
                ${players.count} ${players.count === 1 ? 'player has' : 'players have'} not picked — worth a nudge
              </p>
              <p style="color: #334155; font-size: 15px; margin: 0; line-height: 1.5;">
                ${nameLine(players)}
              </p>
            </div>`;

  // "All 20 are in" is not true when some of the 20 cannot pick, so that case says who can.
  const allPickedLine = cannotPick.html
    ? `Everyone who can pick is in for round ${round_number} — nothing to chase.`
    : `All ${player_count} ${player_count === 1 ? 'player is' : 'players are'} in for round ${round_number} — nothing to chase.`;

  const allPickedHtml = `
            <div style="margin: 0 0 28px 0; padding: 20px; background-color: #ecfdf5; border-radius: 6px;">
              <p style="color: #0f172a; font-size: 16px; font-weight: 600; margin: 0;">
                ${allPickedLine}
              </p>
            </div>`;

  const pickHtml = (outstanding_count === 0 ? allPickedHtml : `${guestHtml}${playerHtml}`) + cannotPick.html;

  // No button when there is nothing to do. The link is the way to enter guest picks and see the
  // live list; with everybody in, it would be an instruction to go and look at a finished job.
  const buttonHtml = outstanding_count === 0 ? '' : `
            <div style="margin: 0 0 24px 0;">
              <a href="${roundUrl}"
                 style="display: block; background-color: #475569; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px; text-align: center;">
                Open the round
              </a>
            </div>`;

  const correctAtHtml = outstanding_count === 0 ? '' : `
            <p style="color: #64748b; font-size: 14px; margin: 0; line-height: 1.5;">
              Correct at ${correct_at}. Some may have picked since — the app has the live list.
            </p>`;

  const htmlContent = `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Round ${round_number} — ${competition_name}</title>
      </head>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f8fafc;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 0;">

          <!-- Header -->
          <div style="background-color: #1e293b; padding: 30px 20px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">LMS Local <span style="color: #cbd5e1; font-size: 14px; font-weight: 400; display: inline-block;">&middot; Football competitions</span></h1>
          </div>

          <!-- Main Content -->
          <div style="padding: 40px 30px;">

            <h2 style="color: #0f172a; margin: 0 0 16px 0; font-size: 20px; font-weight: 600;">Hi ${firstName(user_display_name)},</h2>

            <p style="color: #334155; font-size: 16px; margin: 0 0 24px 0; line-height: 1.5;">
              Where <strong>${competition_name}</strong> stands, and what is left to do before
              round ${round_number} locks at ${formatUkDateTime(lock_time)}.
            </p>

            ${summaryHtml}
            ${pickHtml}
            ${buttonHtml}
            ${correctAtHtml}

          </div>

          ${footer.html}

        </div>
      </body>
    </html>
  `;

  const summaryText = !last_round ? '' : `
Round ${last_round.round_number} is settled.
${outCount === 0 ? 'Nobody went out this round.' : `${outCount} ${outCount === 1 ? 'player is' : 'players are'} out${namesTail(outCount, last_round.out_sample)}`}
${survivorCount} still in${namesTail(survivorCount, last_round.survivors_sample)}
`;

  const guestText = guests.count === 0 ? '' : `
${guests.count} guest ${guests.count === 1 ? 'pick' : 'picks'} still to enter - only you can do these:
${nameLine(guests)}
`;

  const playerText = players.count === 0 ? '' : `
${players.count} ${players.count === 1 ? 'player has' : 'players have'} not picked - worth a nudge:
${nameLine(players)}
`;

  const pickText = outstanding_count === 0
    ? `
${allPickedLine.replace(' — ', ' - ')}
${cannotPick.text}`
    : `${guestText}${playerText}${cannotPick.text}
Open the round:
${roundUrl}

Correct at ${correct_at}. Some may have picked since - the app has the live list.
`;

  const textContent = `
${organiserRoundSubjectFor(outstanding_count, lock_time, competition_name)}

Hi ${firstName(user_display_name)},

Where ${competition_name} stands, and what is left to do before round ${round_number}
locks at ${formatUkDateTime(lock_time)}.
${summaryText}${pickText}
${footer.text}
  `;

  return {
    from: `LMS Local <${process.env.EMAIL_FROM}>`,
    to: [email],
    subject: organiserRoundSubjectFor(outstanding_count, lock_time, competition_name),
    html: htmlContent,
    text: textContent,
    headers: {
      'X-Entity-Ref-ID': email_tracking_id,
      ...(unsubscribe?.headers || {})
    },
    tags: [{ name: 'email_type', value: 'organiser_round' }]
  };
};

/**
 * Send the organiser round report.
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/organiserRound.js
 * @param {object} [options] - { testMode, testRecipient }, see deliver()
 */
const sendOrganiserRoundEmail = async (email, templateData, options = {}) => {
  try {
    const result = await deliver(buildOrganiserRoundEmail(email, templateData), options);
    return readSendResult(result);
  } catch (error) {
    console.error('Failed to send organiser round report email:', error);
    return {
      success: false,
      error: error.message
    };
  }
};

/**
 * Build the join-blocked email without sending it.
 *
 * Outline row: Organiser | Info | Join Blocked. A real player tried to join and was turned away
 * because the organiser is at the free limit with no credits. Eligibility, and the four rules
 * stopping this being sent repeatedly, live in services/joinBlocked.js.
 *
 * IT LEADS WITH THE DEMAND, NOT THE BILL. The event is that somebody wanted into their
 * competition - that is good news about a thing they built, and it happens to cost a credit to
 * act on. Opening with the balance would make it a dunning letter about a product they are using
 * successfully.
 *
 * NO NUMBER IS PRESENTED AS EXACT. services/joinBlock.js collapses repeat attempts inside ten
 * minutes and never sees anyone who heard "it's full" from a friend and did not open the link, so
 * the count is a floor. "At least" is doing real work in that sentence, not hedging.
 *
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/joinBlocked.js
 * @returns {{subject: string, html: string, text: string, from: string, headers: object, tags: object[]}}
 */
const buildJoinBlockedEmail = (email, templateData) => {
  const {
    user_display_name,
    competition_name,
    competition_id,
    total_blocks,
    blocked_competition_count,
    place_usage,
    email_tracking_id,
    unsubscribe
  } = templateData;

  const footer = buildEmailFooter(unsubscribe?.url || null);

  /*
  Where their credits actually are. Carried inline by services/joinBlocked.js because this email
  is for the organiser who does not open the dashboard, and a breakdown behind a link is one they
  will not see. Guarded because older queued rows predate the field - a backlog drained after this
  ships must still render.
  */
  const usage = Array.isArray(place_usage) ? place_usage : [];
  const usageRowsHtml = usage.map(row => `
              <tr>
                <td style="padding: 6px 0; color: #334155; font-size: 15px;">
                  ${row.name}${row.status_label ? ` <span style="color: #94a3b8;">${row.status_label}</span>` : ''}
                </td>
                <td style="padding: 6px 0; color: #334155; font-size: 15px; text-align: right; white-space: nowrap;">
                  ${row.places}
                </td>
              </tr>`).join('');

  const usageHtml = usage.length === 0 ? '' : `
            <p style="color: #334155; font-size: 16px; margin: 0 0 12px 0; line-height: 1.5;">
              Each player holds one credit for as long as their competition exists &mdash;
              including competitions that have finished. Yours are here:
            </p>

            <table style="width: 100%; border-collapse: collapse; margin: 0 0 24px 0;">
              ${usageRowsHtml}
            </table>`;

  const usageTextRows = usage
    .map(row => `  ${row.name}${row.status_label ? ` (${row.status_label})` : ''} - ${row.places}`)
    .join('\n');

  const usageText = usage.length === 0 ? '' : `
Each player holds one credit for as long as their competition exists -
including competitions that have finished. Yours are here:

${usageTextRows}
`;

  const base = process.env.PLAYER_FRONTEND_URL;
  const creditsUrl = `${base}/billing?email_id=${email_tracking_id}`;

  const total = Number(total_blocks) || 1;
  const one = total === 1;

  // Which competition, in words. Naming one is stronger than a total, but naming one when three
  // are affected would understate it - the same branch the dashboard headline makes.
  const where = Number(blocked_competition_count) > 1
    ? `your competitions, including <strong>${competition_name}</strong>,`
    : `<strong>${competition_name}</strong>`;
  const whereText = Number(blocked_competition_count) > 1
    ? `your competitions, including ${competition_name},`
    : competition_name;

  const whoHtml = one ? 'Somebody' : `At least ${total} people`;
  const verb = one ? 'was' : 'were';

  const htmlContent = `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Somebody tried to join</title>
      </head>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f8fafc;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 0;">

          <!-- Header -->
          <div style="background-color: #1e293b; padding: 30px 20px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">LMS Local <span style="color: #cbd5e1; font-size: 14px; font-weight: 400; display: inline-block;">&middot; Football competitions</span></h1>
            <p style="color: #cbd5e1; margin: 8px 0 0 0; font-size: 14px;">${competition_name}</p>
          </div>

          <!-- Main Content -->
          <div style="padding: 40px 30px;">

            <h2 style="color: #0f172a; margin: 0 0 16px 0; font-size: 20px; font-weight: 600;">Hi ${firstName(user_display_name)},</h2>

            <p style="color: #334155; font-size: 16px; margin: 0 0 20px 0; line-height: 1.5;">
              ${whoHtml} tried to join ${where} in the last few days and ${verb} turned away. You
              are at your free player limit with no credits left, so the door is shut.
            </p>

            <p style="color: #334155; font-size: 16px; margin: 0 0 20px 0; line-height: 1.5;">
              Add credits and it opens again straight away. Nothing else changes and nobody needs
              a new link &mdash; the same join code that turned them away starts working.
            </p>

            ${usageHtml}

            <p style="color: #64748b; font-size: 14px; margin: 0 0 28px 0; line-height: 1.5;">
              If you would rather leave it there, you can. Your competition carries on exactly as
              it is with the players already in it.
            </p>

            <div style="margin: 0;">
              <a href="${creditsUrl}"
                 style="display: block; background-color: #475569; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px; text-align: center;">
                Add credits
              </a>
            </div>

          </div>

          ${footer.html}

        </div>
      </body>
    </html>
  `;

  const subject = joinBlockedSubjectFor(total_blocks, competition_name, blocked_competition_count);

  const textContent = `
${subject}

Hi ${firstName(user_display_name)},

${one ? 'Somebody' : `At least ${total} people`} tried to join ${whereText} in the last few days
and ${verb} turned away. You are at your free player limit with no credits
left, so the door is shut.

Add credits and it opens again straight away. Nothing else changes and
nobody needs a new link - the same join code that turned them away starts
working.
${usageText}
If you would rather leave it there, you can. Your competition carries on
exactly as it is with the players already in it.

Add credits:
${creditsUrl}

${footer.text}
  `;

  return {
    from: `LMS Local <${process.env.EMAIL_FROM}>`,
    to: [email],
    subject,
    html: htmlContent,
    text: textContent,
    headers: {
      'X-Entity-Ref-ID': email_tracking_id,
      ...(unsubscribe?.headers || {})
    },
    tags: [
      { name: 'email_type', value: 'join_blocked' },
      { name: 'competition_id', value: String(competition_id) }
    ]
  };
};

/**
 * Send the join-blocked email.
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/joinBlocked.js
 * @param {object} [options] - { testMode, testRecipient }, see deliver()
 */
const sendJoinBlockedEmail = async (email, templateData, options = {}) => {
  try {
    const result = await deliver(buildJoinBlockedEmail(email, templateData), options);
    return readSendResult(result);
  } catch (error) {
    console.error('Failed to send join blocked email:', error);
    return {
      success: false,
      error: error.message
    };
  }
};

/**
 * Build the Created Comp email without sending it.
 *
 * Outline row: Organiser | Welcome | Created Comp. One per competition, to whoever set it up.
 *
 * The organiser saw a confirmation on screen seconds ago, so this is not that. It is the thing
 * they forward: the code and the join link, big enough to read out loud in a pub.
 *
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/createdComp.js
 * @returns {{subject: string, html: string, text: string, from: string, headers: object, tags: object[]}}
 */
const buildCreatedCompEmail = (email, templateData) => {
  const {
    user_display_name,
    competition_name,
    competition_id,
    invite_code,
    fixture_service,
    starts_at,
    email_tracking_id,
    unsubscribe
  } = templateData;

  const footer = buildEmailFooter(unsubscribe?.url || null);

  // The one game-specific phrase in this email (docs/matchday.md §2). Absent game_type is LMS.
  const firstChoice = templateData.game_type === 'matchday' ? 'their predictions' : 'their pick';

  const base = process.env.PLAYER_FRONTEND_URL;
  const joinUrl = `${base}/join/${invite_code}`;
  const manageUrl = `${base}/game/${competition_id}?email_id=${email_tracking_id}`;

  /*
  Three shapes, and which one applies is decided by whether round 1 exists yet - see
  docs/competition-start.md.

  1. Round 1 exists (the normal case now): lead with the date. The organiser picked it minutes
     ago on the create screen, and this is the copy of it they can find a week later. It carries
     the join deadline because that is the same moment and nothing else tells them.
  2. Fixture service, no round: the old copy. Still correct for a competition waiting on Ready.
  3. Organiser-managed, no round: nothing. No button to press and no date to give.
  */
  const startsHtml = starts_at ? `
            <div style="background: #f1f5f9; border-left: 4px solid #475569; padding: 20px; margin: 0 0 30px 0;">
              <p style="margin: 0 0 8px 0; color: #0f172a; font-size: 15px; font-weight: 600;">Round 1 kicks off ${formatUkDateTime(starts_at)}</p>
              <p style="margin: 0; color: #475569; font-size: 14px;">
                Your first round is already set up, so anyone who joins can make ${firstChoice} straight away.
                <strong>Players can join right up to kick-off</strong> - after that the competition is closed
                and everyone plays the same rounds.
              </p>
            </div>
  ` : fixture_service ? `
            <div style="background: #f1f5f9; border-left: 4px solid #475569; padding: 20px; margin: 0 0 30px 0;">
              <p style="margin: 0 0 8px 0; color: #0f172a; font-size: 15px; font-weight: 600;">One more step, when you are ready</p>
              <p style="margin: 0; color: #475569; font-size: 14px;">
                Once you have players in, open your competition and press <strong>Ready</strong>. That is what starts
                round one - we will not send fixtures until you say so, however long that takes.
              </p>
            </div>
  ` : '';

  const startsText = starts_at ? `
ROUND 1 KICKS OFF ${formatUkDateTime(starts_at).toUpperCase()}

Your first round is already set up, so anyone who joins can make ${firstChoice}
straight away. Players can join right up to kick-off - after that the
competition is closed and everyone plays the same rounds.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
` : fixture_service ? `
ONE MORE STEP, WHEN YOU ARE READY

Once you have players in, open your competition and press Ready. That is what
starts round one - we will not send fixtures until you say so, however long
that takes.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
` : '';

  const htmlContent = `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>${competition_name} is ready to share</title>
      </head>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f8fafc;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 0;">

          <!-- Header -->
          <div style="background-color: #1e293b; padding: 30px 20px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">LMS Local <span style="color: #cbd5e1; font-size: 14px; font-weight: 400; display: inline-block;">&middot; Football competitions</span></h1>
            <p style="color: #cbd5e1; margin: 8px 0 0 0; font-size: 14px;">${competition_name}</p>
          </div>

          <!-- Main Content -->
          <div style="padding: 40px 30px;">

            <h2 style="color: #0f172a; margin: 0 0 16px 0; font-size: 20px; font-weight: 600;">Hi ${firstName(user_display_name)},</h2>

            <p style="color: #334155; font-size: 16px; margin: 0 0 24px 0; line-height: 1.5;">
              <strong>${competition_name}</strong> is set up. All it needs now is players.
            </p>

            <!-- The code, which is the point of this email -->
            <div style="border: 1px solid #e2e8f0; border-radius: 6px; padding: 24px; margin: 0 0 24px 0; text-align: center;">
              <p style="margin: 0 0 10px 0; color: #64748b; font-size: 13px; text-transform: uppercase; letter-spacing: 1px;">Your competition code</p>
              <p style="margin: 0 0 18px 0; color: #0f172a; font-size: 32px; font-weight: 700; letter-spacing: 3px;">${invite_code}</p>
              <p style="margin: 0; color: #475569; font-size: 14px;">
                Or send them this link:<br>
                <a href="${joinUrl}" style="color: #2563eb; word-break: break-all;">${joinUrl}</a>
              </p>
            </div>

            <p style="color: #334155; font-size: 15px; margin: 0 0 30px 0; line-height: 1.5;">
              Forward this email, put the code behind the bar, or post the link in your group chat. Anyone with
              it can join - they do not need anything from you first.
            </p>

            ${startsHtml}

            <!-- Call to Action Button -->
            <div style="margin: 0 0 30px 0;">
              <a href="${manageUrl}"
                 style="display: block; background-color: #475569; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px; text-align: center;">
                Manage your competition
              </a>
            </div>

          </div>

          ${footer.html}

        </div>
      </body>
    </html>
  `;

  const textContent = `
${competition_name} is ready to share

Hi ${firstName(user_display_name)},

${competition_name} is set up. All it needs now is players.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

YOUR COMPETITION CODE: ${invite_code}

Or send them this link:
${joinUrl}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Forward this email, put the code behind the bar, or post the link in your
group chat. Anyone with it can join - they do not need anything from you
first.
${startsText}
Manage your competition:
${manageUrl}

${footer.text}
  `;

  return {
    from: `LMS Local <${process.env.EMAIL_FROM}>`,
    to: [email],
    subject: createdCompSubjectFor(competition_name),
    html: htmlContent,
    text: textContent,
    headers: {
      'X-Entity-Ref-ID': email_tracking_id,
      ...(unsubscribe?.headers || {})
    },
    tags: [
      { name: 'email_type', value: 'created_comp' },
      { name: 'competition_id', value: String(competition_id) }
    ]
  };
};

/**
 * Send the Created Comp email.
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/createdComp.js
 * @param {object} [options] - { testMode, testRecipient }, see deliver()
 */
const sendCreatedCompEmail = async (email, templateData, options = {}) => {
  try {
    const result = await deliver(buildCreatedCompEmail(email, templateData), options);
    return readSendResult(result);
  } catch (error) {
    console.error('Failed to send created comp email:', error);
    return {
      success: false,
      error: error.message
    };
  }
};

/**
 * Build the Share reminder without sending it.
 *
 * Outline row: Organiser | Game | Share reminder. Goes to an organiser whose round 1 is about to
 * lock - which is also when joining closes, and that is the fact the whole email exists to carry.
 *
 * The copy branches on how many players are in, because the two situations want different things
 * said: a competition with nobody in it is about to start empty, and one with a dozen is simply
 * closing its doors.
 *
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/shareReminder.js
 */
const buildShareReminderEmail = (email, templateData) => {
  const {
    user_display_name,
    competition_name,
    competition_id,
    invite_code,
    starts_at,
    player_count,
    email_tracking_id,
    unsubscribe
  } = templateData;

  const footer = buildEmailFooter(unsubscribe?.url || null);

  const base = process.env.PLAYER_FRONTEND_URL;
  const joinUrl = `${base}/join/${invite_code}`;
  const manageUrl = `${base}/game/${competition_id}?email_id=${email_tracking_id}`;
  const deadline = formatUkDateTime(starts_at);

  /*
  Two players is the boundary, not one: the organiser's own playing row counts in player_count, so
  a competition with only them in it reads as 1 and is still empty in every sense that matters.
  */
  const empty = player_count < 2;

  const headline = empty
    ? 'Nobody has joined yet'
    : `${player_count} ${player_count === 1 ? 'player is' : 'players are'} in so far`;

  const body = empty
    ? `Your competition starts ${deadline} whether anyone has joined or not. Now is the moment to get your link out.`
    : `Anyone who has not joined by ${deadline} misses this competition - everyone has to start together, so the doors close when round 1 does.`;

  const htmlContent = `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>${competition_name} starts soon</title>
      </head>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f8fafc;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 0;">

          <div style="background-color: #1e293b; padding: 30px 20px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">LMS Local <span style="color: #cbd5e1; font-size: 14px; font-weight: 400; display: inline-block;">&middot; Football competitions</span></h1>
            <p style="color: #cbd5e1; margin: 8px 0 0 0; font-size: 14px;">${competition_name}</p>
          </div>

          <div style="padding: 40px 30px;">

            <h2 style="color: #0f172a; margin: 0 0 16px 0; font-size: 20px; font-weight: 600;">Hi ${firstName(user_display_name)},</h2>

            <div style="background: #f1f5f9; border-left: 4px solid #475569; padding: 20px; margin: 0 0 24px 0;">
              <p style="margin: 0 0 8px 0; color: #0f172a; font-size: 15px; font-weight: 600;">Round 1 kicks off ${deadline}</p>
              <p style="margin: 0; color: #475569; font-size: 14px;">${headline}. ${body}</p>
            </div>

            <div style="border: 1px solid #e2e8f0; border-radius: 6px; padding: 24px; margin: 0 0 24px 0; text-align: center;">
              <p style="margin: 0 0 10px 0; color: #64748b; font-size: 13px; text-transform: uppercase; letter-spacing: 1px;">Your competition code</p>
              <p style="margin: 0 0 18px 0; color: #0f172a; font-size: 32px; font-weight: 700; letter-spacing: 3px;">${invite_code}</p>
              <p style="margin: 0; color: #475569; font-size: 14px;">
                Or send them this link:<br>
                <a href="${joinUrl}" style="color: #2563eb; word-break: break-all;">${joinUrl}</a>
              </p>
            </div>

            <div style="margin: 0 0 30px 0;">
              <a href="${manageUrl}"
                 style="display: block; background-color: #475569; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px; text-align: center;">
                Open your competition
              </a>
            </div>

          </div>

          ${footer.html}

        </div>
      </body>
    </html>
  `;

  const textContent = `
${competition_name} starts soon

Hi ${firstName(user_display_name)},

ROUND 1 KICKS OFF ${deadline.toUpperCase()}

${headline}. ${body}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

YOUR COMPETITION CODE: ${invite_code}

Or send them this link:
${joinUrl}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Open your competition:
${manageUrl}

${footer.text}
  `;

  return {
    from: `LMS Local <${process.env.EMAIL_FROM}>`,
    to: [email],
    subject: shareReminderSubjectFor(competition_name),
    html: htmlContent,
    text: textContent,
    headers: {
      'X-Entity-Ref-ID': email_tracking_id,
      ...(unsubscribe?.headers || {})
    },
    tags: [
      { name: 'email_type', value: 'share_reminder' },
      { name: 'competition_id', value: String(competition_id) }
    ]
  };
};

/**
 * Send the Share reminder.
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/shareReminder.js
 * @param {object} [options] - { testMode, testRecipient }, see deliver()
 */
const sendShareReminderEmail = async (email, templateData, options = {}) => {
  try {
    const result = await deliver(buildShareReminderEmail(email, templateData), options);
    return readSendResult(result);
  } catch (error) {
    console.error('Failed to send share reminder email:', error);
    return {
      success: false,
      error: error.message
    };
  }
};

/**
 * Build the Game Start reminder without sending it.
 *
 * Outline row: Organiser | Game | Game Start reminder. Goes to an organiser whose competition
 * could start today - a round is staged and waiting - but who has never pressed Ready.
 *
 * The whole email hangs on one button, so it says what pressing it does and when the round would
 * be. services/gameStartReminder.js guarantees the offer is real: nobody receives this unless
 * pressing Ready right now would actually produce a round.
 *
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/gameStartReminder.js
 * @returns {{subject: string, html: string, text: string, from: string, headers: object, tags: object[]}}
 */
const buildGameStartReminderEmail = (email, templateData) => {
  const {
    user_display_name,
    competition_name,
    competition_id,
    invite_code,
    starts_at,
    fixture_count,
    player_count,
    email_tracking_id,
    unsubscribe
  } = templateData;

  const footer = buildEmailFooter(unsubscribe?.url || null);

  const startDate = starts_at
    ? formatUk(starts_at, {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        hour: '2-digit',
        minute: '2-digit'
      })
    : null;

  /*
  An organiser with nobody signed up has a different problem from one with a competition full of
  people waiting on them, and telling the first to press Ready would start a competition with no
  players in it. Same email, one honest line either way.
  */
  const playersLine = player_count === 0
    ? 'Nobody has joined yet, so it may be worth sharing your code first - the code is below.'
    : `${player_count} player${player_count === 1 ? ' has' : 's have'} joined and ${player_count === 1 ? 'is' : 'are'} waiting on you.`;

  const readyUrl = `${process.env.PLAYER_FRONTEND_URL}/game/${competition_id}/round?email_id=${email_tracking_id}`;

  const htmlContent = `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>${competition_name} is ready to start</title>
      </head>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f8fafc;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 0;">

          <!-- Header -->
          <div style="background-color: #1e293b; padding: 30px 20px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">LMS Local <span style="color: #cbd5e1; font-size: 14px; font-weight: 400; display: inline-block;">&middot; Football competitions</span></h1>
            <p style="color: #cbd5e1; margin: 8px 0 0 0; font-size: 14px;">${competition_name}</p>
          </div>

          <!-- Main Content -->
          <div style="padding: 40px 30px;">

            <h2 style="color: #0f172a; margin: 0 0 16px 0; font-size: 20px; font-weight: 600;">Hi ${firstName(user_display_name)},</h2>

            <p style="color: #334155; font-size: 16px; margin: 0 0 24px 0; line-height: 1.5;">
              <strong>${competition_name}</strong> has not started yet, and there is a round waiting for it.
            </p>

            <div style="background: #f1f5f9; border-left: 4px solid #475569; padding: 20px; margin: 0 0 24px 0;">
              ${startDate ? `<p style="margin: 0 0 12px 0; color: #0f172a; font-size: 15px;"><strong>Round 1 would be ${startDate}</strong>${fixture_count ? `, ${fixture_count} ${fixture_count === 1 ? 'match' : 'matches'}` : ''}</p>` : ''}
              <p style="margin: 0; color: #475569; font-size: 14px;">${playersLine}</p>
            </div>

            <p style="color: #334155; font-size: 15px; margin: 0 0 30px 0; line-height: 1.5;">
              Nothing is sent to your players until you press <strong>Ready</strong>. That is deliberate - we will
              not start a competition on your behalf - but it does mean this one is waiting on you.
            </p>

            <!-- Call to Action Button -->
            <div style="margin: 0 0 24px 0;">
              <a href="${readyUrl}"
                 style="display: block; background-color: #475569; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px; text-align: center;">
                Open your competition
              </a>
            </div>

            <p style="color: #64748b; font-size: 14px; margin: 0; line-height: 1.5;">
              Still gathering players? Your code is <strong>${invite_code}</strong>. There is no rush - the
              competition will keep until you are ready.
            </p>

          </div>

          ${footer.html}

        </div>
      </body>
    </html>
  `;

  const textContent = `
${competition_name} is ready to start

Hi ${firstName(user_display_name)},

${competition_name} has not started yet, and there is a round waiting for it.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
${startDate ? `\nROUND 1 WOULD BE: ${startDate}${fixture_count ? ` (${fixture_count} ${fixture_count === 1 ? 'match' : 'matches'})` : ''}\n` : ''}
${playersLine}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Nothing is sent to your players until you press Ready. That is deliberate - we
will not start a competition on your behalf - but it does mean this one is
waiting on you.

Open your competition:
${readyUrl}

Still gathering players? Your code is ${invite_code}. There is no rush - the
competition will keep until you are ready.

${footer.text}
  `;

  return {
    from: `LMS Local <${process.env.EMAIL_FROM}>`,
    to: [email],
    subject: gameStartSubjectFor(competition_name),
    html: htmlContent,
    text: textContent,
    headers: {
      'X-Entity-Ref-ID': email_tracking_id,
      ...(unsubscribe?.headers || {})
    },
    tags: [
      { name: 'email_type', value: 'game_start_reminder' },
      { name: 'competition_id', value: String(competition_id) }
    ]
  };
};

/**
 * Send the Game Start reminder.
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/gameStartReminder.js
 * @param {object} [options] - { testMode, testRecipient }, see deliver()
 */
const sendGameStartReminderEmail = async (email, templateData, options = {}) => {
  try {
    const result = await deliver(buildGameStartReminderEmail(email, templateData), options);
    return readSendResult(result);
  } catch (error) {
    console.error('Failed to send game start reminder email:', error);
    return {
      success: false,
      error: error.message
    };
  }
};

/**
 * Build the Fixture reminder without sending it.
 *
 * Outline row: Organiser | Game | Fixture reminder. Goes to an organiser who supplies their own
 * fixtures, whose last round is settled, and who has not put the next one up.
 *
 * The tone is the difference between this and the game start reminder. That one chases a
 * competition nobody is waiting on yet; this one has players sitting on a finished round with
 * nothing to pick, so it says how many, and it says what the next round is by number.
 *
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/fixtureReminder.js
 * @returns {{subject: string, html: string, text: string, from: string, headers: object, tags: object[]}}
 */
const buildFixtureReminderEmail = (email, templateData) => {
  const {
    user_display_name,
    competition_name,
    competition_id,
    last_round_number,
    next_round_number,
    settled_at,
    active_player_count,
    email_tracking_id,
    unsubscribe
  } = templateData;

  const footer = buildEmailFooter(unsubscribe?.url || null);

  const settledDate = settled_at
    ? formatUkDate(settled_at)
    : null;

  const playersLine = `${active_player_count} player${active_player_count === 1 ? '' : 's'} ${active_player_count === 1 ? 'is' : 'are'} still in and waiting for Round ${next_round_number}.`;

  // Straight to the fixture entry form rather than the round screen. They already know what is
  // outstanding - the email just told them - so the click that helps is the one that starts typing.
  const fixturesUrl = `${process.env.PLAYER_FRONTEND_URL}/game/${competition_id}/organizer-fixtures?email_id=${email_tracking_id}`;

  const htmlContent = `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>${competition_name} is waiting on the next round</title>
      </head>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f8fafc;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 0;">

          <!-- Header -->
          <div style="background-color: #1e293b; padding: 30px 20px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">LMS Local <span style="color: #cbd5e1; font-size: 14px; font-weight: 400; display: inline-block;">&middot; Football competitions</span></h1>
            <p style="color: #cbd5e1; margin: 8px 0 0 0; font-size: 14px;">${competition_name}</p>
          </div>

          <!-- Main Content -->
          <div style="padding: 40px 30px;">

            <h2 style="color: #0f172a; margin: 0 0 16px 0; font-size: 20px; font-weight: 600;">Hi ${firstName(user_display_name)},</h2>

            <p style="color: #334155; font-size: 16px; margin: 0 0 24px 0; line-height: 1.5;">
              Round ${last_round_number} of <strong>${competition_name}</strong> is settled${settledDate ? ` — you processed it on ${settledDate}` : ''}.
              Round ${next_round_number} needs its fixtures before anyone can pick.
            </p>

            <div style="background: #f1f5f9; border-left: 4px solid #475569; padding: 20px; margin: 0 0 24px 0;">
              <p style="margin: 0; color: #0f172a; font-size: 15px;">${playersLine}</p>
            </div>

            <p style="color: #334155; font-size: 15px; margin: 0 0 30px 0; line-height: 1.5;">
              You add the fixtures for this competition yourself, so nothing appears until you put
              them in. It takes a minute — pick the matches, and your players can pick straight away.
            </p>

            <!-- Call to Action Button -->
            <div style="margin: 0 0 24px 0;">
              <a href="${fixturesUrl}"
                 style="display: block; background-color: #475569; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px; text-align: center;">
                Add Round ${next_round_number} fixtures
              </a>
            </div>

            <p style="color: #64748b; font-size: 14px; margin: 0; line-height: 1.5;">
              Finished with this competition? You can leave it — we will stop reminding you once it
              is marked complete.
            </p>

          </div>

          ${footer.html}

        </div>
      </body>
    </html>
  `;

  const textContent = `
${competition_name} is waiting on the next round

Hi ${firstName(user_display_name)},

Round ${last_round_number} of ${competition_name} is settled${settledDate ? ` - you processed it on ${settledDate}` : ''}.
Round ${next_round_number} needs its fixtures before anyone can pick.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

${playersLine}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

You add the fixtures for this competition yourself, so nothing appears until you
put them in. It takes a minute - pick the matches, and your players can pick
straight away.

Add Round ${next_round_number} fixtures:
${fixturesUrl}

Finished with this competition? You can leave it - we will stop reminding you
once it is marked complete.

${footer.text}
  `;

  return {
    from: `LMS Local <${process.env.EMAIL_FROM}>`,
    to: [email],
    subject: fixtureReminderSubjectFor(competition_name),
    html: htmlContent,
    text: textContent,
    headers: {
      'X-Entity-Ref-ID': email_tracking_id,
      ...(unsubscribe?.headers || {})
    },
    tags: [
      { name: 'email_type', value: 'fixture_reminder' },
      { name: 'competition_id', value: String(competition_id) }
    ]
  };
};

/**
 * Send the Fixture reminder.
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/fixtureReminder.js
 * @param {object} [options] - { testMode, testRecipient }, see deliver()
 */
const sendFixtureReminderEmail = async (email, templateData, options = {}) => {
  try {
    const result = await deliver(buildFixtureReminderEmail(email, templateData), options);
    return readSendResult(result);
  } catch (error) {
    console.error('Failed to send fixture reminder email:', error);
    return {
      success: false,
      error: error.message
    };
  }
};

/**
 * Build the Result reminder without sending it.
 *
 * Outline row: Organiser | Game | Result reminder. Goes to an organiser whose latest round has
 * been played and not settled - the competition is frozen until they act.
 *
 * The copy branches on how far they got. An organiser who has typed every result and not pressed
 * Process is one button from done, and telling them to "add your results" would read as if we had
 * not looked. See services/resultReminder.js for where awaiting_processing comes from.
 *
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/resultReminder.js
 * @returns {{subject: string, html: string, text: string, from: string, headers: object, tags: object[]}}
 */
const buildResultReminderEmail = (email, templateData) => {
  const {
    user_display_name,
    competition_name,
    competition_id,
    round_number,
    fixture_count,
    results_entered,
    results_outstanding,
    awaiting_processing,
    last_kickoff,
    active_player_count,
    email_tracking_id,
    unsubscribe
  } = templateData;

  const footer = buildEmailFooter(unsubscribe?.url || null);

  const playedDate = last_kickoff
    ? formatUkDate(last_kickoff)
    : null;

  // Three organisers land here: nothing typed in, part way, and done-but-not-processed.
  const progressLine = awaiting_processing
    ? `All ${fixture_count} ${fixture_count === 1 ? 'result is' : 'results are'} in — they just need processing.`
    : results_entered > 0
    ? `${results_entered} of ${fixture_count} results are in, ${results_outstanding} still to go.`
    : `${fixture_count} ${fixture_count === 1 ? 'result' : 'results'} still to go in.`;

  const actionLine = awaiting_processing
    ? 'One button settles the round, works out who is through, and opens the next one.'
    : 'Entering them settles the round, works out who is through, and opens the next one.';

  const buttonLabel = awaiting_processing ? `Process Round ${round_number}` : `Enter Round ${round_number} results`;

  // The round screen, which is where results are both entered and processed - one screen for the
  // whole job, whichever half of it is outstanding. See docs/round-state-machine.md.
  const roundUrl = `${process.env.PLAYER_FRONTEND_URL}/game/${competition_id}/round?email_id=${email_tracking_id}`;

  const htmlContent = `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>${competition_name} is waiting on results</title>
      </head>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f8fafc;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 0;">

          <!-- Header -->
          <div style="background-color: #1e293b; padding: 30px 20px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">LMS Local <span style="color: #cbd5e1; font-size: 14px; font-weight: 400; display: inline-block;">&middot; Football competitions</span></h1>
            <p style="color: #cbd5e1; margin: 8px 0 0 0; font-size: 14px;">${competition_name}</p>
          </div>

          <!-- Main Content -->
          <div style="padding: 40px 30px;">

            <h2 style="color: #0f172a; margin: 0 0 16px 0; font-size: 20px; font-weight: 600;">Hi ${firstName(user_display_name)},</h2>

            <p style="color: #334155; font-size: 16px; margin: 0 0 24px 0; line-height: 1.5;">
              Round ${round_number} of <strong>${competition_name}</strong> has been played${playedDate ? ` — the last match was ${playedDate}` : ''},
              and it has not been settled yet.
            </p>

            <div style="background: #f1f5f9; border-left: 4px solid #475569; padding: 20px; margin: 0 0 24px 0;">
              <p style="margin: 0 0 12px 0; color: #0f172a; font-size: 15px;"><strong>${progressLine}</strong></p>
              <p style="margin: 0; color: #475569; font-size: 14px;">
                ${active_player_count} player${active_player_count === 1 ? '' : 's'} ${active_player_count === 1 ? 'is' : 'are'} waiting to find out if they are through.
              </p>
            </div>

            <p style="color: #334155; font-size: 15px; margin: 0 0 30px 0; line-height: 1.5;">
              ${actionLine} Until then nobody is eliminated and the next round cannot open.
            </p>

            <!-- Call to Action Button -->
            <div style="margin: 0 0 24px 0;">
              <a href="${roundUrl}"
                 style="display: block; background-color: #475569; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px; text-align: center;">
                ${buttonLabel}
              </a>
            </div>

            <p style="color: #64748b; font-size: 14px; margin: 0; line-height: 1.5;">
              Results are on regulation time — 90 minutes plus stoppage — so extra time and
              penalties do not count.
            </p>

          </div>

          ${footer.html}

        </div>
      </body>
    </html>
  `;

  const textContent = `
${competition_name} is waiting on results

Hi ${firstName(user_display_name)},

Round ${round_number} of ${competition_name} has been played${playedDate ? ` - the last match was ${playedDate}` : ''},
and it has not been settled yet.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

${progressLine}

${active_player_count} player${active_player_count === 1 ? '' : 's'} ${active_player_count === 1 ? 'is' : 'are'} waiting to find out if they are through.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

${actionLine} Until then nobody is eliminated and the next round
cannot open.

${buttonLabel}:
${roundUrl}

Results are on regulation time - 90 minutes plus stoppage - so extra time and
penalties do not count.

${footer.text}
  `;

  return {
    from: `LMS Local <${process.env.EMAIL_FROM}>`,
    to: [email],
    subject: resultReminderSubjectFor(competition_name),
    html: htmlContent,
    text: textContent,
    headers: {
      'X-Entity-Ref-ID': email_tracking_id,
      ...(unsubscribe?.headers || {})
    },
    tags: [
      { name: 'email_type', value: 'result_reminder' },
      { name: 'competition_id', value: String(competition_id) }
    ]
  };
};

/**
 * Send the Result reminder.
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/resultReminder.js
 * @param {object} [options] - { testMode, testRecipient }, see deliver()
 */
const sendResultReminderEmail = async (email, templateData, options = {}) => {
  try {
    const result = await deliver(buildResultReminderEmail(email, templateData), options);
    return readSendResult(result);
  } catch (error) {
    console.error('Failed to send result reminder email:', error);
    return {
      success: false,
      error: error.message
    };
  }
};

/**
 * Build a Matchday Game Complete email (services/gameComplete.js, docs/matchday.md §5.3).
 *
 * In Matchday's words (§2): points, the table, the win. A tie at the top is a SHARED WIN with every
 * name, never LMS's "no winner" - that is what the tie-break rule says happens.
 *
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/gameComplete.js, game_type 'matchday'
 */
/**
 * A Matchday Game Complete's headline and the sentence under it. Shared with the push that goes
 * with the email (services/gameComplete.js pushFor) - the email's wording is the master.
 *
 * @param {object} d - Matchday Game Complete template data
 * @returns {{headline: string, body: string}}
 */
const matchdayGameCompleteLines = (d) => {
  const { competition_name, rounds_played, player_count, winner_count, winner_names, winning_total,
    recipient_won, position, position_shared, total } = d;
  const pts = (n) => `${n} ${n === 1 ? 'point' : 'points'}`;
  const rounds = `${rounds_played} ${rounds_played === 1 ? 'round' : 'rounds'}`;
  const shared = winner_count > 1;

  if (recipient_won && !shared) {
    return {
      headline: `You won ${competition_name}`,
      body: `You finished top of the table after ${rounds}, on ${pts(total)}.`
    };
  }
  if (recipient_won) {
    return {
      headline: `You share the win in ${competition_name}`,
      body: `After ${rounds}, ${winner_names} finished level at the top on ${pts(winning_total)}. The win is shared.`
    };
  }
  let body = shared
    ? `After ${rounds}, ${winner_names} finished level at the top on ${pts(winning_total)}.`
    : `${winner_names} finished top of the table after ${rounds}, on ${pts(winning_total)}.`;
  if (position) {
    body += ` You finished ${position_shared ? 'joint ' : ''}${ordinal(position)} of ${player_count}, on ${pts(total)}.`;
  }
  return {
    headline: shared ? `${winner_names} share the win` : `${winner_names} wins ${competition_name}`,
    body
  };
};

const buildMatchdayGameCompleteEmail = (email, templateData) => {
  const {
    user_display_name,
    competition_name,
    competition_id,
    rounds_played,
    player_count,
    winner_count,
    winner_names,
    winning_total,
    recipient_won,
    position,
    position_shared,
    total,
    final_table,
    email_tracking_id,
    unsubscribe
  } = templateData;

  const footer = buildEmailFooter(unsubscribe?.url || null);
  const { headline, body } = matchdayGameCompleteLines(templateData);

  const tableUrl = `${process.env.PLAYER_FRONTEND_URL}/game/${competition_id}/table?email_id=${email_tracking_id}`;
  const tableHtml = (final_table || []).map((r) => `
              <p style="margin: 0 0 6px 0; color: ${r.is_me ? '#0f172a' : '#475569'}; font-size: 15px; ${r.is_me ? 'font-weight: 600;' : ''}">${r.position}. ${r.display_name} — ${r.total}</p>`).join('');
  const tableText = (final_table || []).map((r) => `  ${r.position}. ${r.display_name} - ${r.total}${r.is_me ? '  (you)' : ''}`).join('\n');

  const html = `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>${competition_name} has finished</title>
      </head>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f8fafc;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 0;">

          <div style="background-color: #1e293b; padding: 30px 20px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">LMS Local <span style="color: #cbd5e1; font-size: 14px; font-weight: 400; display: inline-block;">&middot; Football competitions</span></h1>
            <p style="color: #cbd5e1; margin: 8px 0 0 0; font-size: 14px;">${competition_name}</p>
          </div>

          <div style="padding: 40px 30px;">

            <h2 style="color: #0f172a; margin: 0 0 16px 0; font-size: 20px; font-weight: 600;">Hi ${firstName(user_display_name)},</h2>

            <div style="background: ${recipient_won ? '#f0fdf4' : '#f1f5f9'}; border-left: 4px solid ${recipient_won ? '#16a34a' : '#475569'}; padding: 20px; margin: 0 0 24px 0;">
              <p style="margin: 0 0 8px 0; color: #0f172a; font-size: 18px; font-weight: 600;">${headline}</p>
              <p style="margin: 0; color: #334155; font-size: 15px;">${body}</p>
            </div>

            <h3 style="color: #0f172a; margin: 0 0 8px 0; font-size: 17px; font-weight: 600;">The final table</h3>
            <div style="margin: 0 0 24px 0;">${tableHtml}
            </div>

            <div style="margin: 0 0 24px 0;">
              <a href="${tableUrl}"
                 style="display: block; background-color: #475569; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px; text-align: center;">
                See the final table
              </a>
            </div>

          </div>

          ${footer.html}

        </div>
      </body>
    </html>
  `;

  const text = `
${competition_name} has finished

Hi ${firstName(user_display_name)},

${headline.toUpperCase()}

${body}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

THE FINAL TABLE

${tableText}

See the final table:
${tableUrl}

${footer.text}
  `;

  return {
    from: `LMS Local <${process.env.EMAIL_FROM}>`,
    to: [email],
    subject: gameCompleteSubjectForData(templateData),
    html,
    text,
    headers: {
      'X-Entity-Ref-ID': email_tracking_id,
      ...(unsubscribe?.headers || {})
    },
    tags: [
      { name: 'email_type', value: 'game_complete' },
      { name: 'competition_id', value: String(competition_id) }
    ]
  };
};

/**
 * Build the Game Complete email without sending it.
 *
 * Outline row: Player | Game | Game complete. Goes to everyone who took part once a competition
 * has finished - winners and eliminated alike.
 *
 * Three endings, not one: a winner, a share, or nobody left. The last is real rather than
 * defensive - a competition can eliminate its whole remaining field in a single round - and it is
 * the reason this template does not simply congratulate somebody. See services/gameComplete.js.
 *
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/gameComplete.js
 * @returns {{subject: string, html: string, text: string, from: string, headers: object, tags: object[]}}
 */
/**
 * An LMS Game Complete's headline and the line under it, by ending. Shared with the push that goes
 * with the email (services/gameComplete.js pushFor) - the email's wording is the master.
 *
 * Written out rather than assembled from fragments because "you won" and "nobody won" are different
 * sentences, not one sentence with a variable in it, and the shared case has to work for the winner
 * and for everyone else.
 *
 * @param {object} d - LMS Game Complete template data
 * @returns {{headline: string, outcomeLine: string}}
 */
const lmsGameCompleteLines = (d) => {
  const { survivor_count, recipient_survived, winner_names, competition_name, player_count } = d;
  if (survivor_count === 1) {
    return {
      headline: recipient_survived ? 'You won' : `${winner_names} won`,
      outcomeLine: recipient_survived
        ? `You are the last one standing in ${competition_name}. Out of ${player_count} ${player_count === 1 ? 'player' : 'players'}, you are the one who made it.`
        : `${winner_names} is the last one standing in ${competition_name}, out of ${player_count} ${player_count === 1 ? 'player' : 'players'}.`
    };
  }
  /*
  ONE message for a draw, whatever the survivor count and whoever is reading. Nobody is named and
  no win is awarded: the competition ended without settling one, and what that means - split,
  play-off, nothing at all - is the organiser's to decide, not ours to announce.
  */
  return {
    headline: 'No winner this time',
    outcomeLine: `Everybody still standing went out in the same round, so ${competition_name} finishes without a winner.`
  };
};

const buildGameCompleteEmail = (email, templateData) => {
  // Branch once, at the top (docs/matchday.md §3.2). Everything below is LMS, unchanged.
  if (templateData.game_type === 'matchday') {
    return buildMatchdayGameCompleteEmail(email, templateData);
  }

  const {
    user_display_name,
    competition_name,
    competition_id,
    survivor_count,
    winner_names,
    recipient_survived,
    player_count,
    rounds_played,
    eliminated_round,
    email_tracking_id,
    unsubscribe
  } = templateData;

  const footer = buildEmailFooter(unsubscribe?.url || null);

  const { headline, outcomeLine } = lmsGameCompleteLines(templateData);

  /*
  How far this reader got, and nothing else. Someone knocked out in round 2 of nine cares about
  their own run before the competition's total, so an eliminated player is told the round they
  went out in and a survivor gets the length of the competition. No sign-off either way: it is
  over, but we are not in a position to promise another one yet.
  */
  let roundsLine = '';
  if (eliminated_round && rounds_played) {
    roundsLine = `You went out in round ${eliminated_round} of ${rounds_played}.`;
  } else if (eliminated_round) {
    roundsLine = `You went out in round ${eliminated_round}.`;
  } else if (rounds_played) {
    roundsLine = `${competition_name} ran for ${rounds_played} ${rounds_played === 1 ? 'round' : 'rounds'}.`;
  }

  const standingsUrl = `${process.env.PLAYER_FRONTEND_URL}/game/${competition_id}/standings?email_id=${email_tracking_id}`;

  const htmlContent = `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>${competition_name} has finished</title>
      </head>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f8fafc;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 0;">

          <!-- Header -->
          <div style="background-color: #1e293b; padding: 30px 20px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">LMS Local <span style="color: #cbd5e1; font-size: 14px; font-weight: 400; display: inline-block;">&middot; Football competitions</span></h1>
            <p style="color: #cbd5e1; margin: 8px 0 0 0; font-size: 14px;">${competition_name}</p>
          </div>

          <!-- Main Content -->
          <div style="padding: 40px 30px;">

            <h2 style="color: #0f172a; margin: 0 0 16px 0; font-size: 20px; font-weight: 600;">Hi ${firstName(user_display_name)},</h2>

            <div style="background: #f1f5f9; border-left: 4px solid #475569; padding: 20px; margin: 0 0 24px 0;">
              <p style="margin: 0 0 8px 0; color: #0f172a; font-size: 18px; font-weight: 600;">${headline}</p>
              <p style="margin: 0; color: #475569; font-size: 15px;">${outcomeLine}</p>
            </div>

            ${roundsLine ? `<p style="color: #334155; font-size: 15px; margin: 0 0 30px 0; line-height: 1.5;">${roundsLine}</p>` : ''}

            <!-- Call to Action Button -->
            <div style="margin: 0 0 24px 0;">
              <a href="${standingsUrl}"
                 style="display: block; background-color: #475569; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px; text-align: center;">
                See the final table
              </a>
            </div>

          </div>

          ${footer.html}

        </div>
      </body>
    </html>
  `;

  const textContent = `
${competition_name} has finished

Hi ${firstName(user_display_name)},

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

${headline.toUpperCase()}

${outcomeLine}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

${roundsLine ? `${roundsLine}
` : ''}
See the final table:
${standingsUrl}

${footer.text}
  `;

  return {
    from: `LMS Local <${process.env.EMAIL_FROM}>`,
    to: [email],
    subject: gameCompleteSubjectFor(competition_name, { survivor_count, winner_names, recipient_survived }),
    html: htmlContent,
    text: textContent,
    headers: {
      'X-Entity-Ref-ID': email_tracking_id,
      ...(unsubscribe?.headers || {})
    },
    tags: [
      { name: 'email_type', value: 'game_complete' },
      { name: 'competition_id', value: String(competition_id) }
    ]
  };
};

/**
 * Send the Game Complete email.
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/gameComplete.js
 * @param {object} [options] - { testMode, testRecipient }, see deliver()
 */
const sendGameCompleteEmail = async (email, templateData, options = {}) => {
  try {
    const result = await deliver(buildGameCompleteEmail(email, templateData), options);
    return readSendResult(result);
  } catch (error) {
    console.error('Failed to send game complete email:', error);
    return {
      success: false,
      error: error.message
    };
  }
};

/*
The deadline for the next round, or null once it has gone. Derived at send time, as in
buildRoundOverEmail: a row queued before lock and drained after must not name a passed deadline.
*/
const openDeadline = (deadline) =>
  deadline && new Date(deadline) > new Date() ? deadline : null;

/*
One Matchday competition's Round Over, in Matchday's words (docs/matchday.md §2: points, the
table, predictions - never pick, survive or out). The same three blocks as LMS's: my round, where
everybody stands, what happens next.
*/
/**
 * A Matchday Round Over's opening sentence: this player's round. Shared with the push that goes
 * with the email (services/roundOver.js pushFor) - the email's wording is the master.
 *
 * @param {object} item - one Matchday item (services/roundOver.js matchdayItemData)
 * @returns {string}
 */
const matchdayRoundOverResultLine = (item) => {
  const pts = (n) => `${n} ${n === 1 ? 'point' : 'points'}`;
  if (item.predictions === 0) {
    return `You made no predictions in Round ${item.round_number}, so it scored nothing.`;
  }
  const parts = [`${item.right_count} right`];
  // draw_count is the draws that scored, so away draws only since 2026-12-03 (docs/matchday.md §1).
  if (item.draw_count > 0) parts.push(`${item.draw_count} away ${item.draw_count === 1 ? 'draw' : 'draws'}`);
  return `You scored ${pts(item.round_points)} in Round ${item.round_number}: ${parts.join(' and ')} from ${item.predictions} ${item.predictions === 1 ? 'prediction' : 'predictions'}.`;
};

/** The multi-competition Round Over's opening line. Shared with its push, like the two above. */
const roundOverBundleIntro = (items) => `Results are in for ${items.length} of your competitions.`;

const matchdayRoundOverSection = (item, trackingId) => {
  const base = `${process.env.PLAYER_FRONTEND_URL}/game/${item.competition_id}`;
  const open = openDeadline(item.next_deadline);
  const pts = (n) => `${n} ${n === 1 ? 'point' : 'points'}`;

  const yourRound = matchdayRoundOverResultLine(item);

  const standing = item.position
    ? `You're ${item.position_shared ? 'joint ' : ''}${ordinal(item.position)} of ${item.player_count}, on ${pts(item.total)}.`
    : null;

  const isLast = item.rounds_total && item.next_round_number === item.rounds_total;
  const nextHeading = item.rounds_total
    ? `Round ${item.next_round_number} of ${item.rounds_total}${isLast ? ' — the last one' : ''}`
    : `Round ${item.next_round_number}`;
  const nextBody = open
    ? `Predictions close ${formatUkDateTime(open)}.`
    : `Round ${item.next_round_number} is under way.`;
  const fixtureLines = open ? (item.next_fixtures || []).map((f) => `${f.home} v ${f.away}`) : [];

  const actionUrl = open ? `${base}/coupon?email_id=${trackingId}` : `${base}/table?email_id=${trackingId}`;
  const buttonLabel = open ? `Make your Round ${item.next_round_number} predictions` : 'See the table';

  const tableRowsHtml = item.table_top.map((r) => `
                <p style="margin: 0 0 6px 0; color: ${r.is_me ? '#0f172a' : '#475569'}; font-size: 15px; ${r.is_me ? 'font-weight: 600;' : ''}">${r.position}. ${r.display_name} — ${r.total}</p>`).join('');
  const tableRowsText = item.table_top.map((r) => `  ${r.position}. ${r.display_name} - ${r.total}${r.is_me ? '  (you)' : ''}`).join('\n');

  return {
    html: `
            <div style="background: #f1f5f9; border-left: 4px solid #475569; padding: 20px; margin: 0 0 24px 0;">
              <p style="margin: 0; color: #0f172a; font-size: 16px;">${yourRound}</p>
            </div>

            <h3 style="color: #0f172a; margin: 0 0 8px 0; font-size: 17px; font-weight: 600;">The table</h3>
            ${standing ? `<p style="color: #334155; font-size: 15px; margin: 0 0 12px 0;">${standing}</p>` : ''}
            <div style="margin: 0 0 24px 0;">${tableRowsHtml}
            </div>

            <h3 style="color: #0f172a; margin: 0 0 8px 0; font-size: 17px; font-weight: 600;">${nextHeading}</h3>
            <p style="color: #334155; font-size: 15px; margin: 0 0 ${fixtureLines.length ? '12' : '24'}px 0;">${nextBody}</p>
            ${fixtureLines.length ? `
            <ul style="margin: 0 0 24px 0; padding-left: 20px; color: #334155; font-size: 15px;">
              ${fixtureLines.map((line) => `<li style="margin: 0 0 4px 0;">${line}</li>`).join('')}
            </ul>` : ''}

            <div style="margin: 0 0 24px 0;">
              <a href="${actionUrl}"
                 style="display: block; background-color: #475569; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px; text-align: center;">
                ${buttonLabel}
              </a>
            </div>`,
    text: `${yourRound}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

THE TABLE
${standing ? `\n${standing}\n` : ''}
${tableRowsText}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

${nextHeading.toUpperCase()}

${nextBody}
${fixtureLines.length ? '\n' + fixtureLines.map((l) => `  ${l}`).join('\n') + '\n' : ''}
${buttonLabel}:
${actionUrl}`
  };
};

/*
One competition's line in a Round Over covering several: the game, the competition, what the round
did to this player and, while it is open, the next deadline. Linked to where they act next - the
pick or predictions page while they can, the standings or table otherwise.
*/
const roundOverLineFor = (item, trackingId) => {
  const base = `${process.env.PLAYER_FRONTEND_URL}/game/${item.competition_id}`;
  const open = openDeadline(item.next_deadline);
  let game;
  let result;
  let due = null;
  let url;

  if (item.game_type === 'matchday') {
    game = 'Matchday';
    result = item.predictions === 0
      ? `Round ${item.round_number}: no predictions`
      : `Round ${item.round_number}: +${item.round_points}`;
    if (item.position) result += ` · ${item.position_shared ? 'joint ' : ''}${ordinal(item.position)} of ${item.player_count}`;
    if (open) due = `Predict by ${formatUkShort(open)}`;
    url = open ? `${base}/coupon?email_id=${trackingId}` : `${base}/table?email_id=${trackingId}`;
  } else {
    game = 'Last Man Standing';
    const won = String(item.outcome).toUpperCase() === 'WIN';
    if (item.missed_pick) {
      result = item.survived ? 'No pick: lost a life, still in' : 'No pick: out';
    } else if (item.pick_void) {
      // Through without their team winning - services/fixtureResult.js
      result = `${item.chosen_team}'s match was void: through`;
    } else if (won) {
      result = `${item.chosen_team} won: through`;
    } else {
      result = item.survived ? `${item.chosen_team} did not win: lost a life, still in` : `${item.chosen_team} did not win: out`;
    }
    const canPick = item.survived && open;
    if (canPick) due = `Pick by ${formatUkShort(open)}`;
    if (item.is_organiser) result += ' · you run this one';
    url = canPick ? `${base}/pick?email_id=${trackingId}` : `${base}/standings?email_id=${trackingId}`;
  }

  return {
    html: `
                <a href="${url}" style="display: block; padding: 14px 16px; border-bottom: 1px solid #e2e8f0; text-decoration: none;">
                  <span style="display: block; color: #64748b; font-size: 12px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase;">${game}</span>
                  <span style="display: block; color: #0f172a; font-size: 16px; font-weight: 600;">${item.competition_name}</span>
                  <span style="display: block; color: #475569; font-size: 14px;">${result}</span>
                  ${due ? `<span style="display: block; color: #475569; font-size: 14px;">${due}</span>` : ''}
                </a>`,
    text: `  • ${game} - ${item.competition_name}\n    ${result}${due ? `\n    ${due}` : ''}\n    ${url}`
  };
};

/**
 * The person-level Round Over (services/roundOver.js, docs/matchday.md §9.1): one Matchday
 * competition in full, or a line per competition and a button to the dashboard when there is more
 * than one - the same rule as the pick reminder, for the same reason.
 *
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/roundOver.js, with `items`
 */
const buildBundledRoundOverEmail = (email, templateData) => {
  const { user_display_name, items, competition_id, email_tracking_id, unsubscribe } = templateData;
  const footer = buildEmailFooter(unsubscribe?.url || null);
  const single = items.length === 1;

  let subtitle;
  let bodyHtml;
  let bodyText;

  if (single) {
    const only = items[0];
    const section = matchdayRoundOverSection(only, email_tracking_id);
    subtitle = `${only.competition_name} — Round ${only.round_number}`;
    bodyHtml = section.html;
    bodyText = section.text;
  } else {
    const lines = items.map((item) => roundOverLineFor(item, email_tracking_id));
    const dashboardUrl = `${process.env.PLAYER_FRONTEND_URL}/dashboard?email_id=${email_tracking_id}`;
    const intro = roundOverBundleIntro(items);
    subtitle = 'Your results this round';
    bodyHtml = `
            <p style="color: #334155; font-size: 16px; margin: 0 0 24px 0; line-height: 1.5;">${intro}</p>
            <div style="border: 1px solid #e2e8f0; border-radius: 6px; overflow: hidden;">${lines.map((l) => l.html).join('')}</div>
            <div style="margin: 32px 0 24px 0;">
              <a href="${dashboardUrl}"
                 style="display: block; background-color: #475569; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px; text-align: center;">
                Open LMS Local
              </a>
            </div>`;
    bodyText = `${intro}

${lines.map((l) => l.text).join('\n\n')}

Open LMS Local:
${dashboardUrl}`;
  }

  const html = `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>${subtitle}</title>
      </head>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f8fafc;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 0;">

          <div style="background-color: #1e293b; padding: 30px 20px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">LMS Local <span style="color: #cbd5e1; font-size: 14px; font-weight: 400; display: inline-block;">&middot; Football competitions</span></h1>
            <p style="color: #cbd5e1; margin: 8px 0 0 0; font-size: 14px;">${subtitle}</p>
          </div>

          <div style="padding: 40px 30px;">

            <h2 style="color: #0f172a; margin: 0 0 16px 0; font-size: 20px; font-weight: 600;">Hi ${firstName(user_display_name)},</h2>
            ${bodyHtml}

          </div>

          ${footer.html}

        </div>
      </body>
    </html>
  `;

  const text = `
${subtitle}

Hi ${firstName(user_display_name)},

${bodyText}

${footer.text}
  `;

  return {
    from: `LMS Local <${process.env.EMAIL_FROM}>`,
    to: [email],
    subject: roundOverSubjectForData(templateData),
    html,
    text,
    headers: {
      'X-Entity-Ref-ID': email_tracking_id,
      ...(unsubscribe?.headers || {})
    },
    tags: [
      { name: 'email_type', value: 'results' },
      { name: 'competition_id', value: String(competition_id) }
    ]
  };
};

/**
 * Build the Round Over email without sending it.
 *
 * Outline row: Player | Game | Round Over. The weekly email, sent only once the next round's
 * fixtures exist - see services/roundOver.js for why that is the whole design.
 *
 * Three blocks, in the order a player cares about them: what happened to ME, what happened to
 * everyone else, and what I do next. The last block is either the next round or the ending; a
 * competition cannot be both.
 *
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/roundOver.js
 * @returns {{subject: string, html: string, text: string, from: string, headers: object, tags: object[]}}
 */
/**
 * An LMS Round Over's first block: the recipient's own round, in one sentence. Its own function
 * because the push that goes with the email (services/roundOver.js pushFor) leads with the same
 * sentence, and the email's wording is the master - one copy, so the two cannot drift.
 *
 * Four outcomes, and they are not the same sentence with a word swapped: surviving on a lost life
 * is good news and bad news at once, and a missed pick needs naming as a missed pick rather than
 * dressed up as a defeat.
 *
 * @param {object} d - LMS Round Over template data (services/roundOver.js lmsTemplateData)
 * @returns {string}
 */
const lmsRoundOverResultLine = (d) => {
  const { round_number, chosen_team, outcome, missed_pick, pick_void, survived, lives_remaining, competition_complete, competition_name } = d;
  if (missed_pick && survived) {
    return `You did not get a pick in for Round ${round_number}. That cost you a life — you have ${lives_remaining} left, and you are still in.`;
  }
  if (missed_pick) {
    return `You did not get a pick in for Round ${round_number}, and that is you out.`;
  }
  // Their match was not played after the lock (VOID): through, but their team did not win, so the
  // two lines below would be untrue. services/fixtureResult.js
  if (pick_void && competition_complete) {
    return `You picked ${chosen_team}, and their match was not played, so it counts as void and you go through — and that is the last round.`;
  }
  if (pick_void) {
    return `You picked ${chosen_team}, and their match was not played, so it counts as void and you go through to the next round.`;
  }
  if (String(outcome).toUpperCase() === 'WIN' && competition_complete) {
    // No next round to be through to. What it actually won them is the ending block's business,
    // since only that knows whether this was an outright win or a share.
    return `You picked ${chosen_team} and they won — and that is the last round.`;
  }
  if (String(outcome).toUpperCase() === 'WIN') {
    return `You picked ${chosen_team} and they won. You are through to the next round.`;
  }
  if (survived) {
    return `You picked ${chosen_team} and they did not win. That cost you a life — you have ${lives_remaining} left, and you are still in.`;
  }
  return `You picked ${chosen_team} and they did not win. That is you out of ${competition_name}.`;
};

const buildRoundOverEmail = (email, templateData) => {
  /*
  Branch once, at the top (docs/matchday.md §3.2). Template data with `items` is the person-level
  Round Over: one Matchday competition, or more than one of either game. Without it - one LMS
  competition, or a row queued before 2026-11-26 - the email below is exactly what it was.
  */
  if (templateData.items) {
    return buildBundledRoundOverEmail(email, templateData);
  }

  const {
    user_display_name,
    competition_name,
    competition_id,
    round_number,
    chosen_team,
    outcome,
    missed_pick,
    survived,
    lives_remaining,
    survivors_count,
    out_this_round_count,
    survivors_sample,
    out_this_round_sample,
    competition_complete,
    winner_names,
    is_draw,
    next_round_number,
    next_deadline,
    next_fixtures,
    is_organiser,
    email_tracking_id,
    unsubscribe
  } = templateData;

  const footer = buildEmailFooter(unsubscribe?.url || null);

  /*
  Block 1 - the recipient's own round, which is the only part of this email they are guaranteed to
  read. Four outcomes, and they are not the same sentence with a word swapped: surviving on a lost
  life is good news and bad news at once, and a missed pick needs naming as a missed pick rather
  than dressed up as a defeat.
  */
  const yourResult = lmsRoundOverResultLine(templateData);

  // Block 2 - the round at large. Counts exact, names sampled; see SAMPLE_SIZE in roundOver.js.
  const roundLines = [];
  roundLines.push(`${survivors_count} ${survivors_count === 1 ? 'player is' : 'players are'} still in.`);
  if (out_this_round_count > 0) {
    roundLines.push(`${out_this_round_count} went out this round${out_this_round_sample ? `, including ${out_this_round_sample}` : ''}.`);
  }
  if (survivors_sample && !competition_complete) {
    roundLines.push(`Still standing: ${survivors_sample}${survivors_count > 5 ? ' and others' : ''}.`);
  }

  /*
  Block 3 - what happens next, which is either the next round or the ending. The deadline is the
  next round's lock time and is the single most actionable line in the email, so it is stated in
  full rather than as "soon".
  */
  const deadlineText = next_deadline
    ? formatUk(next_deadline, {
        weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit'
      })
    : null;

  /*
  HAS THE NEXT ROUND ALREADY LOCKED? Derived here, at send time, rather than carried on
  template_data - the row is queued by one operator press and drained by another, so a flag baked
  in at queue time would say "open" about a round that kicked off in between.

  services/roundOver.js will not select anybody once the next round has locked - no exemptions since
  2026-09-12 - so this covers the window between the two presses only. That window is real: a row
  queued at lunchtime on a Saturday and drained after three o'clock would otherwise name a deadline
  that has gone and offer a pick button that no longer works, which is the exact thing the
  candidate rule exists to prevent.
  */
  const nextRoundLocked = next_deadline ? new Date(next_deadline) <= new Date() : false;

  /*
  Is the round below still the reader's to enter? Everything actionable hangs off this rather than
  off `survived` alone - a surviving organiser after lock is in the same position as somebody
  knocked out, as far as this email is allowed to ask of them.
  */
  const canStillPick = survived && !competition_complete && !nextRoundLocked;

  /*
  The next round's matches are for people who have to pick from them. Someone knocked out - or
  anybody reading after lock - is being shown a list they cannot use, under a deadline that is not
  theirs, so they get the heading and nothing else.
  */
  const fixtureLines = canStillPick
    ? (next_fixtures || []).map((f) => `${f.home} v ${f.away}`)
    : [];

  let nextHeading;
  let nextBody;
  if (competition_complete) {
    if (is_draw) {
      nextHeading = 'That is the end of it';
      nextBody = winner_names
        ? `${competition_name} finishes with ${survivors_count} players still standing, so the win is shared between ${winner_names}.`
        : `Everybody still standing went out in the same round, so ${competition_name} finishes without a winner.`;
    } else {
      nextHeading = `${winner_names} wins`;
      nextBody = `That is ${competition_name} settled after ${round_number} ${round_number === 1 ? 'round' : 'rounds'}.`;
    }
  } else {
    nextHeading = `Round ${next_round_number}`;
    /*
    "Picks close" is a deadline the reader can act on. It is not one for somebody already out, nor
    for anybody reading after the round locked, so both are told the round is running and left to
    watch it. Stating a deadline that has passed is the one thing worse than stating none.
    */
    nextBody = !canStillPick
      ? `Round ${next_round_number} is under way.`
      : deadlineText
        ? `Picks close ${deadlineText}.`
        : 'Fixtures are up now.';
  }

  /*
  Block 4 - the organiser's own block, and the reason there is no separate organiser email.

  Every organiser plays in their own competition, so they are already a recipient here. A second
  email would have been 80% the same words, and worse: magic send (services/emailQuiet.js) kills
  whichever of two emails to one person comes second inside 48 hours, so which one they actually
  got would have been decided by whichever button the operator pressed first. A block on the email
  they were always getting has no race in it.

  It does NOT list who has yet to pick. The organiser has the Round Progress card on the
  competition page for that - "N of M picked", and the names behind it - and it is live, where an
  emailed list is stale the moment somebody picks. They also have their own WhatsApp group and
  will chase in their own way; this email's job is only to tell them the round has moved.

  Shown to an organiser who is OUT as well as one still in. Being knocked out does not stop them
  running the competition, and they are the one person who still needs the link.

  Suppressed on a finished competition: there is no round to chase and nothing to make progress
  on. That branch is currently unreachable anyway - see competition_complete above - but it would
  be the wrong words if it ever fires.
  */
  const organiserBlock = is_organiser && !competition_complete;
  /*
  "Open" and "under way" are different jobs. Before lock the organiser is being pointed at who has
  yet to pick, which is something they can still chase. After lock there is nobody left to chase -
  the picks are in or they are not - so the same sentence would be a false statement about their
  own competition, which is the one thing an organiser will notice.
  */
  const organiserLine = nextRoundLocked
    ? `Round ${next_round_number} is under way for your ${survivors_count} ${survivors_count === 1 ? 'player' : 'players'}. You can see how they picked on the competition page.`
    : `Round ${next_round_number} is open for your ${survivors_count} ${survivors_count === 1 ? 'player' : 'players'}. You can see who has picked and who has not on the competition page.`;
  const organiserUrl = `${process.env.PLAYER_FRONTEND_URL}/game/${competition_id}?email_id=${email_tracking_id}`;
  // Same link either way; only what it promises changes.
  const organiserLinkLabel = nextRoundLocked ? 'See the round' : 'Check pick progress';

  const actionUrl = competition_complete
    ? `${process.env.PLAYER_FRONTEND_URL}/game/${competition_id}/standings?email_id=${email_tracking_id}`
    : `${process.env.PLAYER_FRONTEND_URL}/game/${competition_id}/pick?email_id=${email_tracking_id}`;

  const buttonLabel = competition_complete
    ? 'See the final table'
    : canStillPick
    ? `Make your Round ${next_round_number} pick`
    : 'See how it finishes';

  const htmlContent = `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>${competition_name} — Round ${round_number} results</title>
      </head>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f8fafc;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 0;">

          <!-- Header -->
          <div style="background-color: #1e293b; padding: 30px 20px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">LMS Local <span style="color: #cbd5e1; font-size: 14px; font-weight: 400; display: inline-block;">&middot; Football competitions</span></h1>
            <p style="color: #cbd5e1; margin: 8px 0 0 0; font-size: 14px;">${competition_name} — Round ${round_number}</p>
          </div>

          <!-- Main Content -->
          <div style="padding: 40px 30px;">

            <h2 style="color: #0f172a; margin: 0 0 16px 0; font-size: 20px; font-weight: 600;">Hi ${firstName(user_display_name)},</h2>

            <!-- Block 1: your own result -->
            <div style="background: ${survived ? '#f0fdf4' : '#fef2f2'}; border-left: 4px solid ${survived ? '#16a34a' : '#dc2626'}; padding: 20px; margin: 0 0 24px 0;">
              <p style="margin: 0; color: #0f172a; font-size: 16px;">${yourResult}</p>
            </div>

            <!-- Block 2: the round -->
            <div style="background: #f1f5f9; border-left: 4px solid #475569; padding: 20px; margin: 0 0 24px 0;">
              ${roundLines.map((line) => `<p style="margin: 0 0 8px 0; color: #475569; font-size: 15px;">${line}</p>`).join('')}
            </div>

            <!-- Block 3: what next -->
            <h3 style="color: #0f172a; margin: 0 0 8px 0; font-size: 17px; font-weight: 600;">${nextHeading}</h3>
            <p style="color: #334155; font-size: 15px; margin: 0 0 ${fixtureLines.length ? '12' : '24'}px 0;">${nextBody}</p>

            ${fixtureLines.length ? `
            <ul style="margin: 0 0 24px 0; padding-left: 20px; color: #334155; font-size: 15px;">
              ${fixtureLines.map((line) => `<li style="margin: 0 0 4px 0;">${line}</li>`).join('')}
            </ul>
            ` : ''}

            <!-- Call to Action Button -->
            <div style="margin: 0 0 24px 0;">
              <a href="${actionUrl}"
                 style="display: block; background-color: #475569; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px; text-align: center;">
                ${buttonLabel}
              </a>
            </div>

            ${organiserBlock ? `
            <!-- Block 4: the organiser's block. Divided off above rather than boxed like blocks 1
                 and 2, because it is a change of hat rather than another piece of the round. -->
            <div style="border-top: 1px solid #e2e8f0; padding-top: 24px; margin: 0;">
              <h3 style="color: #0f172a; margin: 0 0 8px 0; font-size: 17px; font-weight: 600;">You are running this one</h3>
              <p style="color: #334155; font-size: 15px; margin: 0 0 16px 0;">${organiserLine}</p>
              <a href="${organiserUrl}"
                 style="display: inline-block; color: #475569; font-weight: 600; font-size: 15px; text-decoration: underline;">
                ${organiserLinkLabel}
              </a>
            </div>
            ` : ''}

          </div>

          ${footer.html}

        </div>
      </body>
    </html>
  `;

  const textContent = `
${competition_name} - Round ${round_number} results

Hi ${firstName(user_display_name)},

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

${yourResult}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

${roundLines.join('\n')}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

${nextHeading.toUpperCase()}

${nextBody}
${fixtureLines.length ? '\n' + fixtureLines.map((l) => `  ${l}`).join('\n') + '\n' : ''}
${buttonLabel}:
${actionUrl}
${organiserBlock ? `
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

YOU ARE RUNNING THIS ONE

${organiserLine}

${organiserLinkLabel}:
${organiserUrl}
` : ''}
${footer.text}
  `;

  return {
    from: `LMS Local <${process.env.EMAIL_FROM}>`,
    to: [email],
    subject: roundOverSubjectFor(competition_name, round_number),
    html: htmlContent,
    text: textContent,
    headers: {
      'X-Entity-Ref-ID': email_tracking_id,
      ...(unsubscribe?.headers || {})
    },
    tags: [
      { name: 'email_type', value: 'results' },
      { name: 'competition_id', value: String(competition_id) }
    ]
  };
};

/**
 * Send the Round Over email.
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/roundOver.js
 * @param {object} [options] - { testMode, testRecipient }, see deliver()
 */
const sendRoundOverEmail = async (email, templateData, options = {}) => {
  try {
    const result = await deliver(buildRoundOverEmail(email, templateData), options);
    return readSendResult(result);
  } catch (error) {
    console.error('Failed to send round over email:', error);
    return {
      success: false,
      error: error.message
    };
  }
};

/**
 * Build any hint email without sending it.
 *
 * Outline rows: Organiser | Info | Hint - *. ONE builder for every hint, not one per hint - the
 * hints differ only in their words, and those live in services/hints.js where the list is edited.
 * A new hint is an entry there and needs nothing here.
 *
 * The copy arrives already resolved on templateData (heading, body, cta), stored at queue time, so
 * a queued hint renders as it was written even if the list changes before it is sent.
 *
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/hints.js
 * @returns {{subject: string, html: string, text: string, from: string, headers: object, tags: object[]}}
 */
const buildHintEmail = (email, templateData) => {
  const {
    user_display_name,
    competition_name,
    competition_id,
    hint_key,
    heading,
    body,
    cta_label,
    cta_path,
    email_tracking_id,
    unsubscribe
  } = templateData;

  const footer = buildEmailFooter(unsubscribe?.url || null);
  const paragraphs = Array.isArray(body) ? body : [String(body)];
  const ctaUrl = `${process.env.PLAYER_FRONTEND_URL}${cta_path}?email_id=${email_tracking_id}`;

  const htmlContent = `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>${heading}</title>
      </head>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f8fafc;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 0;">

          <!-- Header -->
          <div style="background-color: #1e293b; padding: 30px 20px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">LMS Local <span style="color: #cbd5e1; font-size: 14px; font-weight: 400; display: inline-block;">&middot; Football competitions</span></h1>
            <p style="color: #cbd5e1; margin: 8px 0 0 0; font-size: 14px;">${competition_name}</p>
          </div>

          <!-- Main Content -->
          <div style="padding: 40px 30px;">

            <h2 style="color: #0f172a; margin: 0 0 16px 0; font-size: 20px; font-weight: 600;">Hi ${firstName(user_display_name)},</h2>

            <p style="color: #0f172a; font-size: 17px; font-weight: 600; margin: 0 0 16px 0;">${heading}</p>

            ${paragraphs.map((p) => `<p style="color: #334155; font-size: 15px; margin: 0 0 16px 0; line-height: 1.5;">${p}</p>`).join('')}

            <!-- Call to Action Button -->
            <div style="margin: 24px 0;">
              <a href="${ctaUrl}"
                 style="display: block; background-color: #475569; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px; text-align: center;">
                ${cta_label}
              </a>
            </div>

            <p style="color: #64748b; font-size: 14px; margin: 0; line-height: 1.5;">
              These are occasional tips for organisers — a handful in total, not a series.
            </p>

          </div>

          ${footer.html}

        </div>
      </body>
    </html>
  `;

  const textContent = `
${heading}

Hi ${firstName(user_display_name)},

${paragraphs.join('\n\n')}

${cta_label}:
${ctaUrl}

These are occasional tips for organisers - a handful in total, not a series.

${footer.text}
  `;

  return {
    from: `LMS Local <${process.env.EMAIL_FROM}>`,
    to: [email],
    subject: hintSubjectFor(hint_key),
    html: htmlContent,
    text: textContent,
    headers: {
      'X-Entity-Ref-ID': email_tracking_id,
      ...(unsubscribe?.headers || {})
    },
    tags: [
      { name: 'email_type', value: hint_key },
      { name: 'competition_id', value: String(competition_id) }
    ]
  };
};

/**
 * Send a hint.
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/hints.js
 * @param {object} [options] - { testMode, testRecipient }, see deliver()
 */
const sendHintEmail = async (email, templateData, options = {}) => {
  try {
    const result = await deliver(buildHintEmail(email, templateData), options);
    return readSendResult(result);
  } catch (error) {
    console.error('Failed to send hint email:', error);
    return {
      success: false,
      error: error.message
    };
  }
};

/**
 * Escape text destined for an HTML email.
 *
 * Every other template here interpolates values that came from our own database - team names,
 * round numbers - and escaping them would be noise. A broadcast interpolates a sentence somebody
 * typed into a form, so an unescaped `<` is at best a mangled email and at worst markup the
 * operator did not intend to send.
 */
const escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/**
 * Build an admin broadcast without sending it.
 *
 * Outline row: All | Info | Broadcast from Admin. The operator writes the subject and the message;
 * everything else is the usual chrome plus the unsubscribe footer, which matters more here than
 * anywhere else - this is the one email nobody asked for.
 *
 * Blank lines become paragraphs and single newlines become line breaks, so a message typed into a
 * textarea arrives looking like what was typed. There is no other formatting: no markdown, no
 * HTML pass-through. See escapeHtml.
 *
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/broadcast.js
 * @returns {{subject: string, html: string, text: string, from: string, headers: object, tags: object[]}}
 */
const buildBroadcastEmail = (email, templateData) => {
  const {
    user_display_name,
    subject,
    message,
    competition_id,
    email_tracking_id,
    unsubscribe
  } = templateData;

  const footer = buildEmailFooter(unsubscribe?.url || null);

  const paragraphs = String(message || '')
    .split(/\n\s*\n/)
    .map((block) => escapeHtml(block.trim()).replace(/\n/g, '<br>'))
    .filter(Boolean);

  const htmlContent = `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>${escapeHtml(subject)}</title>
      </head>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f8fafc;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 0;">

          <!-- Header -->
          <div style="background-color: #1e293b; padding: 30px 20px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">LMS Local <span style="color: #cbd5e1; font-size: 14px; font-weight: 400; display: inline-block;">&middot; Football competitions</span></h1>
          </div>

          <!-- Main Content -->
          <div style="padding: 40px 30px;">

            <h2 style="color: #0f172a; margin: 0 0 16px 0; font-size: 20px; font-weight: 600;">Hi ${escapeHtml(firstName(user_display_name))},</h2>

            ${paragraphs.map((p) => `<p style="color: #334155; font-size: 15px; margin: 0 0 16px 0; line-height: 1.5;">${p}</p>`).join('')}

          </div>

          ${footer.html}

        </div>
      </body>
    </html>
  `;

  const textContent = `
${subject}

Hi ${firstName(user_display_name)},

${message}

${footer.text}
  `;

  return {
    from: `LMS Local <${process.env.EMAIL_FROM}>`,
    to: [email],
    subject,
    html: htmlContent,
    text: textContent,
    headers: {
      'X-Entity-Ref-ID': email_tracking_id,
      ...(unsubscribe?.headers || {})
    },
    tags: [
      { name: 'email_type', value: 'broadcast_admin' },
      // Only present for a competition-scoped broadcast; deliver() reads it for per-competition mutes.
      ...(competition_id ? [{ name: 'competition_id', value: String(competition_id) }] : [])
    ]
  };
};

/**
 * Send an admin broadcast.
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/broadcast.js
 * @param {object} [options] - { testMode, testRecipient }, see deliver()
 */
const sendBroadcastEmail = async (email, templateData, options = {}) => {
  try {
    const result = await deliver(buildBroadcastEmail(email, templateData), options);
    return readSendResult(result);
  } catch (error) {
    console.error('Failed to send broadcast email:', error);
    return {
      success: false,
      error: error.message
    };
  }
};

/**
 * Build a Matchday welcome (services/joinComp.js, docs/matchday.md §9.1). How the game works, in
 * Matchday's words (§2), then the first deadline if a round is open.
 *
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/joinComp.js, game_type 'matchday'
 */
const buildMatchdayWelcomeEmail = (email, templateData) => {
  const {
    user_display_name,
    competition_name,
    organizer_name,
    rounds_total,
    next_round_number,
    next_round_lock_time,
    competition_id,
    email_tracking_id,
    unsubscribe
  } = templateData;

  const footer = buildEmailFooter(unsubscribe?.url || null);

  // Read at send time: a round that locked between queueing and sending is not offered.
  const open = next_round_lock_time && new Date(next_round_lock_time) > new Date();
  const base = `${process.env.PLAYER_FRONTEND_URL}/game/${competition_id}`;
  const actionUrl = open ? `${base}/coupon?email_id=${email_tracking_id}` : `${base}?email_id=${email_tracking_id}`;
  const buttonLabel = open ? 'Make your predictions' : 'Open the competition';

  const rules = [
    'Every round, predict the winner of each match.',
    'Predict the right winner and you score 3 points. If the match is drawn, predicting the away team still scores 1.',
    'Leave out any match you like. It scores nothing, and costs you nothing.',
    rounds_total
      ? `After ${rounds_total} rounds, the most points wins.`
      : 'The most points at the end wins.'
  ];
  const deadline = open
    ? `Round ${next_round_number} is open. Predictions close ${formatUkDateTime(next_round_lock_time)}.`
    : 'The first round opens once its fixtures are in.';

  const html = `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Welcome to ${competition_name}</title>
      </head>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f8fafc;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 0;">

          <div style="background-color: #1e293b; padding: 30px 20px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">LMS Local <span style="color: #cbd5e1; font-size: 14px; font-weight: 400; display: inline-block;">&middot; Football competitions</span></h1>
            <p style="color: #cbd5e1; margin: 8px 0 0 0; font-size: 14px;">${competition_name}</p>
          </div>

          <div style="padding: 40px 30px;">

            <h2 style="color: #0f172a; margin: 0 0 16px 0; font-size: 20px; font-weight: 600;">Hi ${firstName(user_display_name)},</h2>

            <p style="color: #334155; font-size: 16px; margin: 0 0 24px 0; line-height: 1.5;">
              You're in ${competition_name}, a Matchday game run by ${organizer_name}.
            </p>

            <h3 style="color: #0f172a; margin: 0 0 8px 0; font-size: 17px; font-weight: 600;">How it works</h3>
            <ul style="margin: 0 0 24px 0; padding-left: 20px; color: #334155; font-size: 15px;">
              ${rules.map((r) => `<li style="margin: 0 0 6px 0;">${r}</li>`).join('')}
            </ul>

            <div style="background: #f1f5f9; border-left: 4px solid #475569; padding: 20px; margin: 0 0 24px 0;">
              <p style="margin: 0; color: #0f172a; font-size: 15px;">${deadline}</p>
            </div>

            <div style="margin: 0 0 24px 0;">
              <a href="${actionUrl}"
                 style="display: block; background-color: #475569; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px; text-align: center;">
                ${buttonLabel}
              </a>
            </div>

            <p style="color: #64748b; font-size: 14px; margin: 0; line-height: 1.5;">
              Good luck,<br>
              ${organizer_name}
            </p>

            ${buildOrganiserReplyNote(organizer_name).html}

          </div>

          ${footer.html}

        </div>
      </body>
    </html>
  `;

  const text = `
Welcome to ${competition_name}

Hi ${firstName(user_display_name)},

You're in ${competition_name}, a Matchday game run by ${organizer_name}.

HOW IT WORKS

${rules.map((r) => `  • ${r}`).join('\n')}

${deadline}

${buttonLabel}:
${actionUrl}

Good luck,
${organizer_name}

${buildOrganiserReplyNote(organizer_name).text}

${footer.text}
  `;

  return {
    from: `LMS Local <${process.env.EMAIL_FROM}>`,
    to: [email],
    subject: joinCompSubjectFor(competition_name),
    html,
    text,
    headers: {
      'X-Entity-Ref-ID': email_tracking_id,
      ...(unsubscribe?.headers || {})
    },
    tags: [
      { name: 'email_type', value: 'welcome' },
      { name: 'competition_id', value: String(competition_id) }
    ]
  };
};

/**
 * Build the Join Comp welcome without sending it.
 *
 * Outline row: Player | Welcome | Join Comp. One per membership, when someone joins a competition.
 *
 * Content carried over from the sender this replaces - the rules of the competition they have
 * actually joined, which vary by competition, plus the next deadline if a round is open. What it
 * gains is the unsubscribe footer and headers every comms email now needs, and a send that goes
 * through deliver(): the old one called resend.emails.send directly, so test mode never applied
 * to it.
 *
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/joinComp.js
 * @returns {{subject: string, html: string, text: string, from: string, headers: object, tags: object[]}}
 */
const buildWelcomeCompetitionEmail = (email, templateData) => {
  // Branch once, at the top (docs/matchday.md §3.2). Everything below is LMS, unchanged.
  if (templateData.game_type === 'matchday') {
    return buildMatchdayWelcomeEmail(email, templateData);
  }

  const {
    user_display_name,
    competition_name,
    organizer_name,
    lives_per_player,
    no_team_twice,
    next_round_number,
    next_round_lock_time,
    competition_id,
    email_tracking_id,
    unsubscribe
  } = templateData;

  const footer = buildEmailFooter(unsubscribe?.url || null);

  // Only shown when a round is actually open. Joining between rounds is normal.
  let nextRoundHtml = '';
  let nextRoundText = '';
  if (next_round_number && next_round_lock_time) {
    const formattedDate = formatUk(next_round_lock_time, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
    nextRoundHtml = `
            <p style="color: #334155; font-size: 16px; margin: 0 0 24px 0; line-height: 1.5;">
              <strong>Round ${next_round_number}</strong> is open. Make your pick before <strong>${formattedDate}</strong>.
            </p>`;
    nextRoundText = `\nRound ${next_round_number} is open. Make your pick before ${formattedDate}.\n`;
  }

  /*
  0 lives is the knockout format and is the common setting, but "you start with 0 lives" reads as
  a bug rather than a rule. Say what it means instead.
  */
  const livesLine = lives_per_player === 0
    ? 'One wrong pick and you are out - there are no second chances in this one'
    : `You start with <strong>${lives_per_player} ${lives_per_player === 1 ? 'life' : 'lives'}</strong>, so a wrong pick does not end it straight away`;
  const livesLineText = lives_per_player === 0
    ? 'One wrong pick and you are out - there are no second chances in this one'
    : `You start with ${lives_per_player} ${lives_per_player === 1 ? 'life' : 'lives'}, so a wrong pick does not end it straight away`;
  const teamRule = no_team_twice
    ? 'You cannot pick the same team twice'
    : 'You can pick any team more than once';

  const viewCompetitionUrl = `${process.env.PLAYER_FRONTEND_URL}/game/${competition_id}?email_id=${email_tracking_id}`;

  const htmlContent = `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Welcome to ${competition_name}</title>
      </head>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f8fafc;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 0;">

          <!-- Header -->
          <div style="background-color: #1e293b; padding: 30px 20px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">LMS Local <span style="color: #cbd5e1; font-size: 14px; font-weight: 400; display: inline-block;">&middot; Football competitions</span></h1>
            <p style="color: #cbd5e1; margin: 8px 0 0 0; font-size: 14px;">${competition_name}</p>
          </div>

          <!-- Main Content -->
          <div style="padding: 40px 30px;">

            <h2 style="color: #0f172a; margin: 0 0 16px 0; font-size: 20px; font-weight: 600;">Hi ${firstName(user_display_name)},</h2>

            <p style="color: #334155; font-size: 16px; margin: 0 0 24px 0; line-height: 1.5;">
              You are in <strong>${competition_name}</strong>, organised by ${organizer_name}.
            </p>
${nextRoundHtml}
            <!-- The rules of THIS competition, which vary -->
            <div style="background: #f1f5f9; border-left: 4px solid #475569; padding: 20px; margin: 0 0 24px 0;">
              <h3 style="color: #0f172a; margin: 0 0 12px 0; font-size: 16px; font-weight: 600;">How this one is set up</h3>
              <ul style="margin: 0; padding-left: 20px; color: #334155; font-size: 15px; line-height: 1.6;">
                <li>Win and you go through. Draw or lose and you do not.</li>
                <li>${livesLine}</li>
                <li>${teamRule}</li>
                <li>Missing the deadline counts the same as losing</li>
              </ul>
            </div>

            <h3 style="color: #0f172a; margin: 0 0 12px 0; font-size: 18px; font-weight: 600;">How to play</h3>
            <p style="color: #334155; font-size: 15px; margin: 0 0 12px 0; line-height: 1.5;">
              1. <strong>Look at the fixtures</strong> for the round<br>
              2. <strong>Pick one team</strong> you think will win<br>
              3. <strong>Wait for the results</strong><br>
              4. <strong>Be the last one standing</strong>
            </p>

            <!-- Call to Action Button -->
            <div style="margin: 40px 0;">
              <a href="${viewCompetitionUrl}"
                 style="display: block; background-color: #475569; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px; text-align: center;">
                ${next_round_number ? 'Make your first pick' : 'View your competition'}
              </a>
            </div>

            ${buildOrganiserReplyNote(organizer_name).html}

          </div>

          ${footer.html}

        </div>
      </body>
    </html>
  `;

  const textContent = `
Welcome to ${competition_name}

Hi ${firstName(user_display_name)},

You are in ${competition_name}, organised by ${organizer_name}.
${nextRoundText}
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

HOW THIS ONE IS SET UP

  - Win and you go through. Draw or lose and you do not.
  - ${livesLineText}
  - ${teamRule}
  - Missing the deadline counts the same as losing

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

HOW TO PLAY

  1. Look at the fixtures for the round
  2. Pick one team you think will win
  3. Wait for the results
  4. Be the last one standing

${next_round_number ? 'Make your first pick:' : 'View your competition:'}
${viewCompetitionUrl}

${buildOrganiserReplyNote(organizer_name).text}

${footer.text}
  `;

  return {
    from: `LMS Local <${process.env.EMAIL_FROM}>`,
    to: [email],
    subject: joinCompSubjectFor(competition_name),
    html: htmlContent,
    text: textContent,
    headers: {
      'X-Entity-Ref-ID': email_tracking_id,
      ...(unsubscribe?.headers || {})
    },
    tags: [
      { name: 'email_type', value: 'welcome' },
      { name: 'competition_id', value: String(competition_id) }
    ]
  };
};

/**
 * Send the Join Comp welcome.
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/joinComp.js
 * @param {object} [options] - { testMode, testRecipient }, see deliver()
 */
const sendWelcomeCompetitionEmail = async (email, templateData, options = {}) => {
  try {
    const result = await deliver(buildWelcomeCompetitionEmail(email, templateData), options);
    return readSendResult(result);
  } catch (error) {
    console.error('Failed to send welcome email:', error);
    return {
      success: false,
      error: error.message
    };
  }
};

/**
 * Send organiser tip email
 * @param {Object} templateData - Email template data from queue
 */
const sendOrganiserTipEmail = async (templateData) => {
  try {
    const {
      organiser_email,
      competition_name,
      competition_id,
      tip_title,
      tip_content
    } = templateData;

    const manageUrl = `${process.env.ADMIN_FRONTEND_URL}/game/${competition_id}/manage`;

    const htmlContent = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>Organiser Tip - ${competition_name}</title>
        </head>
        <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f8fafc;">
          <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 32px;">

            <!-- Header -->
            <div style="text-align: center; margin-bottom: 32px;">
              <h1 style="color: #1e293b; margin: 0; font-size: 24px;">LMS Local</h1>
              <p style="color: #64748b; margin: 8px 0 0 0; font-size: 14px;">Competition Management</p>
            </div>

            <!-- Tip Badge -->
            <div style="background: linear-gradient(135deg, #f1f5f9 0%, #e2e8f0 100%); padding: 24px; border-radius: 12px; margin-bottom: 24px; border-left: 4px solid #3b82f6;">
              <div style="font-size: 32px; margin-bottom: 12px;">💡</div>
              <h2 style="color: #1e293b; margin: 0 0 16px 0; font-size: 20px;">${tip_title}</h2>
              <div style="color: #475569; font-size: 15px; line-height: 1.6; white-space: pre-line;">${tip_content}</div>
            </div>

            <!-- Competition Context -->
            <div style="background-color: #f8fafc; padding: 16px; border-radius: 8px; margin-bottom: 24px;">
              <p style="color: #64748b; margin: 0; font-size: 13px; text-transform: uppercase; letter-spacing: 0.5px; font-weight: 600;">Competition</p>
              <p style="color: #1e293b; margin: 8px 0 0 0; font-size: 16px; font-weight: 500;">${competition_name}</p>
            </div>

            <!-- CTA Button -->
            <div style="text-align: center; margin: 32px 0;">
              <a href="${manageUrl}"
                 style="display: inline-block; background-color: #1e293b; color: #ffffff; padding: 14px 32px; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 15px; box-shadow: 0 2px 4px rgba(0,0,0,0.1);">
                Manage Competition →
              </a>
            </div>

            <!-- Footer -->
            <div style="text-align: center; margin-top: 32px; padding-top: 24px; border-top: 1px solid #e2e8f0;">
              <p style="color: #94a3b8; font-size: 13px; margin: 0;">
                You received this tip because you're the organiser of <strong>${competition_name}</strong>
              </p>
              <p style="color: #cbd5e1; font-size: 12px; margin: 16px 0 0 0;">
                LMS Local - Football competitions
              </p>
            </div>
          </div>
        </body>
      </html>
    `;

    const textContent = `
      LMS Local - Organiser Tip

      ${tip_title}

      ${tip_content}

      Competition: ${competition_name}

      Manage your competition: ${manageUrl}

      ---
      You received this tip because you're the organiser of ${competition_name}
      LMS Local - Football competitions
    `;

    // Send email via Resend
    const result = await sendEmail({
      from: `${process.env.EMAIL_NAME} <${process.env.EMAIL_FROM}>`,
      to: [organiser_email],
      subject: `💡 Tip: ${tip_title}`,
      html: htmlContent,
      text: textContent,
    });

    return readSendResult(result);

  } catch (error) {
    console.error('Failed to send organiser tip email:', error);
    return {
      success: false,
      error: error.message
    };
  }
};

/**
 * Send onboarding application notification to admin
 * @param {Object} applicationData - Application details
 * @returns {Object} Result object with success status
 */
const sendOnboardingNotification = async (applicationData) => {
  try {
    const {
      applicationId,
      venueName,
      venueType,
      contactName,
      email,
      phone,
      estimatedPlayers,
      preferredStartDate,
      description
    } = applicationData;

    const htmlContent = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <title>New Onboarding Application - LMS Local</title>
        </head>
        <body style="font-family: Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f4f4f4;">
          <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 20px;">
            <div style="text-align: center; margin-bottom: 30px;">
              <h1 style="color: #10b981; margin: 0;">New Onboarding Application</h1>
              <p style="color: #666; margin: 5px 0 0 0;">LMS Local - Free Launch Package</p>
            </div>

            <div style="background: #f9fafb; padding: 20px; border-radius: 10px; border-left: 4px solid #10b981;">
              <h2 style="color: #1f2937; margin-top: 0;">Application #${applicationId}</h2>

              <h3 style="color: #374151; margin-top: 20px; margin-bottom: 10px;">Venue Information</h3>
              <table style="width: 100%; border-collapse: collapse;">
                <tr>
                  <td style="padding: 8px 0; color: #6b7280; font-weight: bold; width: 40%;">Venue Name:</td>
                  <td style="padding: 8px 0; color: #1f2937;">${venueName}</td>
                </tr>
                <tr>
                  <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Venue Type:</td>
                  <td style="padding: 8px 0; color: #1f2937;">${venueType}</td>
                </tr>
                <tr>
                  <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Estimated Players:</td>
                  <td style="padding: 8px 0; color: #1f2937;">${estimatedPlayers}</td>
                </tr>
                <tr>
                  <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Preferred Start:</td>
                  <td style="padding: 8px 0; color: #1f2937;">${preferredStartDate}</td>
                </tr>
              </table>

              <h3 style="color: #374151; margin-top: 20px; margin-bottom: 10px;">Contact Details</h3>
              <table style="width: 100%; border-collapse: collapse;">
                <tr>
                  <td style="padding: 8px 0; color: #6b7280; font-weight: bold; width: 40%;">Contact Name:</td>
                  <td style="padding: 8px 0; color: #1f2937;">${contactName}</td>
                </tr>
                <tr>
                  <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Email:</td>
                  <td style="padding: 8px 0; color: #1f2937;"><a href="mailto:${email}" style="color: #2563eb;">${email}</a></td>
                </tr>
                <tr>
                  <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Phone:</td>
                  <td style="padding: 8px 0; color: #1f2937;"><a href="tel:${phone}" style="color: #2563eb;">${phone}</a></td>
                </tr>
              </table>

              ${description ? `
              <h3 style="color: #374151; margin-top: 20px; margin-bottom: 10px;">Additional Information</h3>
              <p style="color: #4b5563; background: white; padding: 15px; border-radius: 5px; margin: 0;">${description}</p>
              ` : ''}
            </div>

            <div style="text-align: center; margin-top: 20px; color: #9ca3af; font-size: 12px;">
              <p>LMS Local - Football competitions</p>
            </div>
          </div>
        </body>
      </html>
    `;

    const textContent = `
      New Onboarding Application - LMS Local

      Application #${applicationId}

      VENUE INFORMATION
      Venue Name: ${venueName}
      Venue Type: ${venueType}
      Estimated Players: ${estimatedPlayers}
      Preferred Start: ${preferredStartDate}

      CONTACT DETAILS
      Contact Name: ${contactName}
      Email: ${email}
      Phone: ${phone}

      ${description ? `ADDITIONAL INFORMATION\n${description}` : ''}
    `;

    const result = await sendEmail({
      from: `${process.env.EMAIL_NAME} <${process.env.EMAIL_FROM}>`,
      to: process.env.ADMIN_EMAIL || 'aandreou25@gmail.com',
      subject: `New Onboarding Application: ${venueName}`,
      html: htmlContent,
      text: textContent
    });

    return readSendResult(result);
  } catch (error) {
    console.error('Failed to send onboarding notification:', error);
    return {
      success: false,
      error: error.message
    };
  }
};

/**
 * Send confirmation email to onboarding applicant
 * @param {string} email - Applicant email
 * @param {string} contactName - Applicant name
 * @returns {Object} Result object with success status
 */
const sendOnboardingConfirmation = async (email, contactName) => {
  try {
    const htmlContent = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <title>Application Received - LMS Local</title>
        </head>
        <body style="font-family: Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f4f4f4;">
          <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 20px;">
            <div style="text-align: center; margin-bottom: 30px;">
              <h1 style="color: #10b981; margin: 0;">LMS Local</h1>
              <p style="color: #666; margin: 5px 0 0 0;">Football competitions</p>
            </div>

            <div style="background: linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%); padding: 30px; border-radius: 10px; text-align: center;">
              <h2 style="color: #1f2937; margin-top: 0;">Application Received! ✅</h2>
              <p style="color: #4b5563; margin-bottom: 25px;">Hi ${contactName},</p>
              <p style="color: #4b5563; margin-bottom: 25px;">
                Thank you for applying for our free Done-For-You Launch Package! We've received your application and will review it shortly.
              </p>

              <div style="background: white; padding: 20px; border-radius: 8px; margin: 25px 0; border-left: 4px solid #10b981;">
                <h3 style="color: #1f2937; margin-top: 0; font-size: 18px;">What happens next?</h3>
                <ul style="color: #4b5563; text-align: left; margin: 0; padding-left: 20px;">
                  <li style="margin-bottom: 10px;"><strong>Within 24 hours</strong>: We'll review your application and reach out via email or phone</li>
                  <li style="margin-bottom: 10px;"><strong>30-minute call</strong>: We'll discuss your requirements and competition setup</li>
                  <li style="margin-bottom: 10px;"><strong>Full setup</strong>: We'll configure everything for you to get started</li>
                  <li><strong>Ongoing support</strong>: Weekly check-ins throughout your first competition</li>
                </ul>
              </div>

              <p style="color: #6b7280; font-size: 14px; margin-top: 25px;">
                Have questions in the meantime? Feel free to reply to this email.
              </p>
            </div>

            <div style="text-align: center; margin-top: 20px; color: #9ca3af; font-size: 12px;">
              <p>LMS Local - Football competitions</p>
              <p>We'll be in touch soon!</p>
            </div>
          </div>
        </body>
      </html>
    `;

    const textContent = `
      LMS Local - Application Received

      Hi ${contactName},

      Thank you for applying for our free Done-For-You Launch Package! We've received your application and will review it shortly.

      What happens next?

      - Within 24 hours: We'll review your application and reach out via email or phone
      - 30-minute call: We'll discuss your requirements and competition setup
      - Full setup: We'll configure everything for you to get started
      - Ongoing support: Weekly check-ins throughout your first competition

      Have questions in the meantime? Feel free to reply to this email.

      We'll be in touch soon!

      LMS Local - Football competitions
    `;

    const result = await sendEmail({
      from: `${process.env.EMAIL_NAME} <${process.env.EMAIL_FROM}>`,
      to: email,
      subject: 'Application Received - LMS Local Free Launch Package',
      html: htmlContent,
      text: textContent
    });

    return readSendResult(result);
  } catch (error) {
    console.error('Failed to send onboarding confirmation:', error);
    return {
      success: false,
      error: error.message
    };
  }
};

/**
 * Send competition announcement email to a user
 * @param {string} email - User's email address
 * @param {object} templateData - All data needed for email template
 * @returns {Object} Result object with success status and resend_message_id
 */
const sendCompetitionAnnouncementEmail = async (email, templateData) => {
  try {
    // Extract template data for easier access
    const {
      user_display_name,
      competition_name,
      access_code,
      competition_id,
      unsubscribe_token,
      email_tracking_id
    } = templateData;

    // Build the join URL from the invite code. This previously pointed at /competition/{slug},
    // a route that does not exist, using a column that was never populated.
    const joinUrl = `${process.env.PLAYER_FRONTEND_URL}/join/${access_code}`;

    // Build unsubscribe URL using EMAIL_VERIFICATION_URL (server-side GET route, same as verify-email)
    const unsubscribeUrl = `${process.env.EMAIL_VERIFICATION_URL}/unsubscribe?token=${unsubscribe_token}`;

    // HTML email content
    const htmlContent = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>New Competition: ${competition_name} - LMS Local</title>
        </head>
        <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #f8fafc;">
          <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 0;">

            <!-- Header -->
            <div style="background-color: #1e293b; padding: 30px 20px; text-align: center;">
              <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">LMS Local <span style="color: #cbd5e1; font-size: 14px; font-weight: 400; display: inline-block;">&middot; Football competitions</span></h1>
              <p style="color: #cbd5e1; margin: 8px 0 0 0; font-size: 14px;">New Competition Available</p>
            </div>

            <!-- Main Content -->
            <div style="padding: 40px 30px;">

              <!-- Greeting -->
              <h2 style="color: #0f172a; margin: 0 0 16px 0; font-size: 20px; font-weight: 600;">Hi ${firstName(user_display_name)},</h2>

              <!-- Main Message -->
              <p style="color: #334155; font-size: 16px; margin: 0 0 24px 0; line-height: 1.5;">
                A new Last Man Standing competition is starting and you're invited to join!
              </p>

              <!-- Competition Info Box -->
              <div style="background: #f1f5f9; border-left: 4px solid #2563eb; padding: 20px; margin: 0 0 30px 0; border-radius: 0 6px 6px 0;">
                <p style="margin: 0 0 8px 0; color: #0f172a; font-size: 18px; font-weight: 600;">${competition_name}</p>
                <p style="margin: 0; color: #475569; font-size: 14px;">Access Code: <strong>${access_code}</strong></p>
              </div>

              <!-- How to Join -->
              <div style="margin: 0 0 30px 0;">
                <h3 style="color: #0f172a; margin: 0 0 12px 0; font-size: 16px; font-weight: 600;">How to Join</h3>
                <ol style="color: #334155; font-size: 15px; margin: 0; padding-left: 20px; line-height: 1.8;">
                  <li>Click the button below or visit LMS Local</li>
                  <li>Enter access code: <strong>${access_code}</strong></li>
                  <li>Make your pick and you're in!</li>
                </ol>
              </div>

              <!-- Call to Action Button -->
              <div style="margin: 40px 0; text-align: center;">
                <a href="${joinUrl}"
                   style="display: inline-block; background-color: #2563eb; color: #ffffff; padding: 16px 40px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px;">
                  Join Competition
                </a>
              </div>

              <!-- Sign Off -->
              <p style="color: #64748b; font-size: 14px; margin: 0; line-height: 1.5;">
                Good luck!<br>
                The LMS Local Team
              </p>

            </div>

            <!-- Footer -->
            <div style="background-color: #f8fafc; padding: 20px 30px; border-top: 1px solid #e2e8f0;">
              <p style="color: #94a3b8; font-size: 12px; margin: 0 0 4px 0;">
                LMS Local - Football competitions
              </p>
              <p style="color: #cbd5e1; font-size: 11px; margin: 0 0 8px 0;">
                ${email}
              </p>
              <p style="margin: 0;">
                <a href="${unsubscribeUrl}" style="color: #94a3b8; font-size: 11px; text-decoration: underline;">
                  Unsubscribe from competition announcements
                </a>
              </p>
            </div>

          </div>
        </body>
      </html>
    `;

    // Plain text version for email clients that don't support HTML
    const textContent = `
New Competition: ${competition_name} - LMS Local

Hi ${firstName(user_display_name)},

A new Last Man Standing competition is starting and you're invited to join!

COMPETITION: ${competition_name}
ACCESS CODE: ${access_code}

HOW TO JOIN:
1. Visit LMS Local: ${joinUrl}
2. Enter access code: ${access_code}
3. Make your pick and you're in!

Good luck!
The LMS Local Team

---
LMS Local - Football competitions
${email}

Unsubscribe from competition announcements: ${unsubscribeUrl}
    `;

    // Send email via Resend (uses sendEmail wrapper for test override)
    const result = await sendEmail({
      from: `${process.env.EMAIL_NAME} <${process.env.EMAIL_FROM}>`,
      to: [email],
      subject: `New Competition: ${competition_name} - LMS Local`,
      html: htmlContent,
      text: textContent,
      headers: {
        'X-Entity-Ref-ID': email_tracking_id, // For webhook correlation
      },
      tags: [
        { name: 'email_type', value: 'competition_announcement' },
        { name: 'competition_id', value: String(competition_id) }
      ]
    });

    return readSendResult(result);

  } catch (error) {
    console.error('Failed to send competition announcement email:', error);
    return {
      success: false,
      error: error.message
    };
  }
};

/**
 * Send a message from the public contact form to the LMSLocal inbox.
 * replyTo is set to the sender so a reply goes straight back to them.
 * @param {object} message - { name, email, subject, body }
 */
const sendContactMessage = async (message) => {
  const { name, email, subject, body } = message;
  const escape = (v) => String(v || '').replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));

  const htmlContent = `
    <!DOCTYPE html>
    <html>
      <head><meta charset="utf-8"><title>Contact message - LMSLocal</title></head>
      <body style="font-family: Arial, sans-serif; line-height: 1.6; margin: 0; padding: 20px; background-color: #f4f4f4;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 24px;">
          <h1 style="margin: 0 0 4px 0; font-size: 20px; color: #1C2620;">Contact message</h1>
          <p style="margin: 0 0 20px 0; color: #6b7280; font-size: 14px;">Sent from the help centre</p>
          <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
            <tr><td style="padding: 6px 0; color: #6b7280; width: 90px;">From</td><td style="padding: 6px 0;">${escape(name)}</td></tr>
            <tr><td style="padding: 6px 0; color: #6b7280;">Email</td><td style="padding: 6px 0;"><a href="mailto:${escape(email)}">${escape(email)}</a></td></tr>
            <tr><td style="padding: 6px 0; color: #6b7280;">About</td><td style="padding: 6px 0;">${escape(subject)}</td></tr>
          </table>
          <div style="margin-top: 20px; padding: 16px; background: #f9fafb; border-left: 3px solid #C8341E; white-space: pre-wrap;">${escape(body)}</div>
        </div>
      </body>
    </html>
  `;

  const result = await sendEmail({
    from: `${process.env.EMAIL_NAME} <${process.env.EMAIL_FROM}>`,
    to: ['lmslocal8@gmail.com'],
    replyTo: email,
    subject: `Contact: ${subject} - ${name}`,
    html: htmlContent
  });

  return readSendResult(result);
};

module.exports = {
  // Exported for one-off sends run as scripts (e.g. inviting past players to a new competition),
  // so they still pass the opt-out check and go through the one exit. App code keeps using the
  // catalog pipeline.
  deliver,
  sendVerificationEmail,
  sendPasswordResetEmail,
  sendPaymentConfirmationEmail,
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
  buildJoinBlockedEmail,
  sendJoinBlockedEmail,
  buildCreatedCompEmail,
  sendCreatedCompEmail,
  buildWelcomeCompetitionEmail,
  sendWelcomeCompetitionEmail,
  buildShareReminderEmail,
  sendShareReminderEmail,
  buildGameStartReminderEmail,
  sendGameStartReminderEmail,
  buildFixtureReminderEmail,
  sendFixtureReminderEmail,
  buildResultReminderEmail,
  sendResultReminderEmail,
  buildGameCompleteEmail,
  sendGameCompleteEmail,
  buildRoundOverEmail,
  // The emails' opening lines, shared with the pushes that go with them (services/emailPush.js).
  lmsRoundOverResultLine,
  matchdayRoundOverResultLine,
  roundOverBundleIntro,
  lmsGameCompleteLines,
  matchdayGameCompleteLines,
  sendRoundOverEmail,
  buildHintEmail,
  sendHintEmail,
  buildBroadcastEmail,
  sendBroadcastEmail,
  sendOrganiserTipEmail,
  sendOnboardingNotification,
  sendOnboardingConfirmation,
  sendCompetitionAnnouncementEmail,
  sendContactMessage
};