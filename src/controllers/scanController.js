/**
 * DeskBuddy V2 — Scan Controller
 *
 * Phase 06: Core QR scan — cryptographically verified, atomically recorded, fully audited.
 *
 * POST /api/events/:eventId/checkpoints/:checkpointId/scan
 *
 * Flow:
 *  1. Decrypt QR token with event.qr_secret
 *  2. Verify token.event_id matches URL param eventId
 *  3. Atomic upsert into participant_checkpoints (ON CONFLICT ... WHERE completed = false)
 *  4. Always INSERT into scan_logs — append-only, even for duplicates
 *  5. Return { participant_name, already_completed, scanned_at }
 *
 * Security:
 *  - scanned_by = req.user.id from JWT — never from body
 *  - Requires authenticateToken + requireEventAccess
 *
 * V1 code preserved in scanController.v1.bak.js — do not delete.
 */

const { z } = require('zod');
const prisma = require('../config/db');
const logger = require('../utils/logger');
const { ValidationError, NotFoundError } = require('../utils/errors');
const { decryptQRToken } = require('../services/qrService');

// ── Zod Schema ──────────────────────────────────────────────────

const scanSchema = z.object({
  qr_token: z.string().min(1, 'qr_token is required'),
});

// ── Handler: handleScan ─────────────────────────────────────────

const handleScan = async (req, res, next) => {
  try {
    const { eventId, checkpointId } = req.params;
    const { qr_token } = req.body;
    const scannedBy = req.user.id; // from JWT — never from body

    // 1. Fetch event qr_secret
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { id: true, qr_secret: true, is_active: true },
    });

    if (!event) {
      throw new NotFoundError('Event not found');
    }

    if (!event.is_active) {
      throw new ValidationError('Event is no longer active');
    }

    // 2. Verify checkpoint belongs to this event
    const checkpoint = await prisma.checkpoint.findUnique({
      where: { id: checkpointId },
      select: { id: true, event_id: true, name: true },
    });

    if (!checkpoint) {
      throw new NotFoundError('Checkpoint not found');
    }

    if (checkpoint.event_id !== eventId) {
      throw new ValidationError('Checkpoint does not belong to this event');
    }

    // 3. Decrypt QR token
    let payload;
    try {
      payload = decryptQRToken(qr_token, event.qr_secret);
    } catch {
      throw new ValidationError('Invalid or tampered QR code');
    }

    // 4. Verify token.event_id matches URL eventId
    if (payload.event_id !== eventId) {
      throw new ValidationError('QR code does not belong to this event');
    }

    // 5. Verify participant exists
    const participant = await prisma.participant.findUnique({
      where: { id: payload.participant_id },
      select: { id: true, name: true, event_id: true, visitor_count: true },
    });

    if (!participant) {
      throw new NotFoundError('Participant not found');
    }

    if (participant.event_id !== eventId) {
      throw new ValidationError('Participant does not belong to this event');
    }

    // 6. Atomic upsert: INSERT ... ON CONFLICT (participant_id, checkpoint_id)
    //    DO UPDATE SET completed = true, completed_at = now(), completed_by = scanned_by
    //    but only when previously not completed (WHERE completed = false).
    //    If already completed, the CASE keeps original values.
    //
    //    RETURNING (xmax = 0) AS was_inserted detects:
    //      true  → brand-new row (INSERT succeeded)
    //      false → conflict hit (UPDATE branch, may or may not have changed values)
    const now = new Date();

    const upsertResult = await prisma.$queryRaw`
      INSERT INTO participant_checkpoints (id, participant_id, checkpoint_id, completed, completed_at, completed_by)
      VALUES (gen_random_uuid(), ${participant.id}::uuid, ${checkpointId}::uuid, true, ${now}::timestamptz, ${scannedBy}::uuid)
      ON CONFLICT (participant_id, checkpoint_id)
      DO UPDATE SET
        completed    = true,
        completed_at = CASE WHEN participant_checkpoints.completed = false THEN ${now}::timestamptz ELSE participant_checkpoints.completed_at END,
        completed_by = CASE WHEN participant_checkpoints.completed = false THEN ${scannedBy}::uuid   ELSE participant_checkpoints.completed_by END
      RETURNING (xmax = 0) AS was_inserted, completed_at
    `;

    // Determine if this was a duplicate (participant already completed this checkpoint)
    const wasInserted = upsertResult[0]?.was_inserted;
    const returnedAt = upsertResult[0]?.completed_at;
    // If the row existed AND completed_at didn't change to `now`, it's a duplicate
    const wasDuplicate = !wasInserted && returnedAt?.getTime() !== now.getTime();

    // 7. Always INSERT into scan_logs — append-only, never skip
    await prisma.scanLog.create({
      data: {
        participant_id: participant.id,
        checkpoint_id: checkpointId,
        scanned_by: scannedBy,
        was_duplicate: wasDuplicate,
        scanned_at: now,
      },
    });

    logger.info('QR scan processed', {
      eventId,
      checkpointId,
      participantId: participant.id,
      participantName: participant.name,
      scannedBy,
      wasDuplicate,
    });

    // 8. Return response
    res.json({
      participant_name: participant.name,
      visitor_count: participant.visitor_count,
      already_completed: wasDuplicate,
      scanned_at: now.toISOString(),
      checkpoint_name: checkpoint.name,
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  handleScan,
  scanSchema,
};
