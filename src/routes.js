// @ts-check
'use strict';

/**
 * JSON API routes. Each handler validates input, loads grounded data via the services, and
 * answers with Gemini output or the rule-based fallback. Errors propagate to errorHandler.
 */

const express = require('express');
const { GEMINI } = require('./config');
const { requireValid } = require('./errors');
const { validateProfile, validateChat, validateLang } = require('./validate');
const { SYSTEM_INSTRUCTION, PLAN_SCHEMA, CHAT_SCHEMA, buildPlanPrompt, buildChatPrompt, sanitizePlan, sanitizeChat } = require('./prompt');
const { buildFallbackPlan, fallbackChat } = require('./fallback');

/** @typedef {import('express').Request} Request */
/** @typedef {import('express').Response} Response */
/** @typedef {import('express').RequestHandler} RequestHandler */

/**
 * Wrap an async handler so rejected promises reach Express's error middleware.
 * @param {(req: Request, res: Response) => Promise<void>} fn
 * @returns {RequestHandler}
 */
const asyncRoute = (fn) => (req, res, next) => {
  fn(req, res).catch(next);
};

/**
 * Gemini request for the one-day plan.
 * @param {any} report
 * @param {import('./validate').Profile} profile
 * @param {'en' | 'hi'} lang
 * @returns {import('./gemini').GenerateOptions}
 */
function planRequest(report, profile, lang) {
  return { system: SYSTEM_INSTRUCTION, prompt: buildPlanPrompt(report, profile, lang), schema: PLAN_SCHEMA, ...GEMINI.plan };
}

/**
 * Gemini request for one grounded chat answer.
 * @param {any} report
 * @param {import('./validate').Profile} profile
 * @param {{message: string, history: {role: string, text: string}[]}} chat
 * @param {'en' | 'hi'} lang
 * @returns {import('./gemini').GenerateOptions}
 */
function chatRequest(report, profile, chat, lang) {
  const prompt = buildChatPrompt(report, profile, chat.history, chat.message, lang);
  return { system: SYSTEM_INSTRUCTION, prompt, schema: CHAT_SCHEMA, ...GEMINI.chat };
}

/**
 * @typedef {object} RouteDeps
 * @property {import('./services').Services} services
 * @property {import('./gemini').GeminiClient} gemini
 */

/**
 * GET /api/air – the grounded air report (place name localised to `lang`).
 * @param {RouteDeps} deps
 * @returns {RequestHandler}
 */
function airHandler({ services }) {
  return asyncRoute(async (req, res) => {
    const { city, lat, lon, label } = req.query;
    res.json(await services.loadReport({ city, lat, lon, label }, validateLang(req.query.lang)));
  });
}

/**
 * POST /api/plan – personalised one-day plan from Gemini, or the rule-based fallback.
 * @param {RouteDeps} deps
 * @returns {RequestHandler}
 */
function planHandler({ services, gemini }) {
  return asyncRoute(async (req, res) => {
    const profile = requireValid(validateProfile(req.body?.profile));
    const lang = validateLang(req.body?.lang);
    const report = await services.loadReport(req.body?.location, lang);
    const plan = await services.generate('plan', planRequest(report, profile, lang), sanitizePlan);
    res.json(
      plan
        ? { source: 'gemini', model: gemini.model, lang, plan }
        : { source: 'fallback', lang, plan: buildFallbackPlan(report, profile, lang) },
    );
  });
}

/**
 * POST /api/chat – grounded follow-up answer from Gemini, or a rule-based reply.
 * @param {RouteDeps} deps
 * @returns {RequestHandler}
 */
function chatHandler({ services }) {
  return asyncRoute(async (req, res) => {
    const chat = requireValid(validateChat(req.body));
    const profile = requireValid(validateProfile(req.body?.profile));
    const lang = validateLang(req.body?.lang);
    const report = await services.loadReport(req.body?.location, lang);
    const reply = await services.generate('chat', chatRequest(report, profile, chat, lang), sanitizeChat);
    res.json(reply ? { source: 'gemini', lang, ...reply } : { source: 'fallback', lang, ...fallbackChat(report, lang) });
  });
}

/**
 * Build the /api router.
 * @param {RouteDeps & {aiLimiter: RequestHandler}} deps aiLimiter is the stricter limiter for Gemini-backed routes
 * @returns {import('express').Router}
 */
function createApiRouter({ services, gemini, aiLimiter }) {
  const deps = { services, gemini };
  const router = express.Router();
  router.get('/health', async (req, res) => {
    let models = [];
    if (req.query.m === '1') {
      try {
        const { GoogleGenAI } = require('@google/genai');
        const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
        const pager = await ai.models.list({ config: { pageSize: 200 } });
        for await (const m of pager) models.push(m.name);
      } catch (e) {
        models = [String(e.message).slice(0, 200)];
      }
    }
    if (req.query.m === '2') {
      const { GoogleGenAI } = require('@google/genai');
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY, httpOptions: { apiVersion: 'v1beta', retryOptions: { attempts: 1 } } });
      const names = ['gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.6-flash', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'];
      models = await Promise.all(
        names.map(async (model) => {
          const t0 = Date.now();
          try {
            const r = await ai.models.generateContent({
              model,
              contents: 'Reply with JSON {"ok":true}',
              config: { responseMimeType: 'application/json', responseSchema: { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } } }, abortSignal: AbortSignal.timeout(15000) },
            });
            return `${model}: OK ${Date.now() - t0}ms ${String(r.text).slice(0, 30)}`;
          } catch (e) {
            return `${model}: ERR ${Date.now() - t0}ms ${String(e.message).slice(0, 90)}`;
          }
        }),
      );
    }
    res.json({ ok: true, ai: gemini.available, model: gemini.model, dbg: globalThis.__lastAiError, models });
  });
  router.get('/air', airHandler(deps));
  router.post('/plan', aiLimiter, planHandler(deps));
  router.post('/chat', aiLimiter, chatHandler(deps));
  return router;
}

module.exports = { createApiRouter, asyncRoute, planRequest, chatRequest };
