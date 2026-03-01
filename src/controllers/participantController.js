/**
 * DeskBuddy V2 — Participant Controller (Phase 05 subset)
 *
 * Fallback email resend endpoint.
 * Full participant CRUD (Phase 07) will be added later.
 */

const { z } = require('zod');
const prisma = require('../config/db');
const logger = require('../utils/logger');
const { NotFoundError, ValidationError } = require('../utils/errors');
const { sendQREmail } = require('../services/emailService');

// ── Zod Schemas ─────────────────────────────────────────────────

const resendEmailSchema = z.object({
  participant_id: z.string().uuid('participant_id must be a valid UUID'),
});

// ── Handler: resendEmail ────────────────────────────────────────
/**
 * POST /api/events/:eventId/resend-email
 *
 * Body: { participant_id }
 * Requires: authenticateToken + requireEventAccess (volunteer or admin can resend)
 *
 * Re-sends the QR code email to the participant.
 * Does NOT regenerate the QR token — uses the existing one.
 */
const resendEmail = async (req, res, next) => {
  try {
    const { eventId } = req.params;
    const { participant_id } = req.body;

    // Fetch participant + verify they belong to this event
    const participant = await prisma.participant.findUnique({
      where: { id: participant_id },
      select: {
        id: true,
        event_id: true,
        name: true,
        email: true,
        student_id: true,
        qr_token: true,
        email_sent: true,
      },
    });

    if (!participant) {
      throw new NotFoundError('Participant not found');
    }

    if (participant.event_id !== eventId) {
      throw new ValidationError('Participant does not belong to this event');
    }

    if (!participant.email) {
      throw new ValidationError('Participant has no email address');
    }

    if (!participant.qr_token) {
      throw new ValidationError('Participant has no QR token — registration may be incomplete');
    }

    // Fetch event name for the email template
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { id: true, name: true },
    });

    // Send the email (this updates email_sent + email_sent_at on success)
    await sendQREmail(participant, event);

    logger.info('Fallback email resend triggered', {
      participantId: participant.id,
      eventId,
      triggeredBy: req.user.id,
    });

    res.json({
      message: 'Email resent successfully',
      participant_id: participant.id,
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  resendEmail,
  resendEmailSchema,
};
