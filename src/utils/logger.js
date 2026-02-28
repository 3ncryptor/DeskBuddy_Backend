/**
 * DeskBuddy V2 — Winston Logger
 *
 * Replaces V1's fs.appendFileSync logger (which blocked the event loop).
 * - Console transport: coloured, human-readable
 * - File transport: async JSON, rotated at 5 MB, max 5 files
 * - Error-only file: logs/error.log
 *
 * V1 exports `logger.info`, `.warn`, `.error`, `.debug` — same API preserved.
 */

const winston = require('winston');
const path = require('path');
const fs = require('fs');

const logDir = path.join(__dirname, '..', '..', 'logs');

// Ensure logs directory exists
if (!fs.existsSync(logDir)) {
  fs.mkdirSync(logDir, { recursive: true });
}

const logger = winston.createLogger({
  level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
  format: winston.format.combine(
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss.SSS' }),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  defaultMeta: { service: 'deskbuddy-backend', pid: process.pid },
  transports: [
    // ── Console ──────────────────────────────────────────
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.printf(({ timestamp, level, message, service, pid, ...meta }) => {
          const metaKeys = Object.keys(meta);
          const metaStr = metaKeys.length > 0 ? ` ${JSON.stringify(meta)}` : '';
          return `${timestamp} [${level}]: ${message}${metaStr}`;
        })
      ),
    }),
    // ── All levels → logs/app.log (async, rotated) ──────
    new winston.transports.File({
      filename: path.join(logDir, 'app.log'),
      maxsize: 5 * 1024 * 1024, // 5 MB
      maxFiles: 5,
      tailable: true,
    }),
    // ── Errors only → logs/error.log ────────────────────
    new winston.transports.File({
      filename: path.join(logDir, 'error.log'),
      level: 'error',
      maxsize: 5 * 1024 * 1024,
      maxFiles: 3,
    }),
  ],
});

module.exports = logger;
