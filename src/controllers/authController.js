/**
 * DeskBuddy V2 — Auth Controller
 *
 * Refactored from V1:
 * - Supabase JS client → Prisma ORM
 * - Manual if-checks → Zod schema validation (handled by validate middleware)
 * - V1 logout endpoint removed (stateless JWT — client discards token)
 * - signToken replaces generateToken (V2 naming)
 * - Password hashing still bcrypt 12 rounds (unchanged)
 * - GET /me now returns user + event_roles array (V2 spec)
 */

const bcrypt = require('bcryptjs');
const { z } = require('zod');
const prisma = require('../config/db');
const logger = require('../utils/logger');
const { signToken } = require('../utils/jwt');
const { ConflictError, UnauthorizedError } = require('../utils/errors');

// ── Zod Schemas ─────────────────────────────────────────────────

const registerSchema = z.object({
  name: z.string().min(1, 'Name is required').trim(),
  email: z.string().email('Please provide a valid email address').transform((e) => e.toLowerCase()),
  password: z.string().min(6, 'Password must be at least 6 characters long'),
}).strict();

const loginSchema = z.object({
  email: z.string().email('Please provide a valid email address').transform((e) => e.toLowerCase()),
  password: z.string().min(1, 'Password is required'),
}).strict();

// ── Controllers ─────────────────────────────────────────────────

/**
 * POST /api/auth/register
 * Body validated by validate(registerSchema) middleware before reaching here.
 */
const register = async (req, res, next) => {
  const { name, email, password } = req.body;

  try {
    // Check if user already exists
    const existingUser = await prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });

    if (existingUser) {
      throw new ConflictError('An account with this email already exists');
    }

    // Hash password — 12 rounds (same as V1)
    const passwordHash = await bcrypt.hash(password, 12);

    // Create user via Prisma
    const newUser = await prisma.user.create({
      data: {
        name,
        email,
        password_hash: passwordHash,
      },
      select: { id: true, name: true, email: true, created_at: true },
    });

    // Generate JWT
    const token = signToken(newUser);

    logger.info('User registered', { userId: newUser.id, email: newUser.email });

    res.status(201).json({
      message: 'Account created successfully',
      token,
      user: {
        id: newUser.id,
        name: newUser.name,
        email: newUser.email,
        createdAt: newUser.created_at,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/auth/login
 * Body validated by validate(loginSchema) middleware before reaching here.
 */
const login = async (req, res, next) => {
  const { email, password } = req.body;

  try {
    // Find user by email via Prisma
    const user = await prisma.user.findUnique({
      where: { email },
      select: { id: true, email: true, name: true, password_hash: true, created_at: true },
    });

    if (!user) {
      throw new UnauthorizedError('Invalid email or password');
    }

    // Verify password
    const isPasswordValid = await bcrypt.compare(password, user.password_hash);
    if (!isPasswordValid) {
      logger.warn('Login failed: invalid password', { userId: user.id, email: user.email });
      throw new UnauthorizedError('Invalid email or password');
    }

    // Generate JWT
    const token = signToken(user);

    logger.info('User logged in', { userId: user.id, email: user.email });

    res.status(200).json({
      message: 'Login successful',
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        createdAt: user.created_at,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/auth/me
 * Returns current user info + their event_roles array (V2 spec).
 * req.user is set by authenticateToken middleware.
 */
const getMe = async (req, res, next) => {
  try {
    // Fetch user with their event roles
    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: {
        id: true,
        name: true,
        email: true,
        created_at: true,
        event_roles: {
          select: {
            event_id: true,
            role: true,
          },
        },
      },
    });

    res.status(200).json({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        createdAt: user.created_at,
        roles: user.event_roles,
      },
    });
  } catch (error) {
    next(error);
  }
};

// ── V1 logout endpoint removed ──────────────────────────────────
// V2 uses stateless JWT — client discards the token to "log out".
// No server-side logout endpoint needed.

module.exports = {
  register,
  login,
  getMe,
  registerSchema,
  loginSchema,
};