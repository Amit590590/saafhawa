// @ts-check
'use strict';

/**
 * Application services used by the routes: loading the grounded air report and asking Gemini
 * for structured output with a safe fallback. Routes stay thin; all failure mapping lives here.
 */

const { MESSAGES } = require('./config');
const { AppError, requireValid } = require('./errors');
const { validateLocation } = require('./validate');

/**
 * @typedef {object} Services
 * @property {(locationInput: unknown, lang?: 'en' | 'hi') => Promise<any>} loadReport
 * @property {<T>(tag: string, request: import('./gemini').GenerateOptions, sanitize: (raw: any) => T | null) => Promise<{value: T, model: string} | null>} generate
 */

/**
 * Map an Open-Meteo failure to a client-safe AppError (404 for unknown cities, else 502).
 * @param {any} err
 * @param {Pick<Console, 'warn'>} logger
 * @returns {AppError}
 */
function toAirError(err, logger) {
  if (err?.status === 404) return new AppError(err.message, 404, MESSAGES.cityNotFound);
  logger.warn('[air]', err?.message);
  return new AppError(String(err?.message), 502, MESSAGES.airUnavailable);
}

/**
 * @param {object} deps
 * @param {{getReport: (location: any, lang?: string) => Promise<any>}} deps.air Open-Meteo client
 * @param {import('./gemini').GeminiClient} deps.gemini
 * @param {Pick<Console, 'warn'>} deps.logger
 * @returns {Services}
 */
function createServices({ air, gemini, logger }) {
  /** @type {Services['loadReport']} */
  async function loadReport(locationInput, lang = 'en') {
    const location = requireValid(validateLocation(locationInput));
    try {
      return await air.getReport(location, lang);
    } catch (err) {
      throw toAirError(err, logger);
    }
  }

  /** @type {Services['generate']} */
  async function generate(tag, request, sanitize) {
    if (!gemini.available) return null;
    try {
      const { data, model } = await gemini.generateJson(request);
      const value = sanitize(data);
      if (!value) logger.warn(`[${tag}] Gemini output failed validation; using fallback`);
      return value ? { value, model } : null;
    } catch (err) {
      logger.warn(`[${tag}]`, err instanceof Error ? err.message : String(err));
      return null;
    }
  }

  return { loadReport, generate };
}

module.exports = { createServices, toAirError };
