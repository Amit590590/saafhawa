'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { TTLCache } = require('../src/cache');
const { exposureShiftReduction, commuteImpact, greenerMode } = require('../src/impact');
const { buildFallbackPlan, fallbackChat } = require('../src/fallback');
const { validateProfile } = require('../src/validate');

test('TTLCache expires entries and evicts the oldest', () => {
  let now = 0;
  const c = new TTLCache({ ttlMs: 100, maxEntries: 2, now: () => now });
  c.set('a', 1);
  c.set('b', 2);
  c.set('c', 3);
  assert.equal(c.get('a'), undefined);
  assert.equal(c.get('c'), 3);
  now = 150;
  assert.equal(c.get('c'), undefined);
});

test('TTLCache.getOrLoad coalesces concurrent loads and does not cache failures', async () => {
  const c = new TTLCache();
  let calls = 0;
  const loader = async () => {
    calls += 1;
    return 'v';
  };
  const [a, b] = await Promise.all([c.getOrLoad('k', loader), c.getOrLoad('k', loader)]);
  assert.equal(a, 'v');
  assert.equal(b, 'v');
  assert.equal(calls, 1);
  await assert.rejects(
    c.getOrLoad('bad', async () => {
      throw new Error('x');
    }),
  );
  assert.equal(c.get('bad'), undefined);
});

test('impact maths', () => {
  assert.equal(exposureShiftReduction({ avgPm25: 50 }, { avgPm25: 100 }), 50);
  assert.equal(exposureShiftReduction({ avgPm25: 100 }, { avgPm25: 50 }), 0);
  assert.equal(exposureShiftReduction(null, null), null);
  const c = commuteImpact('car', 10, 'metro');
  assert.equal(c.dailyKg, 3.4);
  assert.equal(c.savedDailyKg, 3);
  assert.equal(c.savedAnnualKg, 660);
  assert.equal(greenerMode('car', 2), 'walk');
  assert.equal(greenerMode('car', 6), 'cycle');
  assert.equal(greenerMode('bus', 20), 'metro');
  assert.equal(greenerMode('wfh', 0), 'wfh');
});

const report = {
  current: { usAqi: 180, band: { label: 'Unhealthy', labelHi: 'अस्वास्थ्यकर' } },
  best: { label: '14:00–16:00', avgAqi: 110, avgPm25: 40 },
  worst: { label: '07:00–09:00', avgAqi: 240, avgPm25: 100 },
};

test('fallback plan is personalised and every item explains impact', () => {
  const p = validateProfile({
    children: 2,
    respiratory: true,
    cookingFuel: 'biomass',
    commuteMode: 'car',
    commuteKm: 15,
    hasPurifier: true,
  }).value;
  const plan = buildFallbackPlan(report, p, 'en');
  const all = [...plan.routine, ...plan.indoorHacks, ...plan.sustainableAlternatives];
  assert.ok(all.every((i) => i.title && i.impact));
  assert.match(plan.summary, /14:00–16:00/);
  assert.ok(plan.routine.some((r) => /~60% lower PM2\.5/.test(r.impact)));
  assert.ok(plan.sustainableAlternatives.some((s) => /LPG/.test(s.title)));
  assert.ok(plan.sustainableAlternatives.some((s) => /metro/.test(s.title)));
  assert.ok(plan.healthAlerts.length >= 2);
});

test('fallback plan and chat are available in Hindi', () => {
  const p = validateProfile({}).value;
  const plan = buildFallbackPlan(report, p, 'hi');
  assert.match(plan.summary, /अभी हवा/);
  assert.match(fallbackChat(report, 'hi').answer, /AQI 180/);
});

test('fallback plan without forecast windows uses safe defaults and adapts to the household', () => {
  const noWindows = { current: { usAqi: null, band: null }, best: null, worst: null };
  const wfh = validateProfile({ workFromHome: true, adults: 1 }).value;
  const plan = buildFallbackPlan(noWindows, wfh, 'en');
  assert.match(plan.summary, /US AQI 0 \(—\)/);
  assert.match(plan.summary, /14:00–16:00/);
  assert.deepEqual(plan.healthAlerts, []);
  assert.ok(!plan.sustainableAlternatives.some((s) => /Switch/.test(s.title)), 'no commute switch when working from home');
  assert.deepEqual(
    plan.routine.map((r) => r.time),
    [...plan.routine.map((r) => r.time)].sort(),
  );
  const cyclist = validateProfile({ commuteMode: 'cycle', commuteKm: 5 }).value;
  assert.ok(!buildFallbackPlan(report, cyclist).sustainableAlternatives.some((s) => /Switch/.test(s.title)));
  assert.deepEqual(fallbackChat(noWindows, 'en').followUps, []);
  assert.doesNotMatch(fallbackChat(noWindows, 'en').answer, /cleanest window/);
});

test('Hindi fallback localises every field, including commute and fuel advice', () => {
  const p = validateProfile({ commuteMode: 'two_wheeler', commuteKm: 6, cookingFuel: 'kerosene', pregnant: true }).value;
  const plan = buildFallbackPlan(report, p, 'hi');
  const text = JSON.stringify(plan);
  assert.match(text, /दोपहिया की जगह साइकिल/);
  assert.match(text, /उज्ज्वला/);
  assert.ok(plan.healthAlerts.length === 1 && /N95/.test(plan.healthAlerts[0]));
  assert.doesNotMatch(text, /Switch|Avoid outdoor/);
});
