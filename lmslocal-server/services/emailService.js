/*
=======================================================================================================================================
Email Service - Resend Integration
=======================================================================================================================================
Purpose: Handle email sending for verification and password reset using Resend API
=======================================================================================================================================
*/

const { Resend } = require('resend');

/* From the service that queues the email, so the tracking row and the email carry the same subject. */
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
/* SAMPLE_SIZE tells the template whether the names are everyone or only some of them. */
const {
  subjectFor: organiserRoundSubjectFor,
  subjectForData: organiserRoundSubjectForData,
  SAMPLE_SIZE: organiserRoundSampleSize
} = require('./organiserRound');
const { isOptedOut } = require('./emailPreference');
const { query } = require('../database');
const { formatUk, formatUkDate, formatUkDateTime, formatUkShort } = require('./dateFormat');

const resend = new Resend(process.env.RESEND_API_KEY);

/* Recorded on every email_send_log row, so a change of provider can be counted. */
const EMAIL_PROVIDER = 'resend';

// Where a test send is redirected. Overridable so this is not a hardcoded personal address.
const TEST_RECIPIENT = process.env.EMAIL_TEST_RECIPIENT || 'aandreou25@gmail.com';

/**
 * First word of a display name, for greetings only. Deliberately simple: anything cleverer mangles
 * real names.
 *
 * @param {string} name - display_name as stored
 * @returns {string} first word, or 'there' if there is nothing usable
 */
const firstName = (name) => {
  const first = String(name || '').trim().split(/\s+/)[0];
  return first || 'there';
};

/**
 * The single point every email leaves through, and the only place that may call Resend. A new sender
 * builds a payload and hands it here, or it skips the opt-out check.
 *
 * @param {object} emailData - payload for resend.emails.send
 * @param {object} [options]
 * @param {boolean} [options.testMode] - redirect to the test address instead of the real one
 * @param {string} [options.testRecipient] - override the test address
 */
const deliver = async (emailData, options = {}) => {
  const { testMode = false, testRecipient = TEST_RECIPIENT } = options;

  /*
  Checked here as well as in the candidate queries, because somebody can unsubscribe after being
  queued. A payload with no email_type tag is transactional and always sent. Applies in test mode too.
  */
  const recipient = Array.isArray(emailData.to) ? emailData.to[0] : emailData.to;
  const emailType = emailData.tags?.find((t) => t.name === 'email_type')?.value || null;
  const taggedCompetition = emailData.tags?.find((t) => t.name === 'competition_id')?.value;
  const competitionId = taggedCompetition ? Number(taggedCompetition) : null;

  if (emailType && (await isOptedOut(recipient, emailType, competitionId))) {
    console.log('Suppressed - recipient opted out:', { email_type: emailType, competition_id: competitionId });
    return { suppressed: true, reason: 'opted_out' };
  }

  /* We send from a noreply address, so replies need somewhere to go. The contact form sets its own. */
  /*
  No real email with a link to this machine (2026-11-29): a send from a local server once reached real
  players with localhost links. Test copies still go. Returned in Resend's error shape, so callers
  record a failure.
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

  /* Marked in the subject, so a test copy can be told from a real one in the same inbox. */
  const payload = testMode
    ? { ...emailData, to: [testRecipient], subject: `[TEST] ${emailData.subject}` }
    : emailData;

  const result = await resend.emails.send(payload);

  await recordSend({ emailType, testMode, result });

  return result;
};

/*
One row on email_send_log per provider call, for the volume counter.

Written after the call, so it records what happened. Never throws: the email has gone, and an error
here could cause a second send. Pruned after 90 days by scripts/prune-email-send-log.js.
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

/* Older senders use this name. New code should call deliver. */
const sendEmail = async (emailData, options = {}) => deliver(emailData, options);

/*
UK PECR requires marketing mail to identify the sender. Keep in step with
lmslocal-web/src/components/public/PublicFooter.tsx.
*/
const COMPANY = {
  name: 'Noodev8 Ltd',
  number: '16222537',
  address: '3 Cumberland Place, Welshpool, SY21 7SB'
};

/**
 * The footer every email ends with: who we are, and how to stop receiving this.
 *
 * @param {string|null} unsubscribeUrl - omit for transactional mail, which is not unsubscribable
 * @returns {{html: string, text: string}}
 */
