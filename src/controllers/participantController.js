/**
 * DeskBuddy V2 — Participant Controller
 *
 * Phase 05: Fallback email resend
 * Phase 07: Participant CRUD with checkpoint status (SQL-native aggregation)
 *
 * Endpoints:
 *  POST /api/events/:eventId/resend-email                     — Phase 05 (requireEventAccess)
 *  GET  /api/events/:eventId/participants                      — Phase 07 (requireAdminRole)
 *  GET  /api/events/:eventId/participants/:participantId       — Phase 07 (requireAdminRole)
 *  PUT  /api/events/:eventId/participants/:participantId       — Phase 07 (requireAdminRole)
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

const updateParticipantSchema = z.object({
  name: z.string().min(1).optional(),
  email: z.string().email().optional(),
  student_id: z.string().optional(),
  visitor_count: z.number().int().min(0).optional(),
  participant_data: z.record(z.string(), z.any()).optional(),
});

// ── Handler: resendEmail (Phase 05) ─────────────────────────────
/**
 * POST /api/events/:eventId/resend-email
 *
 * Body: { participant_id }
 * Requires: authenticateToken + requireEventAccess (volunteer or admin can resend)
 */
const resendEmail = async (req, res, next) => {
  try {
    const { eventId } = req.params;
    const { participant_id } = req.body;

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

    if (!participant) throw new NotFoundError('Participant not found');
    if (participant.event_id !== eventId) throw new ValidationError('Participant does not belong to this event');
    if (!participant.email) throw new ValidationError('Participant has no email address');
    if (!participant.qr_token) throw new ValidationError('Participant has no QR token — registration may be incomplete');

    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { id: true, name: true },
    });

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

// ── Handler: getParticipants (Phase 07) ─────────────────────────
/**
 * GET /api/events/:eventId/participants?page=1&limit=25&search=
 *
 * Returns paginated participants with a checkpoint_status object
 * built entirely in SQL using CROSS JOIN + LEFT JOIN + jsonb_object_agg.
 * Zero JavaScript aggregation loops.
 *
 * Requires: authenticateToken + requireAdminRole
 */
const getParticipants = async (req, res, next) => {
  try {
    const { eventId } = req.params;
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 25));
    const offset = (page - 1) * limit;
    const search = req.query.search?.trim() || '';

    // Verify event exists
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { id: true },
    });
    if (!event) throw new NotFoundError('Event not found');

    // Total count for pagination
    let totalCount;
    if (search) {
      const countResult = await prisma.$queryRaw`
        SELECT COUNT(*)::int AS total
        FROM participants
        WHERE event_id = ${eventId}::uuid
          AND (name ILIKE ${'%' + search + '%'} OR email ILIKE ${'%' + search + '%'} OR student_id ILIKE ${'%' + search + '%'})
      `;
      totalCount = countResult[0]?.total || 0;
    } else {
      const countResult = await prisma.$queryRaw`
        SELECT COUNT(*)::int AS total
        FROM participants
        WHERE event_id = ${eventId}::uuid
      `;
      totalCount = countResult[0]?.total || 0;
    }

    // Participants with checkpoint status — all aggregation in SQL
    // CROSS JOIN pairs every participant with every checkpoint for this event.
    // LEFT JOIN participant_checkpoints gets completion status.
    // jsonb_object_agg builds { "Checkpoint Name": { completed, completed_at } }
    let participants;
    if (search) {
      participants = await prisma.$queryRaw`
        SELECT
          p.id,
          p.name,
          p.email,
          p.student_id,
          p.participant_data,
          p.visitor_count,
          p.qr_token IS NOT NULL AS has_qr,
          p.email_sent,
          p.email_sent_at,
          p.created_at,
          COALESCE(
            jsonb_object_agg(
              c.name,
              jsonb_build_object('completed', COALESCE(pc.completed, false), 'completed_at', pc.completed_at)
            ) FILTER (WHERE c.id IS NOT NULL),
            '{}'::jsonb
          ) AS checkpoint_status
        FROM participants p
        CROSS JOIN checkpoints c
        LEFT JOIN participant_checkpoints pc
          ON pc.participant_id = p.id AND pc.checkpoint_id = c.id
        WHERE p.event_id = ${eventId}::uuid
          AND c.event_id = ${eventId}::uuid
          AND (p.name ILIKE ${'%' + search + '%'} OR p.email ILIKE ${'%' + search + '%'} OR p.student_id ILIKE ${'%' + search + '%'})
        GROUP BY p.id
        ORDER BY p.created_at DESC
        LIMIT ${limit} OFFSET ${offset}
      `;
    } else {
      participants = await prisma.$queryRaw`
        SELECT
          p.id,
          p.name,
          p.email,
          p.student_id,
          p.participant_data,
          p.visitor_count,
          p.qr_token IS NOT NULL AS has_qr,
          p.email_sent,
          p.email_sent_at,
          p.created_at,
          COALESCE(
            jsonb_object_agg(
              c.name,
              jsonb_build_object('completed', COALESCE(pc.completed, false), 'completed_at', pc.completed_at)
            ) FILTER (WHERE c.id IS NOT NULL),
            '{}'::jsonb
          ) AS checkpoint_status
        FROM participants p
        CROSS JOIN checkpoints c
        LEFT JOIN participant_checkpoints pc
          ON pc.participant_id = p.id AND pc.checkpoint_id = c.id
        WHERE p.event_id = ${eventId}::uuid
          AND c.event_id = ${eventId}::uuid
        GROUP BY p.id
        ORDER BY p.created_at DESC
        LIMIT ${limit} OFFSET ${offset}
      `;
    }

    res.json({
      participants,
      pagination: {
        page,
        limit,
        total: totalCount,
        pages: Math.ceil(totalCount / limit),
      },
    });
  } catch (error) {
    next(error);
  }
};

