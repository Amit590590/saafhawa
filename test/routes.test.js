'use strict';

/** Integration tests for the routes and services with a mocked Gemini SDK and mocked Open-Meteo. */

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { createServices, toAirError } = require('../src/services');
const { createAirClient, coordinatePlace, DEFAULT_PLACE_NAME } = require('../src/openmeteo');
const { UpstreamError, AppError, ValidationError, requireValid } = require('../src/errors');
const config = require('../src/config');
const { makeFetch, planFixture, silentLogger, jsonResponse } = require('./helpers');

/** Fake SDK `models` API: returns queued JSON replies (or throws queued errors) and records requests. */
function fakeModels(...replies) {
  const requests = [];
  return {
    requests,
    generateContent: async (params) => {
      requests.push(params);
      const next = replies.length > 1 ? replies.shift() : replies[0];
      if (next instanceof Error) throw next;
      return { text: JSON.stringify(next) };
    },
  };
}

async function start({ models, mock, apiKey = 'k', logger = silentLogger } = {}) {
  const fetchImpl = makeFetch(mock);
  const { createGeminiClient } = require('../src/gemini');
  const geminiClient = createGeminiClient({ apiKey, models });
  const app = createApp({ fetchImpl, geminiClient, logger });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, body) =>
    fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { base, post, fetchImpl, close: () => new Promise((r) => server.close(r)) };
}

const body = { location: { city: 'Bhopal' }, profile: { adults: 2, children: 1 } };

test('GET /api/health lists the primary and fallback models', async (t) => {
  const s = await start({ models: fakeModels({}) });
  t.after(s.close);
  const json = await (await fetch(`${s.base}/api/health`)).json();
  assert.deepEqual(json, {
    ok: true,
    ai: true,
    model: config.DEFAULT_MODEL,
    models: [config.DEFAULT_MODEL, config.DEFAULT_FALLBACK_MODEL],
  });
});

test('GET /api/air?lang=hi returns the place name in Hindi', async (t) => {
  const s = await start({ models: fakeModels({}) });
  t.after(s.close);
  const hi = await (await fetch(`${s.base}/api/air?city=Bhopal&lang=hi`)).json();
  const en = await (await fetch(`${s.base}/api/air?city=Bhopal&lang=xx`)).json();
  assert.equal(hi.place.name, 'भोपाल');
  assert.equal(hi.place.country, 'भारत');
  assert.equal(en.place.name, 'Bhopal', 'unknown languages fall back to English');
});

test('POST /api/plan reports the fallback model when the primary is overloaded', async (t) => {
  const overloaded = Object.assign(new Error('high demand'), { status: 503 });
  const models = fakeModels(overloaded, planFixture);
  const s = await start({ models });
  t.after(s.close);
  const json = await (await s.post('/api/plan', { ...body, lang: 'hi' })).json();
  assert.equal(json.source, 'gemini');
  assert.equal(json.model, config.DEFAULT_FALLBACK_MODEL);
  assert.equal(json.lang, 'hi');
  assert.deepEqual(
    models.requests.map((r) => r.model),
    [config.DEFAULT_MODEL, config.DEFAULT_FALLBACK_MODEL],
  );
  assert.match(models.requests[0].contents[0].parts[0].text, /Write the whole response in Hindi/);
  assert.match(models.requests[0].contents[0].parts[0].text, /Location: भोपाल/);
});

test('POST /api/chat answers in Hindi with structured follow-ups', async (t) => {
  const models = fakeModels({ answer: 'शाम 7 बजे के बाद टहलें।', followUps: ['कौन-सा मास्क?', ''] });
  const s = await start({ models });
  t.after(s.close);
  const res = await s.post('/api/chat', { ...body, lang: 'hi', message: 'क्या शाम 5 बजे टहलना ठीक है?' });
  const json = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(json, {
    source: 'gemini',
    model: config.DEFAULT_MODEL,
    lang: 'hi',
    answer: 'शाम 7 बजे के बाद टहलें।',
    followUps: ['कौन-सा मास्क?'],
  });
  assert.equal(models.requests[0].config.responseMimeType, 'application/json');
  assert.deepEqual(models.requests[0].config.responseSchema.required, ['answer', 'followUps']);
});

test('POST /api/chat falls back in Hindi when Gemini output is unusable', async (t) => {
  const s = await start({ models: fakeModels({ answer: '' }) });
  t.after(s.close);
  const json = await (await s.post('/api/chat', { ...body, lang: 'hi', message: 'हवा कैसी है?' })).json();
  assert.equal(json.source, 'fallback');
  assert.match(json.answer, /AI सहायक/);
  assert.deepEqual(json.followUps, []);
});

