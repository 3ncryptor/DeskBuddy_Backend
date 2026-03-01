/**
 * DeskBuddy V2 — QR Service
 *
 * Provides AES-256-GCM encryption/decryption for QR token payloads
 * and QR code image generation.
 *
 * Each event has its own qr_secret (32-byte hex string stored in the events table).
 * The encrypted token contains: { participant_id, event_id, issued_at }
 *
 * Functions:
 *   encryptQRPayload(payload, secret) — returns base64url token string
 *   decryptQRToken(token, secret)     — returns parsed payload object
 *   generateQRImage(token)            — returns PNG buffer
 */

const crypto = require('crypto');
const QRCode = require('qrcode');
const logger = require('../utils/logger');

// AES-256-GCM requires a 32-byte key. The event's qr_secret is a 64-char hex string.
const deriveKey = (secret) => Buffer.from(secret, 'hex').subarray(0, 32);

/**
 * Encrypt a payload object into a base64url token using AES-256-GCM.
 *
 * @param {{ participant_id: string, event_id: string, issued_at: string }} payload
 * @param {string} secret — 64-char hex string (event.qr_secret)
 * @returns {string} base64url-encoded encrypted token
 */
const encryptQRPayload = (payload, secret) => {
  const key = deriveKey(secret);
  const iv = crypto.randomBytes(12); // 96-bit IV for GCM
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);

  const plaintext = JSON.stringify(payload);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag(); // 16 bytes

  // Pack: iv (12) + authTag (16) + ciphertext
  const packed = Buffer.concat([iv, authTag, encrypted]);

  // Use base64url to make it safe for QR codes and URLs
  return packed.toString('base64url');
};

/**
 * Decrypt a base64url token back into the original payload object.
 *
 * @param {string} token — base64url-encoded encrypted token
 * @param {string} secret — 64-char hex string (event.qr_secret)
 * @returns {{ participant_id: string, event_id: string, issued_at: string }}
 * @throws {Error} on tampered data, wrong key, or malformed token
 */
const decryptQRToken = (token, secret) => {
  try {
    const key = deriveKey(secret);
    const packed = Buffer.from(token, 'base64url');

    if (packed.length < 28) {
      // Minimum: 12 (iv) + 16 (authTag) = 28 bytes before any ciphertext
      throw new Error('Token too short');
    }

    const iv = packed.subarray(0, 12);
    const authTag = packed.subarray(12, 28);
    const ciphertext = packed.subarray(28);

    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return JSON.parse(decrypted.toString('utf8'));
  } catch (error) {
    logger.warn('QR token decryption failed', { error: error.message });
    throw new Error('Invalid or tampered QR token');
  }
};

/**
 * Generate a QR code PNG buffer from a token string.
 * Colors: dark #000000, light #ffffff (V1 had these inverted — fixed in V2).
 *
 * @param {string} token — the encrypted QR token string
 * @returns {Promise<Buffer>} PNG image buffer
 */
const generateQRImage = async (token) => {
  const buffer = await QRCode.toBuffer(token, {
    width: 400,
    margin: 4,
    color: {
      dark: '#000000',
      light: '#ffffff',
    },
    errorCorrectionLevel: 'M',
  });
  return buffer;
};

module.exports = { encryptQRPayload, decryptQRToken, generateQRImage };
