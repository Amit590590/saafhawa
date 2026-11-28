// @ts-check
'use strict';

const { default: helmet } = require('helmet');
const { rateLimit } = require('express-rate-limit');
const { CSP_DIRECTIVES, PERMISSIONS_POLICY, MESSAGES } = require('./config');
const { AppError, sendError } = require('./errors');

/** @typedef {import('express').RequestHandler} RequestHandler */
/** @typedef {import('express').ErrorRequestHandler} ErrorRequestHandler */

/**
 * Helmet with a strict CSP (no inline scripts/styles) plus a Permissions-Policy header.
 * @returns {RequestHandler[]}
 */
function securityHeaders() {
  return [
    helmet({
      contentSecurityPolicy: { useDefaults: true, directives: { ...CSP_DIRECTIVES } },
      crossOriginEmbedderPolicy: false,
    }),
    (req, res, next) => {
      res.setHeader('Permissions-Policy', PERMISSIONS_POLICY);
      next();
    },
  ];
}

/**
 * Per-IP rate limiter returning a JSON error body.
 * @param {number} windowMs
 * @param {number} limit max requests per window
 * @param {string} message error message sent with the 429
 * @returns {RequestHandler}
 */
function createLimiter(windowMs, limit, message) {
  return rateLimit({ windowMs, limit, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: message } });
}

/**
 * API responses carry live data and must never be cached.
 * @type {RequestHandler}
 */
const noStore = (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
};

/**
 * JSON 404 for unknown API routes.
 * @type {RequestHandler}
 */
const apiNotFound = (req, res) => {
  sendError(res, 404, MESSAGES.notFound);
};

/** body-parser error types mapped to a status and a client-safe message. */
const BODY_ERRORS = Object.freeze({
  'entity.parse.failed': { status: 400, message: MESSAGES.invalidJson },
  'entity.too.large': { status: 413, message: MESSAGES.bodyTooLarge },
});

/**
 * Final error handler: maps body-parser errors and AppErrors to their status with a client-safe
 * message, and never leaks stack traces or internal messages.
 * @param {Pick<Console, 'error'>} logger
 * @returns {ErrorRequestHandler}
 */
function errorHandler(logger) {
  // Express recognises error middleware by its 4-argument signature.
  return (err, req, res, _next) => {
    const bodyError = BODY_ERRORS[/** @type {keyof typeof BODY_ERRORS} */ (err?.type)];
    if (bodyError) return sendError(res, bodyError.status, bodyError.message);
    if (err instanceof AppError && err.publicMessage) return sendError(res, err.status, err.publicMessage);
    logger.error('[error]', err?.message);
    return sendError(res, 500, MESSAGES.internal);
  };
}

module.exports = { securityHeaders, createLimiter, noStore, apiNotFound, errorHandler };
