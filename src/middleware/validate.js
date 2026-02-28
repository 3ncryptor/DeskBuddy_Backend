/**
 * DeskBuddy V2 — Zod Validation Middleware
 *
 * Wraps a Zod schema into Express middleware.
 * Rejects unknown fields and returns structured 400 responses.
 *
 * Usage:
 *   const { z } = require('zod');
 *   const schema = z.object({ name: z.string() }).strict();
 *   router.post('/example', validate(schema), controller);
 */

const { ValidationError } = require('../utils/errors');

/**
 * Returns Express middleware that validates req.body against the given Zod schema.
 * Unknown fields are rejected (use .strict() on your schemas).
 *
 * @param {import('zod').ZodSchema} schema
 * @returns {import('express').RequestHandler}
 */
const validate = (schema) => (req, res, next) => {
  const result = schema.safeParse(req.body);

  if (!result.success) {
    const details = result.error.issues.map((e) => ({
      field: e.path.join('.'),
      message: e.message,
    }));

    return next(new ValidationError('Validation failed', details));
  }

  // Replace req.body with the parsed (and stripped/coerced) data
  req.body = result.data;
  next();
};

module.exports = validate;
