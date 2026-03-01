/**
 * DeskBuddy V2 — Webhook Routes
 *
 * Phase 04: External registration webhook.
 *
 * CRITICAL: This route uses express.raw() — NOT express.json().
 * The raw Buffer is required for HMAC-SHA256 verification.
 * This route is mounted in index.js BEFORE the global express.json() middleware.
 *
 * No JWT auth — authentication is via HMAC signature.
 */

const express = require('express');
const router = express.Router();

const { handleWebhook } = require('../controllers/webhookController');

// POST /api/webhook/:eventId — HMAC-authenticated participant registration
router.post('/:eventId', handleWebhook);

module.exports = router;
