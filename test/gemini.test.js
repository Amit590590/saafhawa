'use strict';

/** Gemini client on the official Google Gen AI SDK (@google/genai): request shape, parsing, error mapping. */

const test = require('node:test');
const assert = require('node:assert/strict');
const config = require('../src/config');
const { GeminiError } = require('../src/errors');
const {
  createGeminiClient,
  buildRequest,
  parseJsonText,
  toGeminiError,
  isRetryable,
  modelChain,
  attemptTimeout,
  thinkingConfigFor,
} = require('../src/gemini');
const { geminiResponse, jsonResponse, headerOf } = require('./helpers');

const request = { system: 'sys', prompt: 'p', schema: { type: 'OBJECT' } };

test('SDK request goes to the v1beta generateContent endpoint with the key in a header', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return geminiResponse({ answer: 'hi', followUps: [] });
  };
  const g = createGeminiClient({ apiKey: 'test-key', fetchImpl });
  assert.equal(g.available, true);
  assert.equal(g.model, config.DEFAULT_MODEL);
  assert.deepEqual(g.models, [config.DEFAULT_MODEL, config.DEFAULT_FALLBACK_MODEL]);
  assert.deepEqual(await g.generateJson(request), { data: { answer: 'hi', followUps: [] }, model: config.DEFAULT_MODEL });
  assert.equal(calls.length, 1);
  const [{ url, init }] = calls;
  assert.equal(url, `https://generativelanguage.googleapis.com/${config.GEMINI.apiVersion}/models/gemini-3.5-flash:generateContent`);
  assert.equal(headerOf(init, 'x-goog-api-key'), 'test-key');
  assert.ok(!url.includes('test-key'), 'key must never be in the URL');
  const body = JSON.parse(init.body);
  assert.equal(body.systemInstruction.parts[0].text, 'sys');
  assert.equal(body.contents[0].parts[0].text, 'p');
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  assert.deepEqual(body.generationConfig.responseSchema, { type: 'OBJECT' });
  assert.deepEqual(body.generationConfig.thinkingConfig, { thinkingLevel: 'low' });
  assert.equal(body.safetySettings.length, 2);
});

test('an overloaded primary model falls back to the lighter model (one SDK call each, no retries)', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    if (urls.length === 1) return jsonResponse({ error: { code: 503, message: 'high demand', status: 'UNAVAILABLE' } }, 503);
    return geminiResponse({ ok: true });
  };
  const g = createGeminiClient({ apiKey: 'k', fetchImpl });
  assert.deepEqual(await g.generateJson(request), { data: { ok: true }, model: config.DEFAULT_FALLBACK_MODEL });
  assert.equal(urls.length, 2);
  assert.match(urls[0], /gemini-3\.5-flash:generateContent$/);
  assert.match(urls[1], /gemini-3\.5-flash-lite:generateContent$/);
});

test('when every model fails the last error is raised; bad requests are not retried', async () => {
  let count = 0;
  const failWith = (status) => async () => {
    count += 1;
    return jsonResponse({ error: { code: status, message: 'nope', status: 'X' } }, status);
  };
  const quota = createGeminiClient({ apiKey: 'k', fetchImpl: failWith(429) });
  await assert.rejects(quota.generateJson(request), (err) => err instanceof GeminiError && err.upstreamStatus === 429);
  assert.equal(count, 2);
  count = 0;
  const bad = createGeminiClient({ apiKey: 'k', fetchImpl: failWith(400) });
  await assert.rejects(bad.generateJson(request), /400/);
  assert.equal(count, 1, 'a 400 would fail on any model');
  count = 0;
  const single = createGeminiClient({ apiKey: 'k', fallbackModel: '', fetchImpl: failWith(503) });
  await assert.rejects(single.generateJson(request), /503/);
  assert.equal(count, 1);
});

test('an exhausted time budget stops before calling another model', async () => {
  let calls = 0;
  const models = {
    generateContent: async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 30));
      throw Object.assign(new Error('slow'), { status: 503 });
    },
  };
  const g = createGeminiClient({ apiKey: 'k', models, timeoutMs: 20 });
  await assert.rejects(g.generateJson(request), /503/);
  assert.equal(calls, 1);
});

