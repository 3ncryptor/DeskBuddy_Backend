/**
 * DeskBuddy V2 — Event Controller
 *
 * Phase 03: Multi-event management.
 * All endpoints require authenticateToken.
 * Admin-only endpoints additionally require requireAdminRole.
 *
 * Endpoints:
 *  POST   /api/events                          — create event + checkpoints (admin auto-assigned)
 *  GET    /api/events                          — list events where caller has a role
 *  GET    /api/events/:eventId                 — single event with ordered checkpoints
 *  GET    /api/events/:eventId/webhook-info    — webhook URL + secret (admin only)
 *  POST   /api/events/:eventId/volunteers      — assign volunteer (admin only)
 *  DELETE /api/events/:eventId/volunteers/:userId — remove volunteer (admin only)
 */

const crypto = require('crypto');
const { z } = require('zod');
const prisma = require('../config/db');
const logger = require('../utils/logger');
const { NotFoundError, ConflictError } = require('../utils/errors');

// ── Zod Schemas ─────────────────────────────────────────────────

const createEventSchema = z.object({
  name: z.string().min(1, 'Event name is required').trim(),
  optional_fields: z.array(z.string()).default([]),
  checkpoints: z.array(
    z.object({
      name: z.string().min(1, 'Checkpoint name is required').trim(),
      position: z.number().int().min(1, 'Position must be a positive integer'),
    }).strict()
  ).min(1, 'At least one checkpoint is required'),
}).strict();

const assignVolunteerSchema = z.object({
  userId: z.string().uuid('Invalid user ID'),
}).strict();

// ── Controllers ─────────────────────────────────────────────────

/**
 * POST /api/events
 * Creates event + checkpoints in a single Prisma transaction.
 * Auto-generates webhook_secret and qr_secret.
 * Assigns the creator as admin via event_roles.
 */
