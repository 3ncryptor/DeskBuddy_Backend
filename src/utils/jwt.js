/**
 * DeskBuddy V2 — JWT Utilities
 *
 * Improved from V1:
 * - Reads secrets from src/config/env.js (validated at startup) instead of raw process.env
 * - Renamed exports: signToken, verifyToken, extractBearer (per V2 spec)
 * - Same underlying logic — bcrypt round count unchanged (12)
 */

const jwt = require('jsonwebtoken');
const logger = require('./logger');
const env = require('../config/env');

/**
 * Sign a JWT for the given user.
 * @param {{ id: string, email: string, name: string }} user
 * @returns {string} signed JWT
 */
const signToken = (user) => {
  try {
    const payload = {
      id: user.id,
      email: user.email,
      name: user.name,
    };

    const token = jwt.sign(payload, env.JWT_SECRET, {
      expiresIn: env.JWT_EXPIRES_IN,
      issuer: 'deskbuddy-backend',
    });

    logger.info('JWT token generated', { userId: user.id, email: user.email });
    return token;
  } catch (error) {
    logger.error('JWT token generation failed', {
      error: error.message,
      userId: user.id,
    });
    throw new Error('Token generation failed');
  }
};

/**
 * Verify and decode a JWT.
 * @param {string} token
 * @returns {object} decoded payload
 * @throws {Error} Invalid token | Token expired | Token verification failed
 */
const verifyToken = (token) => {
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET);
    logger.debug('JWT token verified', { userId: decoded.id });
    return decoded;
  } catch (error) {
    if (error.name === 'JsonWebTokenError') {
      logger.warn('Invalid JWT token', { error: error.message });
      throw new Error('Invalid token');
    } else if (error.name === 'TokenExpiredError') {
      logger.warn('JWT token expired', { error: error.message });
      throw new Error('Token expired');
    } else {
      logger.error('JWT verification failed', { error: error.message });
      throw new Error('Token verification failed');
    }
  }
};

/**
 * Extract Bearer token from Authorization header.
 * @param {string|undefined} authHeader
 * @returns {string|null}
 */
const extractBearer = (authHeader) => {
  if (!authHeader) return null;
  if (authHeader.startsWith('Bearer ')) return authHeader.substring(7);
  return authHeader;
};

module.exports = { signToken, verifyToken, extractBearer };
