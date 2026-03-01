/**
 * DeskBuddy V2 — Bulk Import Controller
 *
 * Fallback CSV-based participant registration + email sending.
 * Use when the webhook pipeline is broken or for manual batch imports.
 *
 * Route:
 *   POST /api/events/:eventId/bulk-import   (admin only, multipart/form-data)
 *
 * Accepts a CSV file with headers:
 *   name (required), email, student_id (or studentid), visitor_count
 *   + any columns matching event.optional_fields (e.g. phone, department)
 *
 * For each valid row the controller:
 *   1. Checks duplicate by (event_id + student_id) or (event_id + email)
 *   2. Creates participant row in DB
 *   3. Generates AES-256-GCM encrypted QR token (same logic as webhook)
 *   4. Optionally sends QR email (controlled by ?send_email=true query param)
 *
 * Query params:
 *   send_email  — "true" to dispatch emails (default: false — import only)
 *   batch_size  — emails per batch before pausing (default: 10)
 *   batch_delay — ms pause between batches (default: 3000)
 */

const prisma = require('../config/db');
const logger = require('../utils/logger');
const { encryptQRPayload } = require('../services/qrService');
const { NotFoundError, ValidationError } = require('../utils/errors');

// ── CSV Parsing (in-memory, no temp files) ──────────────────────

/**
 * Parse a CSV line respecting quoted values.
 */
const parseCSVLine = (line) => {
  const values = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === ',' && !inQuotes) {
      values.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  values.push(current.trim());
  return values;
};

/**
 * Parse a CSV buffer into an array of row objects.
 * Returns { rows: [...], errors: [...], headers: [...] }
 */
const parseCSVBuffer = (buffer) => {
  const content = buffer.toString('utf8');
  // Handle \r\n and \r line endings
  const lines = content.split(/\r?\n/).filter((l) => l.trim() !== '');

  if (lines.length < 2) {
    throw new ValidationError('CSV must have at least a header row and one data row');
  }

  const rawHeaders = parseCSVLine(lines[0]).map((h) => h.toLowerCase().replace(/\s+/g, '_'));

  // Normalise common aliases
  const headers = rawHeaders.map((h) => {
    if (h === 'studentid') return 'student_id';
    return h;
  });

  // name is required header
  if (!headers.includes('name')) {
    throw new ValidationError('CSV must have a "name" column');
  }

  const rows = [];
  const errors = [];

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const rowNum = i + 1;

    try {
      const values = parseCSVLine(line);

      if (values.length !== headers.length) {
        errors.push({ row: rowNum, error: `Column count mismatch: expected ${headers.length}, got ${values.length}` });
        continue;
      }

      const obj = {};
      headers.forEach((h, idx) => {
        obj[h] = values[idx];
      });

      // Validate required: name
      if (!obj.name || obj.name.trim() === '') {
        errors.push({ row: rowNum, error: 'Name is empty' });
        continue;
      }

      // Basic email validation if present
      if (obj.email && obj.email.trim() !== '') {
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(obj.email)) {
          errors.push({ row: rowNum, error: `Invalid email: ${obj.email}` });
          continue;
        }
        obj.email = obj.email.toLowerCase().trim();
      }

      obj.name = obj.name.trim();
      if (obj.student_id) obj.student_id = obj.student_id.trim();

      rows.push({ rowNum, data: obj });
    } catch (err) {
      errors.push({ row: rowNum, error: `Parse error: ${err.message}` });
    }
  }

  return { rows, errors, headers };
};

// ── Handler: bulkImport ─────────────────────────────────────────