// ── Handler: getParticipant (Phase 07) ──────────────────────────
/**
 * GET /api/events/:eventId/participants/:participantId
 *
 * Single participant with full scan history (scan_logs joined with users for volunteer name).
 * Requires: authenticateToken + requireAdminRole
 */
const getParticipant = async (req, res, next) => {
  try {
    const { eventId, participantId } = req.params;

    const participant = await prisma.participant.findUnique({
      where: { id: participantId },
      include: {
        participant_checkpoints: {
          include: {
            checkpoint: { select: { name: true, position: true } },
            completedBy: { select: { name: true, email: true } },
          },
          orderBy: { checkpoint: { position: 'asc' } },
        },
        scan_logs: {
          include: {
            checkpoint: { select: { name: true } },
            scanner: { select: { name: true, email: true } },
          },
          orderBy: { scanned_at: 'desc' },
        },
      },
    });

    if (!participant) throw new NotFoundError('Participant not found');
    if (participant.event_id !== eventId) throw new ValidationError('Participant does not belong to this event');

    // Strip qr_token from response (sensitive)
    const { qr_token, ...safeParticipant } = participant;
    safeParticipant.has_qr = !!qr_token;

    res.json({ participant: safeParticipant });
  } catch (error) {
    next(error);
  }
};

// ── Handler: updateParticipant (Phase 07) ───────────────────────
/**
 * PUT /api/events/:eventId/participants/:participantId
 *
 * JSONB merge update: participant_data = participant_data || $1
 * Plus top-level field updates (name, email, student_id, visitor_count).
 * Requires: authenticateToken + requireAdminRole
 */
const updateParticipant = async (req, res, next) => {
  try {
    const { eventId, participantId } = req.params;
    const updates = req.body;

    // Verify participant exists and belongs to this event
    const existing = await prisma.participant.findUnique({
      where: { id: participantId },
      select: { id: true, event_id: true, participant_data: true },
    });

    if (!existing) throw new NotFoundError('Participant not found');
    if (existing.event_id !== eventId) throw new ValidationError('Participant does not belong to this event');

    // Build Prisma update data
    const data = {};

    if (updates.name !== undefined) data.name = updates.name;
    if (updates.email !== undefined) data.email = updates.email;
    if (updates.student_id !== undefined) data.student_id = updates.student_id;
    if (updates.visitor_count !== undefined) data.visitor_count = updates.visitor_count;

    // JSONB merge for participant_data
    if (updates.participant_data !== undefined) {
      const current = (existing.participant_data || {});
      data.participant_data = { ...current, ...updates.participant_data };
    }

    if (Object.keys(data).length === 0) {
      throw new ValidationError('No valid fields to update');
    }

    const updated = await prisma.participant.update({
      where: { id: participantId },
      data,
      select: {
        id: true,
        name: true,
        email: true,
        student_id: true,
        participant_data: true,
        visitor_count: true,
        email_sent: true,
        email_sent_at: true,
        created_at: true,
      },
    });

    logger.info('Participant updated', {
      participantId,
      eventId,
      updatedBy: req.user.id,
      fields: Object.keys(data),
    });

    res.json({ participant: updated });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  resendEmail,
  resendEmailSchema,
  getParticipants,
  getParticipant,
  updateParticipant,
  updateParticipantSchema,
};
