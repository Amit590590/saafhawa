// @ts-check
'use strict';

/**
 * Google Gemini client built on the official Google Gen AI SDK (`@google/genai`).
 * Runs server-side only: the API key never reaches the browser.
 * Uses structured output (responseMimeType=application/json + responseSchema) so replies are
 * machine-checkable, plus light "thinking" on Gemini 3.x so the JSON is never truncated.
 */

const { GoogleGenAI, HarmCategory, HarmBlockThreshold } = require('@google/genai');
const { DEFAULT_MODEL, GEMINI } = require('./config');
const { GeminiError } = require('./errors');

const SAFETY_SETTINGS = Object.freeze([
  { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE },
  { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE },
]);

const TIMEOUT_ERROR_NAMES = Object.freeze(['AbortError', 'TimeoutError']);

/**
 * @typedef {object} GenerateOptions
 * @property {string} system system instruction
 * @property {string} prompt user prompt
 * @property {object} schema Gemini responseSchema
 * @property {number} [temperature]
 * @property {number} [maxOutputTokens]
 */

/**
 * The slice of the SDK's `ai.models` API this app uses (injectable for tests).
 * @typedef {{generateContent: (params: any) => Promise<{text?: string}>}} ModelsApi
 */

/**
 * @typedef {object} GeminiClient
 * @property {boolean} available true when an API key is configured
 * @property {string} model model id used for requests
 * @property {(opts: GenerateOptions) => Promise<any>} generateJson
 */

/**
 * Model-specific thinking settings: structured, grounded tasks need little reasoning.
 * @param {string} model
 * @returns {{thinkingConfig?: object}} partial generation config
 */
function thinkingConfigFor(model) {
  if (model.startsWith('gemini-2.5-flash')) return { thinkingConfig: { thinkingBudget: 0 } };
  if (model.startsWith('gemini-3')) return { thinkingConfig: { thinkingLevel: 'low' } };
  return {};
}

/**
 * Build the SDK `generateContent` parameters for one structured-JSON request.
 * @param {string} model
 * @param {GenerateOptions} opts
 * @param {AbortSignal} [abortSignal]
 * @returns {object}
 */
function buildRequest(model, { system, prompt, schema, temperature, maxOutputTokens }, abortSignal = undefined) {
  return {
    model,
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    config: {
      systemInstruction: system,
      temperature: temperature ?? GEMINI.defaultTemperature,
      maxOutputTokens: maxOutputTokens ?? GEMINI.defaultMaxOutputTokens,
      responseMimeType: 'application/json',
      responseSchema: schema,
      safetySettings: [...SAFETY_SETTINGS],
      ...thinkingConfigFor(model),
      abortSignal,
    },
  };
}

/**
 * Parse the model's JSON text.
 * @param {unknown} text `response.text` from the SDK
 * @returns {any}
 * @throws {GeminiError} when there is no text or it is not valid JSON
 */
function parseJsonText(text) {
  if (typeof text !== 'string' || !text.trim()) throw new GeminiError('Gemini returned no content');
  try {
    return JSON.parse(text);
  } catch {
    throw new GeminiError('Gemini returned invalid JSON');
  }
}

/**
 * Map anything the SDK throws to a GeminiError with a short, log-safe message.
 * @param {unknown} err
 * @returns {GeminiError}
 */
function toGeminiError(err) {
  if (err instanceof GeminiError) return err;
  const e = /** @type {{name?: string, status?: number, message?: string}} */ (err || {});
  if (TIMEOUT_ERROR_NAMES.includes(e.name || '')) return new GeminiError('Gemini request timed out');
  const detail = String(e.message || '').slice(0, GEMINI.errorDetailChars);
  if (typeof e.status === 'number') return new GeminiError(`Gemini responded ${e.status}: ${detail}`);
  return new GeminiError(`Gemini request failed: ${detail || e.name || 'error'}`);
}

/**
 * Create the SDK's models API for an API key.
 * @param {string} apiKey
 * @param {number} timeoutMs
 * @param {import('./http').FetchLike} [fetchImpl] optional fetch (tests route it to a mock)
 * @returns {ModelsApi}
 */
function createSdkModels(apiKey, timeoutMs, fetchImpl) {
  const httpOptions = {
    apiVersion: GEMINI.apiVersion,
    timeout: timeoutMs,
    retryOptions: { attempts: GEMINI.retryAttempts },
    ...(fetchImpl ? { fetch: /** @type {any} */ (fetchImpl) } : {}),
  };
  return new GoogleGenAI({ apiKey, httpOptions }).models;
}

/**
 * @param {unknown} apiKey
 * @returns {apiKey is string} true for a non-blank string
 */
const hasKey = (apiKey) => typeof apiKey === 'string' && apiKey.trim().length > 0;

/**
 * Create a Gemini client.
 * @param {object} [opts]
 * @param {string} [opts.apiKey] Gemini API key; the client is unavailable without one
 * @param {string} [opts.model]
 * @param {ModelsApi} [opts.models] injected SDK models API (tests); built from the key otherwise
 * @param {import('./http').FetchLike} [opts.fetchImpl] fetch used by the SDK (tests)
 * @param {number} [opts.timeoutMs]
 * @returns {GeminiClient}
 */
function createGeminiClient({ apiKey, model = DEFAULT_MODEL, models, fetchImpl, timeoutMs = GEMINI.timeoutMs } = {}) {
  const available = hasKey(apiKey);
  const api = available ? models || createSdkModels(apiKey, timeoutMs, fetchImpl) : null;

  /** @type {GeminiClient['generateJson']} */
  async function generateJson(opts) {
    if (!api) throw new GeminiError('Gemini API key not configured');
    try {
      const response = await api.generateContent(buildRequest(model, opts, AbortSignal.timeout(timeoutMs)));
      return parseJsonText(response?.text);
    } catch (err) {
      throw toGeminiError(err);
    }
  }

  return { available, model, generateJson };
}

module.exports = { createGeminiClient, buildRequest, parseJsonText, toGeminiError, thinkingConfigFor, SAFETY_SETTINGS };
