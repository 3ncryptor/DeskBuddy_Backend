/**
 * DeskBuddy V2 — Prisma Client Singleton
 *
 * Instantiate PrismaClient once, import everywhere.
 * Replaces V1's services/supabaseClient.js (Supabase anon-key client).
 */

const { PrismaClient } = require('@prisma/client');
const logger = require('../utils/logger');

const prisma = new PrismaClient({
  log: [
    { emit: 'event', level: 'query' },
    { emit: 'event', level: 'error' },
    { emit: 'event', level: 'warn' },
  ],
});

// Pipe Prisma events into Winston
prisma.$on('query', (e) => {
  logger.debug('Prisma Query', {
    query: e.query,
    params: e.params,
    duration: `${e.duration}ms`,
  });
});

prisma.$on('error', (e) => {
  logger.error('Prisma Error', { message: e.message });
});

prisma.$on('warn', (e) => {
  logger.warn('Prisma Warning', { message: e.message });
});

module.exports = prisma;
