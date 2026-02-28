/**
 * DeskBuddy V2 — Auth Routes
 *
 * Refactored from V1:
 * - logout route removed (stateless JWT)
 * - Zod validation middleware added on register + login bodies
 * - V2 controller exports (registerSchema, loginSchema)
 */

const express = require('express');
const router = express.Router();

const { register, login, getMe, registerSchema, loginSchema } = require('../controllers/authController');
const { authenticateToken } = require('../middleware/auth');
const validate = require('../middleware/validate');

// Public routes
router.post('/register', validate(registerSchema), register);
router.post('/login', validate(loginSchema), login);

// Protected routes
router.get('/me', authenticateToken, getMe);

// ── V1 logout route removed ─────────────────────────────────────
// router.post('/logout', authenticateToken, logout);

module.exports = router;