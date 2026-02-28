/**
 * DeskBuddy V2 — Environment Configuration
 *
 * Reads all env vars at startup. Throws immediately if any required var is missing.
 * Server must NOT start silently with undefined secrets.
 *
 * Import this module FIRST in src/index.js — before anything that touches process.env.
 */

require('dotenv').config();

const REQUIRED_VARS = [
  'DATABASE_URL',
  'DIRECT_URL',
  'JWT_SECRET',
  'QR_SECRET',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_SECURE',
  'SMTP_USER',
  'SMTP_PASSWORD',
  'ALLOWED_ORIGINS',
];

// Check all required vars — report ALL missing at once, not one at a time
const missing = REQUIRED_VARS.filter((v) => !process.env[v]);
if (missing.length > 0) {
  // Use console.error directly — logger may not be initialised yet
  console.error(
    `\n❌  Missing required env var${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}\n` +
      '   Add them to .env or your deployment config, then restart.\n'
  );
  process.exit(1);
}

const env = Object.freeze({
  // Database
  DATABASE_URL: process.env.DATABASE_URL,
  DIRECT_URL: process.env.DIRECT_URL,

  // Server
  PORT: parseInt(process.env.PORT, 10) || 3001,
  NODE_ENV: process.env.NODE_ENV || 'development',

  // JWT
  JWT_SECRET: process.env.JWT_SECRET,
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || '24h',

  // QR Encryption
  QR_SECRET: process.env.QR_SECRET,

  // SMTP
  SMTP_HOST: process.env.SMTP_HOST,
  SMTP_PORT: parseInt(process.env.SMTP_PORT, 10),
  SMTP_SECURE: process.env.SMTP_SECURE === 'true',
  SMTP_USER: process.env.SMTP_USER,
  SMTP_PASSWORD: process.env.SMTP_PASSWORD,
  SMTP_FROM: process.env.SMTP_FROM || process.env.SMTP_USER,

  // CORS
  ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS.split(',').map((s) => s.trim()),
});

module.exports = env;
