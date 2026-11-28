// @ts-check
'use strict';

/**
 * One error hierarchy for the whole server. Every expected failure is an AppError carrying an
 * HTTP status and, optionally, a client-safe message. Anything else is an unexpected 500.
 */
class AppError extends Error {
  /**
   * @param {string} message internal message (logged, never sent to clients verbatim)
   * @param {number} [status=500] HTTP status that best describes the failure
   * @param {string} [publicMessage] client-safe message; omitted means "use a generic one"
   */
  constructor(message, status = 500, publicMessage = undefined) {
    super(message);
    this.name = this.constructor.name;
    this.status = status;
    this.publicMessage = publicMessage;
  }
}

/** The client sent input that failed validation (always safe to echo: we wrote the messages). */
class ValidationError extends AppError {
  /** @param {string[]} errors */
  constructor(errors) {
    const message = errors.join('; ');
    super(message, 400, message);
  }
}

/** A third-party HTTP API (Open-Meteo) failed or returned something unusable. */
class UpstreamError extends AppError {
  /**
   * @param {string} message
   * @param {number} [status=502]
   */
  constructor(message, status = 502) {
    super(message, status);
  }
}

/** The Gemini API failed, timed out, or returned unusable output. */
class GeminiError extends AppError {
  /**
   * @param {string} message
   * @param {number} [upstreamStatus] HTTP status the Gemini API answered with, when it answered
   */
  constructor(message, upstreamStatus = undefined) {
    super(message, 502);
    this.upstreamStatus = upstreamStatus;
  }
}

/**
 * Send a JSON error body `{ error }` with the given status.
 * @param {import('express').Response} res
 * @param {number} status
 * @param {string} message
 * @returns {import('express').Response}
 */
function sendError(res, status, message) {
  return res.status(status).json({ error: message });
}

/**
 * Unwrap a validation Result: return its value or throw a ValidationError.
 * @template T
 * @param {{ok: boolean, value?: T, errors?: string[]}} result
 * @returns {T}
 * @throws {ValidationError}
 */
function requireValid(result) {
  if (!result.ok) throw new ValidationError(result.errors || []);
  return /** @type {T} */ (result.value);
}

module.exports = { AppError, ValidationError, UpstreamError, GeminiError, sendError, requireValid };
