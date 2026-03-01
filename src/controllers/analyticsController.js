/**
 * DeskBuddy V2 — Analytics Controller
 *
 * Phase 08: SQL-native event statistics — zero JavaScript aggregation.
 *
 * Endpoints:
 *  GET /api/events/:eventId/analytics/summary   — checkpoint completion counts
 *  GET /api/events/:eventId/analytics/pending    — participants pending a checkpoint
 *
 * All numbers come from SQL aggregation via prisma.$queryRaw.
 * No JavaScript array loops.
 *
 * Middleware chain: authenticateToken → requireEventAccess
 *
 * V1 code preserved in analyticsController.v1.bak.js — do not delete.
 */

const prisma = require('../config/db');
const logger = require('../utils/logger');
const { NotFoundError, ValidationError } = require('../utils/errors');

// ── Handler: getSummary ─────────────────────────────────────────
/**
 * GET /api/events/:eventId/analytics/summary
 *
 * Returns completed + pending per checkpoint — zero JS loops.
 * Requires: authenticateToken + requireEventAccess
 */
const getSummary = async (req, res, next) => {
  try {
    const { eventId } = req.params;

    // Verify event exists
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { id: true, name: true },
    });
    if (!event) throw new NotFoundError('Event not found');

    // Total participant count (for context)
    const totalResult = await prisma.$queryRaw`
      SELECT COUNT(*)::int AS total
      FROM participants
      WHERE event_id = ${eventId}::uuid
    `;
    const totalParticipants = totalResult[0]?.total || 0;

    // Per-checkpoint summary — entirely SQL, zero JS aggregation
    const checkpoints = await prisma.$queryRaw`
      SELECT
        c.id            AS checkpoint_id,
        c.name          AS checkpoint_name,
        c.position,
        COUNT(CASE WHEN pc.completed = true THEN 1 END)::int                             AS completed_count,
        COUNT(CASE WHEN pc.completed = false OR pc.id IS NULL THEN 1 END)::int           AS pending_count
      FROM participants p
      CROSS JOIN checkpoints c
      LEFT JOIN participant_checkpoints pc
        ON pc.participant_id = p.id AND pc.checkpoint_id = c.id
      WHERE p.event_id = ${eventId}::uuid
        AND c.event_id = ${eventId}::uuid
      GROUP BY c.id, c.name, c.position
      ORDER BY c.position ASC
    `;

    logger.info('Analytics summary fetched', {
      eventId,
      totalParticipants,
      checkpointCount: checkpoints.length,
      requestedBy: req.user.id,
    });

    res.json({
      event_id: eventId,
      event_name: event.name,
      total_participants: totalParticipants,
      checkpoints,
    });
  } catch (error) {
    next(error);
  }
};

// ── Handler: getPending ─────────────────────────────────────────
/**
 * GET /api/events/:eventId/analytics/pending?checkpoint_id=<uuid>
 *
 * Returns participants who have NOT completed the given checkpoint.
 * Zero JS loops — pure SQL filtering.
 * Requires: authenticateToken + requireEventAccess
 */
const getPending = async (req, res, next) => {
  try {
    const { eventId } = req.params;
    const { checkpoint_id } = req.query;

    if (!checkpoint_id) {
      throw new ValidationError('checkpoint_id query parameter is required');
    }

    // Verify event exists
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { id: true },
    });
    if (!event) throw new NotFoundError('Event not found');

    // Verify checkpoint exists and belongs to this event
    const checkpoint = await prisma.checkpoint.findUnique({
      where: { id: checkpoint_id },
      select: { id: true, event_id: true, name: true },
    });

    if (!checkpoint) throw new NotFoundError('Checkpoint not found');
    if (checkpoint.event_id !== eventId) {
      throw new ValidationError('Checkpoint does not belong to this event');
    }

    // Participants who have NOT completed this checkpoint — pure SQL
    const pending = await prisma.$queryRaw`
      SELECT
        p.id,
        p.name,
        p.email,
        p.student_id,
        p.created_at
      FROM participants p
      WHERE p.event_id = ${eventId}::uuid
        AND NOT EXISTS (
          SELECT 1
          FROM participant_checkpoints pc
          WHERE pc.participant_id = p.id
            AND pc.checkpoint_id = ${checkpoint_id}::uuid
            AND pc.completed = true
        )
      ORDER BY p.name ASC
    `;

    logger.info('Analytics pending fetched', {
      eventId,
      checkpointId: checkpoint_id,
      checkpointName: checkpoint.name,
      pendingCount: pending.length,
      requestedBy: req.user.id,
    });

    res.json({
      event_id: eventId,
      checkpoint_id: checkpoint.id,
      checkpoint_name: checkpoint.name,
      pending_count: pending.length,
      participants: pending,
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getSummary,
  getPending,
};
