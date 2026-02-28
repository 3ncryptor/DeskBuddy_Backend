/**
 * DeskBuddy V2 — Auth Middleware
 *
 * Refactored from V1:
 * - Supabase JS client → Prisma ORM for user lookup
 * - extractToken → extractBearer (V2 naming from utils/jwt.js)
 * - optionalAuth removed (not in V2 spec)
 * - Errors delegated to next() using custom error classes
 *   so the global error handler returns structured JSON
 */

const prisma = require('../config/db');
const logger = require('../utils/logger');
const { verifyToken, extractBearer } = require('../utils/jwt');
const { UnauthorizedError } = require('../utils/errors');

/**
 * Middleware: authenticateToken
 *
 * Extracts Bearer token from Authorization header, verifies JWT,
 * fetches user from DB via Prisma, attaches req.user.
 * Returns 401 on missing/tampered/expired token or non-existent user.
 */
const authenticateToken = async (req, res, next) => {
  try {
    const authHeader = req.headers['authorization'];
    const token = extractBearer(authHeader);

    if (!token) {
      throw new UnauthorizedError('Access token required');
    }

    // verifyToken throws 'Invalid token' or 'Token expired' on failure
    const decoded = verifyToken(token);

    // Fetch user from DB to ensure they still exist
    const user = await prisma.user.findUnique({
      where: { id: decoded.id },
      select: { id: true, email: true, name: true, created_at: true },
    });

    if (!user) {
      throw new UnauthorizedError('Invalid token: user not found');
    }

    req.user = user;
    req.token = token;

    logger.debug('JWT auth successful', { userId: user.id, path: req.path });
    next();
  } catch (error) {
    // Map jwt.js thrown messages to UnauthorizedError for the global handler
    if (error.message === 'Invalid token' || error.message === 'Token expired') {
      return next(new UnauthorizedError(error.message));
    }
    // Already an UnauthorizedError — pass through
    if (error instanceof UnauthorizedError) {
      return next(error);
    }
    // Unexpected error
    logger.error('Auth middleware error', { error: error.message, path: req.path });
    return next(new UnauthorizedError('Authentication error'));
  }
};

// ── V1 optionalAuth removed ─────────────────────────────────────
// Not in V2 spec. All protected routes require a valid token.

module.exports = { authenticateToken };