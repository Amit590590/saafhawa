'use strict';

/** Gemini client on the official Google Gen AI SDK (@google/genai): request shape, parsing, error mapping. */

const test = require('node:test');
const assert = require('node:assert/strict');
const config = require('../src/config');
const { GeminiError } = require('../src/errors');
const { createGeminiClient, buildRequest, parseJsonText, toGeminiError, thinkingConfigFor } = require('../src/gemini');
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
  assert.deepEqual(await g.generateJson(request), { answer: 'hi', followUps: [] });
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

test('SDK does not retry a failed call (fallback is faster than a retry)', async () => {
  let count = 0;
  const fetchImpl = async () => {
    count += 1;
    return jsonResponse({ error: { code: 429, message: 'quota', status: 'RESOURCE_EXHAUSTED' } }, 429);
  };
  const g = createGeminiClient({ apiKey: 'k', fetchImpl });
  await assert.rejects(g.generateJson(request), (err) => err instanceof GeminiError && /429/.test(err.message));
  assert.equal(count, 1);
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
  assert.deepEqual(await g.generateJson({ ...request, temperature: 0.1, maxOutputTokens: 99 }), { ok: true });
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
  const reply = (value) => createGeminiClient({ apiKey: 'k', models: { generateContent: async () => value } });
  await assert.rejects(reply({ text: 'not json' }).generateJson(request), /invalid JSON/);
  await assert.rejects(reply({ text: '' }).generateJson(request), /no content/);
  await assert.rejects(reply(undefined).generateJson(request), /no content/);
  const failing = createGeminiClient({
    apiKey: 'k',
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
  assert.match(toGeminiError({ status: 503, message: 'overloaded' }).message, /responded 503: overloaded/);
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