/**
 * The note above the footer on emails sent "as" the organiser. Players reply to these thinking they
 * reach the organiser, but replies come to us.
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
 * Turn a Resend response into a result callers can trust. Resend RESOLVES with an error rather than
 * throwing, so a rejected send looks like a success unless error is checked. The id is at data.id.
 */
const readSendResult = (result) => {
  /* Unsubscribed: neither sent nor failed. Marked as failed, the queue would keep retrying it. */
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

    /* No email_type tag: account mail must reach people who have muted everything else. */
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

/* Shared by the single and bundled reminders, so they cannot drift. */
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

/* One competition's section, in its own game's words (docs/matchday.md §2). */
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

/* One competition's line in a reminder covering several. No fixtures: the app has them. */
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
 * The person-level reminder: one Matchday competition, or several of either game.
 *
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/pickReminder.js, with `items`
 */
const buildBundledReminderEmail = (email, templateData) => {
  const { user_display_name, items, competition_id, round_id, email_tracking_id, unsubscribe } = templateData;
  const footer = buildEmailFooter(unsubscribe?.url || null);
  const single = items.length === 1;

  /*
  One competition gets the full section, more than one a line each (Andreas, 2026-11-26), so the email
  stays short however many there are.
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

  /* With two organisers, neither can sign the whole email. */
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
 * Build the pick reminder without sending it. Separate from the send so the admin preview shows the
 * real email.
 *
 * @param {string} email - recipient, shown in the plain-text footer
 * @param {object} templateData - as built by services/pickReminder.js
 * @returns {{subject: string, html: string, text: string, from: string, headers: object, tags: object[]}}
 */
const buildPickReminderEmail = (email, templateData) => {
  /* With items it is the person-level reminder; without, one LMS competition. */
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
      /* Absent only if the account has no token; the links are then left out. */
      unsubscribe
    } = templateData;

    const unsubscribeUrl = unsubscribe?.url || null;
    const footer = buildEmailFooter(unsubscribeUrl);

    /* Europe/London, never the server's clock, or summer deadlines are an hour out. */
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
        /* Gmail and Yahoo require this of bulk senders, as well as the footer link. */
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
 * Build the Join LMS welcome without sending it. One template for players and organisers: how somebody
 * signed up says little about what they will do next.
 *
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/joinLms.js
 * @returns {{subject: string, html: string, text: string, from: string, headers: object, tags: object[]}}
 */
const buildJoinLmsEmail = (email, templateData) => {
  const {
    user_display_name,
    email_tracking_id,
    /* Absent only if the account has no token; the links are then left out. */
    unsubscribe
  } = templateData;

  const footer = buildEmailFooter(unsubscribe?.url || null);

  const base = process.env.PLAYER_FRONTEND_URL;
  /* The landing page, which has the code box. There is no bare /join page. */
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
 * It asks one question and gives no advice (Andreas, 2026-08-18): we do not know why it is empty, and
 * explaining how to invite people was patronising. No join code, for the same reason. It invites a
 * reply, so it relies on EMAIL_REPLY_TO being set.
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
 * The Matchday organiser emails, report and nudge. One builder, because they share the "who has still
 * to predict" half. No guest section: Matchday has no guests.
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
 * Players who cannot pick this round (docs/allowed-teams.md §6). Listed so the organiser does not
 * wonder where they went. Older queued rows have no section, which renders as nothing.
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
 * Guests come first: only the organiser can enter their picks, and it takes a minute. "Correct at"
 * matters because players pick while the email is in flight.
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
 * Written to be forwarded to a group chat, so it is about the whole competition and never the
 * organiser's own result. The news leads; the subject already carries the deadline.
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

  /* The names after a count. Says "including" when they are only a sample. */
  const namesTail = (count, sample) => {
    if (!sample) return '.';
    return count > organiserRoundSampleSize ? `, including ${sample}.` : ` — ${sample}.`;
  };

  const outCount = last_round ? last_round.out_count : 0;
  /* The same set of people: nobody goes out between a round being processed and the next one locking. */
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
 * Leads with the demand, not the bill: somebody wanting to join is good news. Says "at least", because
 * the count misses anyone who never opened the link.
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

  /* Guarded because older queued rows do not have it. */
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
 * Build the Created Comp email without sending it. It is meant to be forwarded, so the code and join
 * link are the content.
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
  Round 1 exists: lead with its date, which is also when joining closes. Fixture service with no round
  yet: explain Ready. Organiser-managed with no round: nothing to say.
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
 * Build the Share reminder without sending it. The copy differs for an empty competition.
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

  /* Two, because the organiser's own row counts. */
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
 * Build the Game Start reminder without sending it. It hangs on one button, so it says what pressing
 * it does.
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

  /* With nobody signed up, pressing Ready would start a competition with no players. */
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
 * Build the Fixture reminder without sending it. Players are waiting, so it says how many.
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
 * Build the Result reminder without sending it. Differs when every result is entered but not
 * processed, because that organiser is one button from done.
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
 * Build a Matchday Game Complete email. A tie at the top is a SHARED WIN with every name, never "no
 * winner" (docs/matchday.md §5.3).
 *
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/gameComplete.js, game_type 'matchday'
 */
/**
 * Shared with the push, so the two cannot drift.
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
 * Build the Game Complete email without sending it. It may have no winner: a whole field can go out
 * in one round.
 *
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/gameComplete.js
 * @returns {{subject: string, html: string, text: string, from: string, headers: object, tags: object[]}}
 */
/**
 * Shared with the push, so the two cannot drift. Written out in full, because "you won" and "nobody
 * won" are different sentences.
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
  /* One message for any draw. What it means is the organiser's to decide, not ours to announce. */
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

  /* An eliminated player gets the round they went out in; a survivor gets the competition's length. */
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

/* Null once passed. Worked out at send time, because a row can be queued before lock and sent after. */
const openDeadline = (deadline) =>
  deadline && new Date(deadline) > new Date() ? deadline : null;

/* One Matchday competition's Round Over, in Matchday's words (docs/matchday.md §2). */
/**
 * Shared with the push, so the two cannot drift.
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

/* One competition's line in a Round Over covering several, linked to where the player acts next. */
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
 * The person-level Round Over: one Matchday competition in full, or a line per competition.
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
 * Build the Round Over email without sending it. In the order a player cares: me, everyone else, what
 * I do next.
 *
 * @param {string} email - recipient
 * @param {object} templateData - as built by services/roundOver.js
 * @returns {{subject: string, html: string, text: string, from: string, headers: object, tags: object[]}}
 */
/**
 * The recipient's own round in one sentence. Shared with the push, so the two cannot drift.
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
  /* With items it is the person-level email; without, one LMS competition. */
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

  /* Block 1: the recipient's own round. */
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

  /* Block 3: what happens next. The deadline is stated in full. */
  const deadlineText = next_deadline
    ? formatUk(next_deadline, {
        weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit'
      })
    : null;

  /* Worked out at send time: a row can be queued before the round locks and sent after. */
  const nextRoundLocked = next_deadline ? new Date(next_deadline) <= new Date() : false;

  /* Everything actionable hangs off this, not off survived alone. */
  const canStillPick = survived && !competition_complete && !nextRoundLocked;

  /* Only for people who can still pick from them. */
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
    /* Never state a deadline the reader cannot act on. */
    nextBody = !canStillPick
      ? `Round ${next_round_number} is under way.`
      : deadlineText
        ? `Picks close ${deadlineText}.`
        : 'Fixtures are up now.';
  }

  /*
  Block 4: the organiser's block. In this email because a second one would be lost to the quiet period.
  Shown to an organiser who is out, who still runs the competition. Does not list who has yet to pick:
  that would be stale on arrival, and the competition page has it live.
  */
  const organiserBlock = is_organiser && !competition_complete;
  /* After lock there is nobody left to chase. */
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
 * Build any hint email without sending it. The words come from services/hints.js, stored when queued.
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
 * Escape text destined for an HTML email. Needed for broadcasts, whose text is typed by hand.
 */
const escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/**
 * Build an admin broadcast without sending it. Blank lines become paragraphs and newlines become line
 * breaks; there is no other formatting.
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
 * Build a Matchday welcome: how the game works, then the first deadline if a round is open.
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
 * Build the Join Comp welcome without sending it. Rules vary by competition, so it states this one's.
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

  /* "You start with 0 lives" reads as a bug, so say what it means. */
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
  // Exported for one-off scripts, so they still pass the opt-out check. App code uses the catalog.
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