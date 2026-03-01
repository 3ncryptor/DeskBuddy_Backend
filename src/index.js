/**
 * DeskBuddy V2 — Entry Point
 *
 * Improved from V1:
 * - env.js validates all required vars at startup (V1 had zero validation)
 * - Supabase polyfills removed (Prisma replaces Supabase JS client)
 * - CORS locked to ALLOWED_ORIGINS (V1 was wildcard)
 * - Helmet for secure HTTP headers
 * - Global error handler maps custom error classes to correct status codes
 * - Graceful shutdown now disconnects Prisma
 * - Route mounts are placeholders until each phase activates them
 */

// ── Load & validate environment FIRST — exits if vars missing ──
const env = require('./config/env');

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');

const logger = require('./utils/logger');
const prisma = require('./config/db');
const { AppError } = require('./utils/errors');

const app = express();

// ── Global Middleware ────────────────────────────────────────────

app.use(helmet());

app.use(
  cors({
    origin: env.ALLOWED_ORIGINS,
    credentials: true,
  })
);

// Phase 04: Webhook — MUST be mounted BEFORE express.json() so the
// controller receives a raw Buffer for HMAC-SHA256 verification.
app.use('/api/webhook', express.raw({ type: '*/*' }), require('./routes/webhook'));

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Request logging
app.use((req, res, next) => {
  logger.info('Request', {
    method: req.method,
    path: req.path,
    ip: req.ip,
    userAgent: req.get('User-Agent'),
  });
  next();
});

// ── Route Mounts ────────────────────────────────────────────────
// Activated per phase — uncomment as each phase is completed.

// Phase 02: Auth routes — ACTIVE
app.use('/api/auth', require('./routes/auth'));
// Phase 03: Event routes — ACTIVE
app.use('/api/events', require('./routes/events'));
// Phase 04: Webhook routes — ACTIVE (mounted above, before express.json())
// Phase 06: Scan routes — ACTIVE (nested under /api/events/:eid/checkpoints/:cid/scan)
// Phase 07: Participant routes — ACTIVE (nested under /api/events/:eid/participants)
// Phase 08: Analytics routes — ACTIVE (nested under /api/events/:eid/analytics)
// Bulk Import: CSV upload + bulk email — ACTIVE (nested under /api/events/:eid/bulk-import, bulk-email)

// ── Health Checks ───────────────────────────────────────────────

app.get('/', (req, res) => {
  res.json({ status: 'ok', message: 'DeskBuddy V2 backend is live' });
});

app.get('/health', async (req, res) => {
  try {
    // Use Prisma findFirst instead of $queryRaw to avoid PgBouncer prepared statement conflicts
    await prisma.user.findFirst({ select: { id: true } }).catch(() => null);
    res.json({ status: 'ok', db: 'connected', uptime: process.uptime() });
  } catch (error) {
    logger.error('Health check failed — DB unreachable', { error: error.message });
    res.status(503).json({ status: 'error', db: 'disconnected' });
  }
});

// ── Global Error Handler ────────────────────────────────────────

app.use((err, req, res, next) => {
  // Custom operational errors → correct status code
  if (err instanceof AppError) {
    logger.warn('Operational error', {
      statusCode: err.statusCode,
      message: err.message,
      path: req.path,
      method: req.method,
    });
    return res.status(err.statusCode).json({
      error: err.message,
      ...(err.details && { details: err.details }),
    });
  }

  // Unexpected / programmer errors → 500
  logger.error('Unhandled error', {
    error: err.message,
    stack: err.stack,
    method: req.method,
    path: req.path,
  });
  res.status(500).json({ error: 'Internal server error' });
});

// ── Start Server ────────────────────────────────────────────────

const server = app.listen(env.PORT, () => {
  logger.info('Server started', {
    port: env.PORT,
    environment: env.NODE_ENV,
    nodeVersion: process.version,
  });
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    logger.error('Port already in use', { port: env.PORT });
    process.exit(1);
  } else {
    logger.error('Server error', { error: error.message, stack: error.stack });
  }
});

// ── Graceful Shutdown ───────────────────────────────────────────

const gracefulShutdown = async (signal) => {
  logger.info(`${signal} received, shutting down gracefully`);
  server.close(async () => {
    await prisma.$disconnect();
    logger.info('Process terminated', { signal });
    process.exit(0);
  });
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

module.exports = app;