const createEvent = async (req, res, next) => {
  const { name, optional_fields, checkpoints } = req.body;

  try {
    const webhookSecret = crypto.randomBytes(32).toString('hex');
    const qrSecret = crypto.randomBytes(32).toString('hex');

    const result = await prisma.$transaction(async (tx) => {
      // 1. Create the event
      const event = await tx.event.create({
        data: {
          name,
          created_by: req.user.id,
          optional_fields,
          webhook_secret: webhookSecret,
          qr_secret: qrSecret,
        },
      });

      // 2. Bulk-insert checkpoints
      await tx.checkpoint.createMany({
        data: checkpoints.map((cp) => ({
          event_id: event.id,
          name: cp.name,
          position: cp.position,
        })),
      });

      // 3. Assign the creator as admin
      await tx.eventRole.create({
        data: {
          user_id: req.user.id,
          event_id: event.id,
          role: 'admin',
        },
      });

      // 4. Fetch back with checkpoints included
      const fullEvent = await tx.event.findUnique({
        where: { id: event.id },
        include: {
          checkpoints: { orderBy: { position: 'asc' } },
        },
      });

      return fullEvent;
    });

    logger.info('Event created', {
      eventId: result.id,
      name: result.name,
      checkpointCount: result.checkpoints.length,
      createdBy: req.user.id,
    });

    res.status(201).json({
      message: 'Event created successfully',
      event: {
        id: result.id,
        name: result.name,
        optional_fields: result.optional_fields,
        is_active: result.is_active,
        created_at: result.created_at,
        checkpoints: result.checkpoints.map((cp) => ({
          id: cp.id,
          name: cp.name,
          position: cp.position,
        })),
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/events
 * Returns all events where req.user.id has a row in event_roles.
 * Includes checkpoint count per event.
 */
const getEvents = async (req, res, next) => {
  try {
    const events = await prisma.event.findMany({
      where: {
        event_roles: {
          some: { user_id: req.user.id },
        },
      },
      include: {
        _count: { select: { checkpoints: true, participants: true } },
        event_roles: {
          where: { user_id: req.user.id },
          select: { role: true },
        },
      },
      orderBy: { created_at: 'desc' },
    });

    res.status(200).json({
      events: events.map((event) => ({
        id: event.id,
        name: event.name,
        is_active: event.is_active,
        created_at: event.created_at,
        role: event.event_roles[0]?.role || null,
        checkpoint_count: event._count.checkpoints,
        participant_count: event._count.participants,
      })),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/events/:eventId
 * Returns single event with checkpoints ordered by position ascending.
 * Requires requireEventAccess middleware.
 */
const getEvent = async (req, res, next) => {
  try {
    const event = await prisma.event.findUnique({
      where: { id: req.params.eventId },
      include: {
        checkpoints: { orderBy: { position: 'asc' } },
        _count: { select: { participants: true } },
      },
    });

    if (!event) {
      throw new NotFoundError('Event not found');
    }

    res.status(200).json({
      event: {
        id: event.id,
        name: event.name,
        optional_fields: event.optional_fields,
        is_active: event.is_active,
        created_at: event.created_at,
        participant_count: event._count.participants,
        checkpoints: event.checkpoints.map((cp) => ({
          id: cp.id,
          name: cp.name,
          position: cp.position,
        })),
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/events/:eventId/webhook-info
 * Returns webhook URL and HMAC secret. Admin only.
 */
const getWebhookInfo = async (req, res, next) => {
  try {
    const event = await prisma.event.findUnique({
      where: { id: req.params.eventId },
      select: { id: true, webhook_secret: true },
    });

    if (!event) {
      throw new NotFoundError('Event not found');
    }

    res.status(200).json({
      event_id: event.id,
      webhook_url: `/api/webhook/${event.id}`,
      webhook_secret: event.webhook_secret,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/events/:eventId/volunteers
 * Assigns a user as volunteer for the event. Admin only.
 * Body: { userId }
 */
const assignVolunteer = async (req, res, next) => {
  const { userId } = req.body;

  try {
    // Verify the target user exists
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, email: true },
    });

    if (!user) {
      throw new NotFoundError('User not found');
    }

    // Check if the user already has a role for this event
    const existingRole = await prisma.eventRole.findUnique({
      where: {
        user_id_event_id: {
          user_id: userId,
          event_id: req.params.eventId,
        },
      },
    });

    if (existingRole) {
      throw new ConflictError('User already has a role for this event');
    }

    // Assign volunteer role
    const eventRole = await prisma.eventRole.create({
      data: {
        user_id: userId,
        event_id: req.params.eventId,
        role: 'volunteer',
      },
    });

    logger.info('Volunteer assigned', {
      volunteerId: userId,
      eventId: req.params.eventId,
      assignedBy: req.user.id,
    });

    res.status(201).json({
      message: 'Volunteer assigned successfully',
      role: {
        id: eventRole.id,
        user_id: eventRole.user_id,
        event_id: eventRole.event_id,
        role: eventRole.role,
        user: { name: user.name, email: user.email },
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * DELETE /api/events/:eventId/volunteers/:userId
 * Removes a volunteer from the event. Admin only.
 */
const removeVolunteer = async (req, res, next) => {
  const { userId } = req.params;

  try {
    const eventRole = await prisma.eventRole.findUnique({
      where: {
        user_id_event_id: {
          user_id: userId,
          event_id: req.params.eventId,
        },
      },
    });

    if (!eventRole) {
      throw new NotFoundError('Volunteer role not found for this event');
    }

    if (eventRole.role !== 'volunteer') {
      throw new ConflictError('Cannot remove admin role via this endpoint');
    }

    await prisma.eventRole.delete({
      where: { id: eventRole.id },
    });

    logger.info('Volunteer removed', {
      volunteerId: userId,
      eventId: req.params.eventId,
      removedBy: req.user.id,
    });

    res.status(200).json({
      message: 'Volunteer removed successfully',
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  createEvent,
  getEvents,
  getEvent,
  getWebhookInfo,
  assignVolunteer,
  removeVolunteer,
  createEventSchema,
  assignVolunteerSchema,
};
