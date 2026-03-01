/**
 * DeskBuddy V2 — Webhook Controller
 *
 * Phase 04: External registration forms POST participant data via HMAC-signed webhook.
 *
 * Security flow:
 *  1. Raw body arrives (express.raw middleware, NOT express.json)
 *  2. Compute HMAC-SHA256 of raw body using event.webhook_secret
 *  3. Compare to X-Webhook-Signature header with crypto.timingSafeEqual
 *  4. Parse body as JSON only after HMAC is verified
 *  5. Idempotency check on (event_id, idempotency_key)
 *  6. Validate: name required, extra fields in event.optional_fields
 *  7. Insert participant, generate encrypted QR, dispatch email (fire-and-forget)
 */

const crypto = require('crypto');
const prisma = require('../config/db');
const logger = require('../utils/logger');
const { UnauthorizedError, ValidationError, NotFoundError } = require('../utils/errors');
const { encryptQRPayload } = require('../services/qrService');

/**
 * POST /api/webhook/:eventId
 *
 * req.body is a raw Buffer (from express.raw middleware).
 * X-Webhook-Signature header contains the HMAC-SHA256 hex digest.
 */
const handleWebhook = async (req, res, next) => {
  try {
    const { eventId } = req.params;

    // 1. Fetch the event (need webhook_secret, optional_fields, qr_secret)
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: {
        id: true,
        name: true,
        webhook_secret: true,
        optional_fields: true,
        qr_secret: true,
        is_active: true,
      },
    });

    if (!event) {
      throw new NotFoundError('Event not found');
    }

    if (!event.is_active) {
      throw new ValidationError('Event is no longer active');
    }

    // 2. Verify HMAC-SHA256 signature
    const signature = req.headers['x-webhook-signature'];
    if (!signature) {
      throw new UnauthorizedError('Missing webhook signature');
    }

    const rawBody = req.body; // Buffer from express.raw()
    const expectedHmac = crypto
      .createHmac('sha256', event.webhook_secret)
      .update(rawBody)
      .digest('hex');

    // Constant-time comparison to prevent timing attacks
    const sigBuffer = Buffer.from(signature, 'hex');
    const expectedBuffer = Buffer.from(expectedHmac, 'hex');

    if (sigBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(sigBuffer, expectedBuffer)) {
      logger.warn('Webhook HMAC verification failed', { eventId });
      throw new UnauthorizedError('Invalid webhook signature');
    }

    // 3. Parse JSON body (only after HMAC verified)
    let body;
    try {
      body = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new ValidationError('Invalid JSON body');
    }

    // 4. Validate: name is required
    if (!body.name || typeof body.name !== 'string' || body.name.trim().length === 0) {
      throw new ValidationError('Participant name is required');
    }

    // 5. Check idempotency_key — if already exists, return 200
    if (body.idempotency_key) {
      const existing = await prisma.participant.findUnique({
        where: {
          event_id_idempotency_key: {
            event_id: eventId,
            idempotency_key: body.idempotency_key,
          },
        },
        select: { id: true },
      });

      if (existing) {
        logger.info('Webhook idempotency hit — participant already exists', {
          eventId,
          idempotencyKey: body.idempotency_key,
          participantId: existing.id,
        });
        return res.status(200).json({
          message: 'Participant already registered',
          participant_id: existing.id,
        });
      }
    }

    // 6. Validate extra fields against event.optional_fields
    const knownFields = ['name', 'email', 'student_id', 'idempotency_key', 'visitor_count'];
    const optionalFieldsAllowed = event.optional_fields || [];

    const extraFields = Object.keys(body).filter(
      (key) => !knownFields.includes(key) && !optionalFieldsAllowed.includes(key)
    );

    if (extraFields.length > 0) {
      throw new ValidationError(
        `Unrecognised fields: ${extraFields.join(', ')}. Allowed optional fields: ${optionalFieldsAllowed.join(', ') || 'none'}`
      );
    }

    // 7. Build participant_data JSONB from optional fields
    const participantData = {};
    for (const field of optionalFieldsAllowed) {
      if (body[field] !== undefined) {
        participantData[field] = body[field];
      }
    }

    // 8. Generate encrypted QR token
    const qrPayload = {
      participant_id: null, // will be set after insert
      event_id: eventId,
      issued_at: new Date().toISOString(),
    };

    // We need participant_id first, so we'll do a two-step: create then update qr_token
    const participant = await prisma.participant.create({
      data: {
        event_id: eventId,
        name: body.name.trim(),
        email: body.email || null,
        student_id: body.student_id || null,
        participant_data: Object.keys(participantData).length > 0 ? participantData : undefined,
        visitor_count: typeof body.visitor_count === 'number' ? body.visitor_count : 0,
        idempotency_key: body.idempotency_key || null,
      },
    });

    // Now encrypt the QR payload with the actual participant_id
    qrPayload.participant_id = participant.id;
    const qrToken = encryptQRPayload(qrPayload, event.qr_secret);

    // Update participant with the QR token
    await prisma.participant.update({
      where: { id: participant.id },
      data: { qr_token: qrToken },
    });

    logger.info('Participant registered via webhook', {
      eventId,
      participantId: participant.id,
      name: participant.name,
    });

    // 9. Dispatch QR email asynchronously (fire-and-forget)
    //    Lazy-require to avoid circular dependency and allow Phase 05 to be built independently
    if (participant.email) {
      setImmediate(async () => {
        try {
          const { sendQREmail } = require('../services/emailService');
          await sendQREmail(
            { ...participant, qr_token: qrToken },
            event
          );
        } catch (emailError) {
          logger.error('Async QR email dispatch failed', {
            participantId: participant.id,
            error: emailError.message,
          });
        }
      });
    }

    // 10. Return 201 immediately — don't wait for email
    res.status(201).json({
      message: 'Participant registered successfully',
      participant_id: participant.id,
    });
  } catch (error) {
    next(error);
  }
};

module.exports = { handleWebhook };
