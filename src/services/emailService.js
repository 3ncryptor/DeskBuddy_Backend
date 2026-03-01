/**
 * DeskBuddy V2 — Email Service
 *
 * Phase 05: Send QR code emails to registered participants.
 *
 * Changes from V1:
 * - Generic event template (V1 was Rishihood University-specific)
 * - QR image attached inline via CID (V1 used plain attachment)
 * - Correct QR colours: dark #000000, light #ffffff (V1 had these INVERTED)
 * - Uses qrService.generateQRImage() (V1 generated QR here, duplicating logic)
 * - Updates participant.email_sent + email_sent_at on success (V1 never tracked)
 * - Uses env.js config (V1 read raw process.env)
 *
 * V1 code preserved in emailService.v1.bak.js — do not delete.
 */

const nodemailer = require('nodemailer');
const handlebars = require('handlebars');
const logger = require('../utils/logger');
const env = require('../config/env');
const prisma = require('../config/db');
const { generateQRImage } = require('./qrService');

// ── Handlebars HTML Template ────────────────────────────────────
// Generic event template — works for any event, not just one university.

const emailTemplateSource = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>{{eventName}} — Your QR Code</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f7f9;font-family:'Segoe UI',Arial,Helvetica,sans-serif;">
  <table align="center" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:30px auto;background-color:#ffffff;border:1px solid #e0e0e0;border-radius:12px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.06);">

    <!-- Header bar -->
    <tr>
      <td style="background-color:#1a1a2e;padding:24px 30px;">
        <h1 style="margin:0;color:#ffffff;font-size:20px;font-weight:600;letter-spacing:0.5px;">
          {{eventName}}
        </h1>
      </td>
    </tr>

    <!-- Body -->
    <tr>
      <td style="padding:30px;">

        <!-- Greeting -->
        <p style="color:#333;font-size:16px;line-height:1.6;margin:0 0 20px;">
          Hi <strong>{{participantName}}</strong>,
        </p>

        <p style="color:#555;font-size:14px;line-height:1.7;margin:0 0 24px;">
          You have been successfully registered for <strong>{{eventName}}</strong>.
          Please find your personal QR code below — you will need it at every checkpoint during the event.
        </p>

        <!-- QR Code (inline CID image) -->
        <div style="text-align:center;margin:0 0 24px;">
          <div style="display:inline-block;padding:16px;background-color:#f9f9f9;border:1px solid #eee;border-radius:8px;">
            <img src="cid:qr-code" alt="Your QR Code" width="250" height="250" style="display:block;" />
          </div>
        </div>

        <!-- Instructions -->
        <div style="background-color:#f0f4ff;padding:16px 20px;border-radius:8px;border-left:4px solid #4361ee;margin:0 0 24px;">
          <p style="color:#333;font-size:14px;font-weight:600;margin:0 0 8px;">Important:</p>
          <ul style="color:#555;font-size:13px;line-height:1.7;margin:0;padding-left:18px;">
            <li>Keep this QR code accessible on your phone at all times.</li>
            <li>You will scan this code at every checkpoint during the event.</li>
            <li>Do not share your QR code with anyone else.</li>
          </ul>
        </div>

        {{#if studentId}}
        <p style="color:#777;font-size:13px;margin:0 0 8px;">
          <strong>Student ID:</strong> {{studentId}}
        </p>
        {{/if}}

        <p style="color:#555;font-size:14px;line-height:1.7;margin:24px 0 0;">
          See you at the event!<br>
          <strong>— The Organising Team</strong>
        </p>
      </td>
    </tr>

    <!-- Footer -->
    <tr>
      <td style="background-color:#f9f9f9;padding:16px 30px;border-top:1px solid #eee;">
        <p style="color:#999;font-size:12px;text-align:center;margin:0;">
          This is an automated email from DeskBuddy. Please do not reply directly to this message.
        </p>
      </td>
    </tr>

  </table>
</body>
</html>
`;

const compiledTemplate = handlebars.compile(emailTemplateSource);

// ── SMTP Transporter (singleton) ────────────────────────────────

let _transporter = null;

const getTransporter = () => {
  if (_transporter) return _transporter;

  _transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    auth: {
      user: env.SMTP_USER,
      pass: env.SMTP_PASSWORD,
    },
    connectionTimeout: 60000,
    greetingTimeout: 30000,
    socketTimeout: 60000,
  });

  return _transporter;
};

// ── sendQREmail ─────────────────────────────────────────────────
/**
 * Send a QR code email to a single participant.
 *
 * @param {Object} participant - Must have: id, name, email, qr_token. May have: student_id.
 * @param {Object} event       - Must have: id, name.
 * @returns {Promise<void>}
 *
 * On success: updates participant.email_sent = true, email_sent_at = now().
 * On failure: logs error, does NOT throw (caller is fire-and-forget).
 */
const sendQREmail = async (participant, event) => {
  const logCtx = { participantId: participant.id, email: participant.email, eventId: event.id };

  try {
    if (!participant.email) {
      logger.warn('sendQREmail skipped — no email address', logCtx);
      return;
    }

    if (!participant.qr_token) {
      logger.warn('sendQREmail skipped — no qr_token', logCtx);
      return;
    }

    // Generate QR image buffer (dark #000000, light #ffffff — correct colours!)
    const qrBuffer = await generateQRImage(participant.qr_token);

    // Compile HTML
    const html = compiledTemplate({
      eventName: event.name,
      participantName: participant.name,
      studentId: participant.student_id || null,
    });

    // Build mail options with CID inline attachment
    const mailOptions = {
      from: env.SMTP_FROM,
      to: participant.email,
      subject: `${event.name} — Your QR Code`,
      html,
      attachments: [
        {
          filename: 'qr-code.png',
          content: qrBuffer,
          contentType: 'image/png',
          cid: 'qr-code', // referenced as src="cid:qr-code" in the template
        },
      ],
    };

    const transporter = getTransporter();
    const result = await transporter.sendMail(mailOptions);

    logger.info('QR email sent', { ...logCtx, messageId: result.messageId });

    // Update participant: email_sent = true, email_sent_at = now()
    await prisma.participant.update({
      where: { id: participant.id },
      data: {
        email_sent: true,
        email_sent_at: new Date(),
      },
    });

    logger.info('Participant email_sent flag updated', logCtx);
  } catch (error) {
    logger.error('sendQREmail failed', { ...logCtx, error: error.message, stack: error.stack });
    // Re-throw so callers (bulk import, etc.) can track failures accurately
    throw error;
  }
};

// ── testSMTPConnection ──────────────────────────────────────────
/**
 * Verify SMTP credentials. Useful for health-check or admin UI.
 */
const testSMTPConnection = async () => {
  try {
    const transporter = getTransporter();
    await transporter.verify();
    logger.info('SMTP connection verified successfully');
    return { success: true, message: 'SMTP connection verified' };
  } catch (error) {
    logger.error('SMTP connection verification failed', { error: error.message });
    return { success: false, error: error.message };
  }
};

module.exports = {
  sendQREmail,
  testSMTPConnection,
};