const bulkImport = async (req, res, next) => {
  try {
    const { eventId } = req.params;

    // 1. Validate file was uploaded
    if (!req.file) {
      throw new ValidationError('No CSV file uploaded. Send as multipart/form-data with field name "file"');
    }

    // 2. Fetch event (need qr_secret + optional_fields)
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: {
        id: true,
        name: true,
        qr_secret: true,
        optional_fields: true,
        is_active: true,
      },
    });

    if (!event) throw new NotFoundError('Event not found');
    if (!event.is_active) throw new ValidationError('Event is no longer active');

    // 3. Parse CSV from memory buffer
    const { rows, errors: parseErrors, headers } = parseCSVBuffer(req.file.buffer);

    if (rows.length === 0 && parseErrors.length > 0) {
      return res.status(400).json({
        error: 'CSV parsing failed — no valid rows',
        parse_errors: parseErrors.slice(0, 20),
      });
    }

    // 4. Known top-level fields vs optional fields
    const knownFields = ['name', 'email', 'student_id'];
    const optionalFieldsAllowed = event.optional_fields || [];

    // Identify which CSV columns map to participant_data JSONB
    const extraCols = headers.filter(
      (h) => !knownFields.includes(h) && optionalFieldsAllowed.includes(h)
    );

    // Warn about unrecognised columns (don't reject — just ignore)
    const ignoredCols = headers.filter(
      (h) => !knownFields.includes(h) && !optionalFieldsAllowed.includes(h)
    );

    // 5. Fetch existing participants for dedup
    const existingByStudentId = new Map();
    const existingByEmail = new Map();

    const existingParticipants = await prisma.participant.findMany({
      where: { event_id: eventId },
      select: { id: true, student_id: true, email: true },
    });

    for (const p of existingParticipants) {
      if (p.student_id) existingByStudentId.set(p.student_id.toLowerCase(), p.id);
      if (p.email) existingByEmail.set(p.email.toLowerCase(), p.id);
    }

    // 6. Process rows
    const results = {
      created: [],
      skipped_duplicate: [],
      failed: [],
      email_sent: [],
      email_failed: [],
    };

    const participantsToEmail = []; // { participant, event } pairs for email later

    for (const { rowNum, data } of rows) {
      try {
        // Dedup check: student_id first, then email
        if (data.student_id && existingByStudentId.has(data.student_id.toLowerCase())) {
          results.skipped_duplicate.push({
            row: rowNum,
            name: data.name,
            student_id: data.student_id,
            reason: 'student_id already registered',
            existing_id: existingByStudentId.get(data.student_id.toLowerCase()),
          });
          continue;
        }

        if (data.email && existingByEmail.has(data.email.toLowerCase())) {
          results.skipped_duplicate.push({
            row: rowNum,
            name: data.name,
            email: data.email,
            reason: 'email already registered',
            existing_id: existingByEmail.get(data.email.toLowerCase()),
          });
          continue;
        }

        // Build participant_data JSONB from extra columns
        const participantData = {};
        for (const col of extraCols) {
          if (data[col] !== undefined && data[col] !== '') {
            participantData[col] = data[col];
          }
        }

        // Create participant
        const participant = await prisma.participant.create({
          data: {
            event_id: eventId,
            name: data.name,
            email: data.email || null,
            student_id: data.student_id || null,
            participant_data: Object.keys(participantData).length > 0 ? participantData : undefined,
          },
        });

        // Generate encrypted QR token (same logic as webhook controller)
        const qrPayload = {
          participant_id: participant.id,
          event_id: eventId,
          issued_at: new Date().toISOString(),
        };
        const qrToken = encryptQRPayload(qrPayload, event.qr_secret);

        // Update participant with QR token
        await prisma.participant.update({
          where: { id: participant.id },
          data: { qr_token: qrToken },
        });

        // Track for dedup within this batch
        if (data.student_id) existingByStudentId.set(data.student_id.toLowerCase(), participant.id);
        if (data.email) existingByEmail.set(data.email.toLowerCase(), participant.id);

        results.created.push({
          row: rowNum,
          participant_id: participant.id,
          name: data.name,
          email: data.email || null,
          student_id: data.student_id || null,
        });

        // Queue for email
        if (data.email) {
          participantsToEmail.push({
            ...participant,
            qr_token: qrToken,
          });
        }
      } catch (err) {
        logger.error('Bulk import row failed', { rowNum, name: data.name, error: err.message });
        results.failed.push({ row: rowNum, name: data.name, error: err.message });
      }
    }

    // 7. Optionally send emails
    const sendEmail = req.query.send_email === 'true';
    const batchSize = parseInt(req.query.batch_size, 10) || 10;
    const batchDelay = parseInt(req.query.batch_delay, 10) || 3000;

    if (sendEmail && participantsToEmail.length > 0) {
      logger.info('Bulk import: starting email dispatch', {
        count: participantsToEmail.length,
        batchSize,
        batchDelay,
      });

      const { sendQREmail } = require('../services/emailService');

      for (let i = 0; i < participantsToEmail.length; i++) {
        try {
          await sendQREmail(participantsToEmail[i], event);
          results.email_sent.push({
            participant_id: participantsToEmail[i].id,
            email: participantsToEmail[i].email,
          });
        } catch (emailErr) {
          logger.error('Bulk email failed', {
            participantId: participantsToEmail[i].id,
            error: emailErr.message,
          });
          results.email_failed.push({
            participant_id: participantsToEmail[i].id,
            email: participantsToEmail[i].email,
            error: emailErr.message,
          });
        }

        // Batch delay: pause after every batchSize emails
        if ((i + 1) % batchSize === 0 && i + 1 < participantsToEmail.length) {
          await new Promise((resolve) => setTimeout(resolve, batchDelay));
        }
      }
    }

    // 8. Response
    logger.info('Bulk import completed', {
      eventId,
      created: results.created.length,
      skipped: results.skipped_duplicate.length,
      failed: results.failed.length,
      emailsSent: results.email_sent.length,
      emailsFailed: results.email_failed.length,
    });

    res.status(200).json({
      message: 'Bulk import completed',
      event_id: eventId,
      event_name: event.name,
      summary: {
        total_csv_rows: rows.length + parseErrors.length,
        valid_rows: rows.length,
        created: results.created.length,
        skipped_duplicate: results.skipped_duplicate.length,
        failed: results.failed.length,
        emails_sent: results.email_sent.length,
        emails_failed: results.email_failed.length,
        send_email_enabled: sendEmail,
      },
      ignored_columns: ignoredCols.length > 0 ? ignoredCols : undefined,
      parse_errors: parseErrors.length > 0 ? parseErrors.slice(0, 20) : undefined,
      results,
    });
  } catch (error) {
    next(error);
  }
};

