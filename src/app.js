// @ts-check
'use strict';

const path = require('node:path');
const express = require('express');
const compression = require('compression');

const { DEFAULT_MODEL, DEFAULT_FALLBACK_MODEL, RATE_LIMITS, JSON_BODY_LIMIT, STATIC_MAX_AGE, MESSAGES } = require('./config');
const { securityHeaders, createLimiter, noStore, apiNotFound, errorHandler } = require('./middleware');
const { createAirClient } = require('./openmeteo');
const { createGeminiClient } = require('./gemini');
const { createServices } = require('./services');
const { createApiRouter } = require('./routes');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

/**
 * @typedef {object} AppOptions
 * @property {import('./http').FetchLike} [fetchImpl] fetch used for all upstream calls (Open-Meteo and the Gemini SDK)
 * @property {string} [apiKey] Gemini API key (defaults to env GEMINI_API_KEY)
 * @property {string} [model] Gemini model (defaults to env GEMINI_MODEL or DEFAULT_MODEL)
 * @property {string} [fallbackModel] model tried when the primary fails (env GEMINI_FALLBACK_MODEL; '' disables)
 * @property {Partial<typeof RATE_LIMITS>} [limits] rate limits per IP
 * @property {Pick<Console, 'warn' | 'error'>} [logger]
 * @property {ReturnType<typeof createAirClient>} [airClient] injectable Open-Meteo client
 * @property {import('./gemini').GeminiClient} [geminiClient] injectable Gemini client
 */

/**
 * Resolve the upstream clients, honouring injected test doubles.
 * @param {AppOptions} opts
 * @returns {{air: ReturnType<typeof createAirClient>, gemini: import('./gemini').GeminiClient}}
 */
function createClients(opts) {
  const fetchImpl = opts.fetchImpl;
  const air = opts.airClient || createAirClient(fetchImpl ? { fetchImpl } : {});
  const gemini =
    opts.geminiClient ||
    createGeminiClient({
      apiKey: opts.apiKey ?? process.env.GEMINI_API_KEY,
      model: opts.model || process.env.GEMINI_MODEL || DEFAULT_MODEL,
      fallbackModel: opts.fallbackModel ?? process.env.GEMINI_FALLBACK_MODEL ?? DEFAULT_FALLBACK_MODEL,
      fetchImpl,
    });
  return { air, gemini };
}

/**
 * Static frontend for the local server (on Vercel, `public/` is served by the CDN). HTML is revalidated.
 * @returns {import('express').RequestHandler}
 */
function staticFrontend() {
  return express.static(PUBLIC_DIR, {
    maxAge: STATIC_MAX_AGE,
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    },
  });
}

/**
 * Build the Express app. Dependencies are injectable so tests can mock Gemini/Open-Meteo.
 * @param {AppOptions} [opts]
 * @returns {import('express').Express}
 */
function createApp(opts = {}) {
  const logger = opts.logger || console;
  const limits = { ...RATE_LIMITS, ...(opts.limits || {}) };
  const { air, gemini } = createClients(opts);
  const services = createServices({ air, gemini, logger });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Vercel's edge sits one proxy hop in front of the function
  app.use(...securityHeaders(), compression());

  const apiLimiter = createLimiter(limits.windowMs, limits.api, MESSAGES.tooManyRequests);
  const aiLimiter = createLimiter(limits.windowMs, limits.ai, MESSAGES.aiLimit);
  app.use('/api', apiLimiter, express.json({ limit: JSON_BODY_LIMIT }), noStore);
  app.use('/api', createApiRouter({ services, gemini, aiLimiter }), apiNotFound);
  app.use(staticFrontend());
  app.use(errorHandler(logger));
  return app;
}

module.exports = { createApp };