test('model chain and per-attempt time budget', () => {
  assert.deepEqual(modelChain('a', 'b'), ['a', 'b']);
  assert.deepEqual(modelChain('a', 'a'), ['a']);
  assert.deepEqual(modelChain('a', ''), ['a']);
  assert.deepEqual(modelChain('a', undefined), ['a']);
  assert.equal(attemptTimeout(0, 2, 25000), config.GEMINI.primaryTimeoutMs);
  assert.equal(attemptTimeout(0, 2, 5000), 5000);
  assert.equal(attemptTimeout(1, 2, 9000), 9000);
  assert.equal(attemptTimeout(0, 1, 25000), 25000);
  assert.equal(isRetryable(new GeminiError('x', 503)), true);
  assert.equal(isRetryable(new GeminiError('x')), true);
  assert.equal(isRetryable(new GeminiError('x', 403)), false);
});

test('injected SDK models API receives typed parameters and an abort signal', async () => {
  let params;
  const models = {
    generateContent: async (p) => {
      params = p;
      return { text: '{"ok":true}' };
    },
  };
  const g = createGeminiClient({ apiKey: 'k', model: 'gemini-2.5-flash', models, timeoutMs: 1234 });
  assert.deepEqual(await g.generateJson({ ...request, temperature: 0.1, maxOutputTokens: 99 }), {
    data: { ok: true },
    model: 'gemini-2.5-flash',
  });
  assert.equal(params.model, 'gemini-2.5-flash');
  assert.equal(params.config.temperature, 0.1);
  assert.equal(params.config.maxOutputTokens, 99);
  assert.deepEqual(params.config.thinkingConfig, { thinkingBudget: 0 });
  assert.ok(params.config.abortSignal instanceof AbortSignal);
});

test('client without a key is unavailable and never calls the API', async () => {
  let called = false;
  const models = {
    generateContent: async () => {
      called = true;
      return { text: '{}' };
    },
  };
  for (const apiKey of [undefined, '', '   ']) {
    const g = createGeminiClient({ apiKey, models });
    assert.equal(g.available, false);
    await assert.rejects(g.generateJson(request), /not configured/);
  }
  assert.equal(called, false);
});

test('bad model output and SDK failures become GeminiErrors', async () => {
  const reply = (value) => createGeminiClient({ apiKey: 'k', fallbackModel: '', models: { generateContent: async () => value } });
  await assert.rejects(reply({ text: 'not json' }).generateJson(request), /invalid JSON/);
  await assert.rejects(reply({ text: '' }).generateJson(request), /no content/);
  await assert.rejects(reply(undefined).generateJson(request), /no content/);
  const failing = createGeminiClient({
    apiKey: 'k',
    fallbackModel: '',
    models: {
      generateContent: async () => {
        throw Object.assign(new Error('aborted'), { name: 'TimeoutError' });
      },
    },
  });
  await assert.rejects(failing.generateJson(request), /timed out/);
});

test('toGeminiError keeps messages short and typed', () => {
  const same = new GeminiError('x');
  assert.equal(toGeminiError(same), same);
  const overloaded = toGeminiError({ status: 503, message: 'overloaded' });
  assert.match(overloaded.message, /responded 503: overloaded/);
  assert.equal(overloaded.upstreamStatus, 503);
  assert.match(toGeminiError(Object.assign(new Error(''), { name: 'AbortError' })).message, /timed out/);
  assert.match(toGeminiError(new TypeError('fetch failed')).message, /request failed: fetch failed/);
  assert.match(toGeminiError(null).message, /request failed: error/);
  const long = toGeminiError({ status: 500, message: 'x'.repeat(5000) }).message;
  assert.ok(long.length < config.GEMINI.errorDetailChars + 40);
});

test('request builder, thinking config and JSON parsing', () => {
  assert.deepEqual(thinkingConfigFor('gemini-2.5-flash-lite'), { thinkingConfig: { thinkingBudget: 0 } });
  assert.deepEqual(thinkingConfigFor('gemini-3.5-flash'), { thinkingConfig: { thinkingLevel: 'low' } });
  assert.deepEqual(thinkingConfigFor('other-model'), {});
  const req = buildRequest('gemini-3.5-flash', request);
  assert.equal(req.config.temperature, config.GEMINI.defaultTemperature);
  assert.equal(req.config.maxOutputTokens, config.GEMINI.defaultMaxOutputTokens);
  assert.equal(req.config.responseMimeType, 'application/json');
  assert.equal(req.config.abortSignal, undefined);
  assert.deepEqual(parseJsonText('{"a":1}'), { a: 1 });
  assert.throws(() => parseJsonText(42), GeminiError);
});