// ── Handler: bulkResendEmails ───────────────────────────────────
/**
 * POST /api/events/:eventId/bulk-email
 *
 * Re-send QR emails to all participants (or a filtered set) who
 * haven't received their email yet (email_sent = false).
 *
 * Query params:
 *   filter    — "unsent" (default) | "all" (resend even if already sent)
 *   batch_size  — emails per batch (default: 10)
 *   batch_delay — ms pause between batches (default: 3000)
 */
const bulkResendEmails = async (req, res, next) => {
  try {
    const { eventId } = req.params;

    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { id: true, name: true, is_active: true },
    });

    if (!event) throw new NotFoundError('Event not found');

    const filter = req.query.filter || 'unsent';
    const batchSize = parseInt(req.query.batch_size, 10) || 10;
    const batchDelay = parseInt(req.query.batch_delay, 10) || 3000;

    // Build where clause
    const where = {
      event_id: eventId,
      email: { not: null },
      qr_token: { not: null },
    };

    if (filter === 'unsent') {
      where.email_sent = false;
    }
    // filter === 'all' → no extra constraint

    const participants = await prisma.participant.findMany({
      where,
      select: {
        id: true,
        name: true,
        email: true,
        student_id: true,
        qr_token: true,
      },
      orderBy: { created_at: 'asc' },
    });

    if (participants.length === 0) {
      return res.json({
        message: 'No participants to email',
        filter,
        count: 0,
      });
    }

    logger.info('Bulk email: starting dispatch', {
      eventId,
      filter,
      count: participants.length,
      batchSize,
      batchDelay,
    });

    const { sendQREmail } = require('../services/emailService');

    const sent = [];
    const failed = [];

    for (let i = 0; i < participants.length; i++) {
      try {
        await sendQREmail(participants[i], event);
        sent.push({ participant_id: participants[i].id, email: participants[i].email });
      } catch (err) {
        logger.error('Bulk email send failed', {
          participantId: participants[i].id,
          error: err.message,
        });
        failed.push({ participant_id: participants[i].id, email: participants[i].email, error: err.message });
      }

      // Batch delay
      if ((i + 1) % batchSize === 0 && i + 1 < participants.length) {
        await new Promise((resolve) => setTimeout(resolve, batchDelay));
      }
    }

    logger.info('Bulk email completed', {
      eventId,
      sent: sent.length,
      failed: failed.length,
    });

    res.json({
      message: 'Bulk email completed',
      event_id: eventId,
      event_name: event.name,
      filter,
      summary: {
        total: participants.length,
        sent: sent.length,
        failed: failed.length,
      },
      sent,
      failed: failed.length > 0 ? failed : undefined,
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  bulkImport,
  bulkResendEmails,
};
