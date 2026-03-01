/**
 * DeskBuddy V2 — Event Routes
 *
 * Phase 03: Event management routes.
 * Phase 05: Fallback email resend.
 * Phase 06: Scan flow (nested under events/checkpoints).
 * Phase 07: Participant CRUD (nested under events/participants).
 * Phase 08: Analytics (nested under events/analytics).
 *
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
  getParticipants,
  getParticipant,
  updateParticipant,
  updateParticipantSchema,
} = require('../controllers/participantController');

const {
  handleScan,
  scanSchema,
} = require('../controllers/scanController');

const {
  getSummary,
  getPending,
} = require('../controllers/analyticsController');

const {
  bulkImport,
  bulkResendEmails,
} = require('../controllers/bulkImportController');

const multer = require('multer');
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
  fileFilter: (_req, file, cb) => {
    if (file.mimetype === 'text/csv' || file.originalname.toLowerCase().endsWith('.csv')) {
      cb(null, true);
    } else {
      cb(new Error('Only CSV files are allowed'), false);
    }
  },
});

const { authenticateToken } = require('../middleware/auth');
const { requireEventAccess, requireAdminRole } = require('../middleware/eventAccess');
const validate = require('../middleware/validate');

// All event routes require authentication
router.use(authenticateToken);

// ── Event CRUD (Phase 03) ───────────────────────────────────────

// POST /api/events — create event (any authenticated user becomes admin)
router.post('/', validate(createEventSchema), createEvent);

// GET /api/events — list events where caller has a role
router.get('/', getEvents);

// GET /api/events/:eventId — single event with ordered checkpoints
router.get('/:eventId', requireEventAccess, getEvent);

// GET /api/events/:eventId/webhook-info — webhook URL + secret (admin only)
router.get('/:eventId/webhook-info', requireAdminRole, getWebhookInfo);

// ── Volunteer Management (Phase 03) ─────────────────────────────

// POST /api/events/:eventId/volunteers — assign volunteer (admin only)
router.post('/:eventId/volunteers', requireAdminRole, validate(assignVolunteerSchema), assignVolunteer);

// DELETE /api/events/:eventId/volunteers/:userId — remove volunteer (admin only)
router.delete('/:eventId/volunteers/:userId', requireAdminRole, removeVolunteer);

// ── Email Resend (Phase 05) ─────────────────────────────────────

// POST /api/events/:eventId/resend-email — fallback email resend (any role)
router.post('/:eventId/resend-email', requireEventAccess, validate(resendEmailSchema), resendEmail);

// ── Scan Flow (Phase 06) ────────────────────────────────────────

// POST /api/events/:eventId/checkpoints/:checkpointId/scan — QR scan (any role)
router.post('/:eventId/checkpoints/:checkpointId/scan', requireEventAccess, validate(scanSchema), handleScan);

// ── Participant CRUD (Phase 07) ─────────────────────────────────

// GET /api/events/:eventId/participants — paginated list with checkpoint status (admin only)
router.get('/:eventId/participants', requireAdminRole, getParticipants);

// GET /api/events/:eventId/participants/:participantId — single participant detail (admin only)
router.get('/:eventId/participants/:participantId', requireAdminRole, getParticipant);

// PUT /api/events/:eventId/participants/:participantId — update participant (admin only)
router.put('/:eventId/participants/:participantId', requireAdminRole, validate(updateParticipantSchema), updateParticipant);

// ── Analytics (Phase 08) ────────────────────────────────────────

// GET /api/events/:eventId/analytics/summary — checkpoint completion counts (any role)
router.get('/:eventId/analytics/summary', requireEventAccess, getSummary);

// GET /api/events/:eventId/analytics/pending — participants pending a checkpoint (any role)
router.get('/:eventId/analytics/pending', requireEventAccess, getPending);

// ── Bulk Import & Bulk Email (Fallback) ─────────────────────────

// POST /api/events/:eventId/bulk-import — CSV upload + register participants (admin only)
// Query: ?send_email=true to also dispatch QR emails
router.post('/:eventId/bulk-import', requireAdminRole, upload.single('file'), bulkImport);

// POST /api/events/:eventId/bulk-email — re-send QR emails to unsent participants (admin only)
// Query: ?filter=unsent|all  &batch_size=10  &batch_delay=3000
router.post('/:eventId/bulk-email', requireAdminRole, bulkResendEmails);

module.exports = router;
