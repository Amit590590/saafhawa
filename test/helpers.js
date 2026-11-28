'use strict';

/** Shared fixtures, a URL-routed fetch mock for Open-Meteo and the Gemini API, and a browser-module loader. */

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { pathToFileURL } = require('node:url');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

/**
 * Hourly fixture: smoggy mornings, cleaner afternoons.
 * @param {number} hour
 * @returns {number}
 */
function fixtureAqi(hour) {
  if (hour >= 13 && hour <= 16) return 120;
  if (hour >= 6 && hour <= 9) return 260;
  return 190;
}

function airFixture() {
  const time = [];
  const us_aqi = [];
  const pm2_5 = [];
  const pm10 = [];
  for (let d = 25; d <= 26; d += 1) {
    for (let h = 0; h < 24; h += 1) {
      const aqi = fixtureAqi(h);
      time.push(`2026-11-${d}T${String(h).padStart(2, '0')}:00`);
      us_aqi.push(aqi);
      pm2_5.push(aqi / 2);
      pm10.push(aqi);
    }
  }
  return {
    latitude: 23.25,
    longitude: 77.41,
    timezone: 'Asia/Kolkata',
    current: { time: '2026-11-25T09:00', us_aqi: 260, pm2_5: 130.4, pm10: 210.2, nitrogen_dioxide: 40.1, carbon_monoxide: 900 },
    hourly: { time, us_aqi, pm2_5, pm10 },
  };
}

const geoFixture = {
  results: [{ name: 'Bhopal', admin1: 'Madhya Pradesh', country: 'India', country_code: 'IN', latitude: 23.25, longitude: 77.4 }],
};

const geoFixtureHi = {
  results: [{ name: 'भोपाल', admin1: 'मध्य प्रदेश', country: 'भारत', country_code: 'IN', latitude: 23.25, longitude: 77.4 }],
};

const planFixture = {
  summary: 'Very unhealthy air this morning; go out between 13:00 and 15:00.',
  routine: [{ time: '13:00', title: 'Walk', detail: 'Short walk in the cleanest window.', impact: '~54% lower PM2.5 dose (approx.)' }],
  indoorHacks: [{ title: 'Seal windows', detail: 'Use wet towels.', impact: '~25% lower indoor PM2.5' }],
  sustainableAlternatives: [{ title: 'Take metro', detail: '3 days/week', impact: '~3 kg CO2e/day saved' }],
  healthAlerts: ['Kids should wear N95 outside.'],
};

/** A real fetch Response with a JSON body (the Gemini SDK reads headers and body like a browser would). */
function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** A Gemini generateContent REST response whose text part is `obj` as JSON. */
function geminiResponse(obj) {
  return jsonResponse({ candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(obj) }] }, finishReason: 'STOP' }] });
}

/** Route a Gemini call to the configured mock behaviour. */
function geminiMock(opts, init) {
  if (opts.geminiFail) return jsonResponse({ error: { code: 429, message: 'quota', status: 'RESOURCE_EXHAUSTED' } }, 429);
  if (typeof opts.gemini === 'function') return opts.gemini(JSON.parse(init.body));
  return geminiResponse(opts.gemini || planFixture);
}

/** Route an Open-Meteo geocoding call (Hindi names when language=hi). */
function geoMock(opts, url) {
  if (opts.geoEmpty) return jsonResponse({});
  return jsonResponse(new URL(url).searchParams.get('language') === 'hi' ? geoFixtureHi : geoFixture);
}

/** Route an Open-Meteo air-quality call. */
function airMock(opts) {
  return opts.airFail ? jsonResponse({ error: true }, 500) : jsonResponse(airFixture());
}

/**
 * Fetch mock routing by host: Open-Meteo geocoding / air quality and the Gemini API.
 * @param {object} [opts]
 * @param {Function|object} [opts.gemini] object to return, or function(requestBody) -> Response
 * @param {boolean} [opts.geminiFail] Gemini answers 429
 * @param {boolean} [opts.geoEmpty] geocoding finds nothing
 * @param {boolean} [opts.airFail] air quality answers 500
 */
function makeFetch(opts = {}) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, init });
    if (u.startsWith('https://geocoding-api.open-meteo.com')) return geoMock(opts, u);
    if (u.startsWith('https://air-quality-api.open-meteo.com')) return airMock(opts);
    if (u.startsWith('https://generativelanguage.googleapis.com')) return geminiMock(opts, init);
    throw new Error(`Unexpected fetch ${u}`);
  };
  fn.calls = calls;
  return fn;
}

/** Header value from fetch init headers (plain object or Headers). */
function headerOf(init, name) {
  return new Headers(init.headers).get(name);
}

const silentLogger = { warn() {}, error() {}, log() {} };

/** Absolute paths of every frontend JS file under public/. */
function frontendFiles(dir = PUBLIC_DIR) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const full = path.join(dir, d.name);
    if (d.isDirectory()) return frontendFiles(full);
    return d.name.endsWith('.js') ? [full] : [];
  });
}

let esmCopy;

/**
 * Import a browser ES module from public/. public/ is deliberately not an npm package (nothing
 * but the site is served from it), so the modules are copied once into a temp dir marked
 * `"type": "module"` and imported from there.
 * @param {string} rel path relative to public/
 */
function importPublic(rel) {
  if (!esmCopy) {
    esmCopy = fs.mkdtempSync(path.join(os.tmpdir(), 'saafhawa-esm-'));
    fs.cpSync(PUBLIC_DIR, esmCopy, { recursive: true, filter: (src) => fs.statSync(src).isDirectory() || src.endsWith('.js') });
    fs.writeFileSync(path.join(esmCopy, 'package.json'), '{"type":"module"}');
  }
  return import(pathToFileURL(path.join(esmCopy, rel)).href);
}

module.exports = {
  PUBLIC_DIR,
  frontendFiles,
  importPublic,
  airFixture,
  geoFixture,
  planFixture,
  makeFetch,
  jsonResponse,
  geminiResponse,
  headerOf,
  silentLogger,
};
