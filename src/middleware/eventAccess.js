/**
 * DeskBuddy V2 — Event Access Middleware
 *
 * Two middleware functions that enforce role-based access at the event level:
 *
 * 1. requireEventAccess — caller must have ANY role (admin or volunteer) for the event
 * 2. requireAdminRole  — caller must have the "admin" role for the event
 *
 * Both read req.user.id (set by authenticateToken) and req.params.eventId.
 * Both query the event_roles table via Prisma.
 */

const prisma = require('../config/db');
const logger = require('../utils/logger');
const { ForbiddenError, NotFoundError } = require('../utils/errors');

/**
 * Middleware: requireEventAccess
 *
 * Passes if the authenticated user has any role (admin or volunteer)
 * for the event identified by req.params.eventId.
 * Attaches req.eventRole = { role } for downstream use.
 */
const requireEventAccess = async (req, res, next) => {
  try {
    const userId = req.user.id;
    const eventId = req.params.eventId;

    if (!eventId) {
      throw new NotFoundError('Event ID is required');
    }

    const eventRole = await prisma.eventRole.findUnique({
      where: {
        user_id_event_id: {
          user_id: userId,
          event_id: eventId,
        },
      },
      select: { role: true },
    });

    if (!eventRole) {
      logger.warn('Event access denied', { userId, eventId });
      throw new ForbiddenError('You do not have access to this event');
    }

    // Attach role for downstream middleware / controllers
    req.eventRole = eventRole.role;
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Middleware: requireAdminRole
 *
 * Passes only if the authenticated user has role === "admin"
 * for the event identified by req.params.eventId.
 *
 * Must be used AFTER authenticateToken. Can be used standalone or
 * after requireEventAccess (it will re-query if req.eventRole is not set).
 */
const requireAdminRole = async (req, res, next) => {
  try {
    const userId = req.user.id;
    const eventId = req.params.eventId;

    if (!eventId) {
      throw new NotFoundError('Event ID is required');
    }

    // If requireEventAccess already ran, use cached role
    let role = req.eventRole;

    if (!role) {
      const eventRole = await prisma.eventRole.findUnique({
        where: {
          user_id_event_id: {
            user_id: userId,
            event_id: eventId,
          },
        },
        select: { role: true },
      });

      if (!eventRole) {
        logger.warn('Admin access denied: no role', { userId, eventId });
        throw new ForbiddenError('You do not have access to this event');
      }

      role = eventRole.role;
    }

    if (role !== 'admin') {
      logger.warn('Admin access denied: insufficient role', {
        userId,
        eventId,
        role,
      });
      throw new ForbiddenError('Admin access required');
    }

    req.eventRole = role;
    next();
  } catch (error) {
    next(error);
  }
};

module.exports = { requireEventAccess, requireAdminRole };
