/**
 * DeskBuddy V2 — Event Routes
 *
 * Phase 03: Event management routes.
 * Middleware chain per the V2 spec:
 *   authenticateToken → requireEventAccess → requireAdminRole (where needed)
 */

const express = require('express');
const router = express.Router();

const {
  createEvent,
  getEvents,
  getEvent,
  getWebhookInfo,
  assignVolunteer,
  removeVolunteer,
  createEventSchema,
  assignVolunteerSchema,
} = require('../controllers/eventController');

const {
  resendEmail,
  resendEmailSchema,
} = require('../controllers/participantController');

const { authenticateToken } = require('../middleware/auth');
const { requireEventAccess, requireAdminRole } = require('../middleware/eventAccess');
const validate = require('../middleware/validate');

// All event routes require authentication
router.use(authenticateToken);

// ── Event CRUD ──────────────────────────────────────────────────

// POST /api/events — create event (any authenticated user becomes admin)
router.post('/', validate(createEventSchema), createEvent);

// GET /api/events — list events where caller has a role
router.get('/', getEvents);

// GET /api/events/:eventId — single event with ordered checkpoints
router.get('/:eventId', requireEventAccess, getEvent);

// GET /api/events/:eventId/webhook-info — webhook URL + secret (admin only)
router.get('/:eventId/webhook-info', requireAdminRole, getWebhookInfo);

// ── Volunteer Management ────────────────────────────────────────

// POST /api/events/:eventId/volunteers — assign volunteer (admin only)
router.post('/:eventId/volunteers', requireAdminRole, validate(assignVolunteerSchema), assignVolunteer);

// DELETE /api/events/:eventId/volunteers/:userId — remove volunteer (admin only)
router.delete('/:eventId/volunteers/:userId', requireAdminRole, removeVolunteer);

// ── Email Resend (Phase 05) ─────────────────────────────────────

// POST /api/events/:eventId/resend-email — fallback email resend (any role)
router.post('/:eventId/resend-email', requireEventAccess, validate(resendEmailSchema), resendEmail);

module.exports = router;