test('POST /api/chat validates message and profile; unknown routes are JSON 404s', async (t) => {
  const s = await start({ models: fakeModels({}) });
  t.after(s.close);
  const bad = await s.post('/api/chat', { ...body, message: 'ok?', profile: { adults: 'many' } });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /adults must be an integer/);
  const missing = await s.post('/api/chat', { ...body, location: {}, message: 'ok?' });
  assert.equal(missing.status, 400);
  const nf = await fetch(`${s.base}/api/unknown`);
  assert.equal(nf.status, 404);
  assert.deepEqual(await nf.json(), { error: config.MESSAGES.notFound });
});

test('unexpected air-client failures map to a friendly 502 without leaking details', async (t) => {
  const warned = [];
  const airClient = {
    getReport: async () => {
      throw new TypeError('boom');
    },
  };
  const app = createApp({ airClient, apiKey: '', logger: { warn: (...a) => warned.push(a), error() {} } });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  t.after(() => new Promise((r) => server.close(r)));
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/air?city=Bhopal`);
  assert.equal(res.status, 502, 'air failures are mapped to a friendly 502');
  assert.deepEqual(await res.json(), { error: config.MESSAGES.airUnavailable });
  assert.match(String(warned[0]), /boom/);
});

test('services: toAirError maps 404 and hides other upstream details', () => {
  const warned = [];
  const logger = { warn: (...a) => warned.push(a) };
  const nf = toAirError(new UpstreamError('City not found', 404), logger);
  assert.equal(nf.status, 404);
  assert.equal(nf.publicMessage, config.MESSAGES.cityNotFound);
  assert.equal(warned.length, 0);
  const down = toAirError(new Error('ECONNRESET 10.0.0.1'), logger);
  assert.equal(down.status, 502);
  assert.equal(down.publicMessage, config.MESSAGES.airUnavailable);
  assert.equal(warned.length, 1);
  assert.equal(toAirError(undefined, logger).status, 502);
});

test('services: generate returns null without a key, on errors, and on invalid output', async () => {
  const warned = [];
  const logger = { warn: (...a) => warned.push(a.join(' ')) };
  const air = { getReport: async () => ({}) };
  const make = (gemini) => createServices({ air, gemini, logger });
  const off = make({ available: false, model: 'm', models: ['m'], generateJson: async () => ({ data: {}, model: 'm' }) });
  assert.equal(await off.generate('t', {}, () => 1), null);
  const failing = make({
    available: true,
    model: 'm',
    models: ['m'],
    generateJson: async () => {
      throw new Error('quota');
    },
  });
  assert.equal(await failing.generate('t', {}, () => 1), null);
  const invalid = make({ available: true, model: 'm', models: ['m'], generateJson: async () => ({ data: {}, model: 'm' }) });
  assert.equal(await invalid.generate('t', {}, () => null), null);
  const ok = make({ available: true, model: 'm', models: ['m'], generateJson: async () => ({ data: 2, model: 'm2' }) });
  assert.deepEqual(await ok.generate('t', {}, (x) => x * 2), { value: 4, model: 'm2' });
  assert.equal(warned.length, 2);
  assert.match(warned[1], /failed validation/);
  await assert.rejects(ok.loadReport({ city: '' }), ValidationError);
});

test('errors: requireValid unwraps or throws a client-safe ValidationError', () => {
  assert.equal(requireValid({ ok: true, value: 5 }), 5);
  assert.throws(
    () => requireValid({ ok: false, errors: ['a', 'b'] }),
    (err) => err instanceof AppError && err.status === 400 && err.publicMessage === 'a; b',
  );
  assert.throws(() => requireValid({ ok: false }), ValidationError);
});

test('Open-Meteo client: coordinates, labels, malformed payloads and localised cache keys', async () => {
  assert.deepEqual(coordinatePlace({ lat: 1, lon: 2 }), {
    name: DEFAULT_PLACE_NAME,
    admin1: '',
    country: '',
    countryCode: '',
    lat: 1,
    lon: 2,
  });
  assert.equal(coordinatePlace({ lat: 1, lon: 2, label: 'Home' }).name, 'Home');
  const fetchImpl = makeFetch();
  const client = createAirClient({ fetchImpl });
  await client.geocode('Bhopal', 'hi');
  await client.geocode('bhopal', 'hi');
  await client.geocode('Bhopal');
  assert.equal(fetchImpl.calls.length, 2, 'one geocode per language');
  const report = await client.getReport({ lat: 23.25, lon: 77.4, label: 'Home' });
  assert.equal(report.place.name, 'Home');
  const malformed = createAirClient({ fetchImpl: async () => jsonResponse({ current: {} }) });
  await assert.rejects(malformed.airQuality(1, 2), /Malformed/);
  const offline = createAirClient({
    fetchImpl: async () => {
      throw new TypeError('fetch failed');
    },
  });
  await assert.rejects(offline.geocode('Bhopal'), (err) => err instanceof UpstreamError && err.status === 502);
});
