// @ts-check
'use strict';

const { exposureShiftReduction, commuteImpact, greenerMode } = require('./impact');

/**
 * Rule-based plan used when Gemini is unavailable (no key, quota, timeout, invalid output).
 * Same shape as the Gemini plan so the UI renders it identically; marked source:"fallback".
 * Copy is stored as bilingual {en, hi} pairs and localised by `pick`.
 */

/** @typedef {'en' | 'hi'} Lang */
/** @typedef {{en: string, hi: string}} Text */
/** @typedef {{time?: string, title: string, detail: string, impact: string}} PlanItem */
/** @typedef {{summary: string, routine: PlanItem[], indoorHacks: PlanItem[], sustainableAlternatives: PlanItem[], healthAlerts: string[]}} Plan */

/** Fuels whose smoke makes switching to LPG/PNG/induction worthwhile. */
const SOLID_FUELS = Object.freeze(['biomass', 'kerosene', 'coal']);
/** US AQI above which vulnerable members get a health alert. */
const ALERT_AQI = 100;
/** Used only when the forecast has no best/worst window. */
const DEFAULT_BEST_LABEL = '14:00–16:00';
const DEFAULT_WORST_LABEL = '07:00–09:00';
const EMPTY = '—';

/** @type {Readonly<Record<string, Text>>} */
const MODE_LABEL = Object.freeze({
  wfh: { en: 'work from home', hi: 'घर से काम' },
  walk: { en: 'walking', hi: 'पैदल' },
  cycle: { en: 'cycling', hi: 'साइकिल' },
  metro: { en: 'metro', hi: 'मेट्रो' },
  bus: { en: 'bus', hi: 'बस' },
  auto: { en: 'auto-rickshaw', hi: 'ऑटो' },
  two_wheeler: { en: 'two-wheeler', hi: 'दोपहिया' },
  car: { en: 'car', hi: 'कार' },
});

/** Static indoor hacks (independent of the forecast). */
const INDOOR_HACKS = Object.freeze([
  {
    title: { en: 'DIY box-fan filter', hi: 'DIY बॉक्स-फ़ैन फ़िल्टर' },
    detail: {
      en: 'Tape a MERV-13 / HEPA-grade filter to the back of a table fan for a low-cost purifier.',
      hi: 'टेबल फ़ैन के पीछे MERV-13/HEPA फ़िल्टर टेप करें - सस्ता प्यूरीफ़ायर।',
    },
    impact: {
      en: 'Studies show ~40-60% PM2.5 reduction in a small closed room (approx.) for under ₹2,000.',
      hi: 'छोटे बंद कमरे में ₹2,000 से कम में लगभग 40-60% PM2.5 कमी।',
    },
  },
  {
    title: { en: 'Wet-mop, don’t sweep', hi: 'झाड़ू नहीं, गीला पोंछा' },
    detail: {
      en: 'Dry sweeping re-suspends settled dust; damp-mop floors and wipe sills daily.',
      hi: 'सूखी झाड़ू धूल उड़ाती है; रोज़ गीला पोंछा लगाएँ और खिड़की की चौखट पोंछें।',
    },
    impact: {
      en: 'Reduces re-suspended coarse dust (PM10) indoors noticeably (approx. 20%+).',
      hi: 'घर में उड़ने वाली मोटी धूल (PM10) लगभग 20%+ कम।',
    },
  },
  {
    title: { en: 'No indoor smoke sources', hi: 'घर में धुआँ नहीं' },
    detail: {
      en: 'Skip incense, dhoop, mosquito coils and candles on smoggy days.',
      hi: 'प्रदूषित दिनों में अगरबत्ती, धूप, मच्छर कॉइल और मोमबत्ती न जलाएँ।',
    },
    impact: {
      en: 'One mosquito coil can emit PM2.5 comparable to dozens of cigarettes (approx.).',
      hi: 'एक मच्छर कॉइल का धुआँ कई सिगरेटों जितना PM2.5 दे सकता है।',
    },
  },
  {
    title: { en: 'Plants: nice, not a purifier', hi: 'पौधे: अच्छे, पर प्यूरीफ़ायर नहीं' },
    detail: {
      en: 'Keep plants for wellbeing, but don’t rely on them to clean smog.',
      hi: 'पौधे मन के लिए रखें, पर धुआँ साफ़ करने के लिए उन पर निर्भर न रहें।',
    },
    impact: {
      en: 'Measured room-scale PM2.5 effect of houseplants is negligible - spend on filtration first.',
      hi: 'कमरे के स्तर पर पौधों का PM2.5 असर नगण्य - पहले फ़िल्टर पर खर्च करें।',
    },
  },
]);

/** Switching away from solid cooking fuels. */
const CLEAN_COOKING = Object.freeze({
  title: { en: 'Move to LPG/PNG or induction', hi: 'LPG/PNG या इंडक्शन अपनाएँ' },
  detail: {
    en: 'Check PM Ujjwala Yojana eligibility for an LPG connection; induction works well for daily cooking.',
    hi: 'LPG कनेक्शन के लिए PM उज्ज्वला योजना देखें; रोज़ के खाने के लिए इंडक्शन बढ़िया है।',
  },
  impact: {
    en: 'Can cut kitchen PM2.5 from several hundred to tens of µg/m³ (approx. 80-90% lower).',
    hi: 'रसोई का PM2.5 सैकड़ों से दसियों µg/m³ तक - लगभग 80-90% कमी।',
  },
});

/** Alternatives that apply to every household. */
const GENERAL_ALTERNATIVES = Object.freeze([
  {
    title: { en: 'Never burn leaves or waste', hi: 'पत्ते या कचरा कभी न जलाएँ' },
    detail: {
      en: 'Compost dry leaves; report open burning on the Sameer app / municipal helpline.',
      hi: 'सूखे पत्तों की खाद बनाएँ; खुले में जलाने की शिकायत समीर ऐप/नगर निगम हेल्पलाइन पर करें।',
    },
    impact: {
      en: 'Open waste burning is a major winter PM2.5 source; one pile avoided protects the whole lane.',
      hi: 'सर्दियों में खुले में कचरा जलाना PM2.5 का बड़ा स्रोत है; एक ढेर रोकना पूरी गली को बचाता है।',
    },
  },
  {
    title: { en: 'Carpool / combine trips', hi: 'कारपूल / काम एक साथ निपटाएँ' },
    detail: { en: 'Group errands into one trip during the cleaner window.', hi: 'साफ़ समय में सारे काम एक ही चक्कर में निपटाएँ।' },
    impact: {
      en: 'Each car trip avoided saves ~0.17 kg CO2e per km (approx.).',
      hi: 'हर टाली गई कार यात्रा से लगभग 0.17 किग्रा CO2e/किमी बचत।',
    },
  },
]);

/** Evening cooking routine item. */
const COOKING_ROUTINE = Object.freeze({
  time: '19:00',
  title: { en: 'Cook with lid on, exhaust running', hi: 'ढक्कन लगाकर, एग्ज़ॉस्ट चलाकर पकाएँ' },
  detail: {
    en: 'Run the kitchen chimney/exhaust fan and keep the kitchen door closed while frying.',
    hi: 'तलते समय चिमनी/एग्ज़ॉस्ट चलाएँ और रसोई का दरवाज़ा बंद रखें।',
  },
  impact: {
    en: 'Exhaust ventilation can cut cooking-related PM2.5 by roughly half (approx.).',
    hi: 'एग्ज़ॉस्ट से खाना पकाने का PM2.5 लगभग आधा।',
  },
});

/** Bedtime routine item, with or without a purifier. */
const BEDROOM_ROUTINE = Object.freeze({
  purifier: {
    detail: {
      en: 'Run the purifier in the bedroom with door shut, 1 hour before sleep.',
      hi: 'सोने से 1 घंटा पहले बेडरूम में दरवाज़ा बंद कर प्यूरीफ़ायर चलाएँ।',
    },
    impact: {
      en: 'A room-sized HEPA purifier typically lowers indoor PM2.5 ~50-80% (approx.) over 8 hours of sleep.',
      hi: 'कमरे के हिसाब से HEPA प्यूरीफ़ायर 8 घंटे की नींद में PM2.5 लगभग 50-80% घटाता है।',
    },
  },
  sealed: {
    detail: {
      en: 'Pick one room as the clean room: seal gaps with tape/wet towel, no incense or mosquito coils.',
      hi: 'एक कमरा साफ़-हवा कमरा बनाएँ: दरारें टेप/गीले तौलिये से बंद करें, अगरबत्ती/कॉइल न जलाएँ।',
    },
    impact: {
      en: 'Sealing and avoiding indoor smoke sources can lower bedroom PM2.5 ~20-30% (approx.).',
      hi: 'दरारें बंद करने और धुआँ न करने से बेडरूम PM2.5 लगभग 20-30% कम।',
    },
  },
});

/**
 * Localise a bilingual text.
 * @param {Text} text
 * @param {Lang} lang
 * @returns {string}
 */
const pick = (text, lang) => text[lang];

/**
 * Localise every bilingual field of a copy item (strings such as `time` pass through).
 * @param {Record<string, Text | string>} item
 * @param {Lang} lang
 * @returns {any}
 */
function localize(item, lang) {
  return Object.fromEntries(Object.entries(item).map(([k, v]) => [k, typeof v === 'string' ? v : pick(v, lang)]));
}

/**
 * Normalise a language code to 'en' | 'hi'.
 * @param {string} lang
 * @returns {Lang}
 */
const toLang = (lang) => (lang === 'hi' ? 'hi' : 'en');

/**
 * Forecast facts the routine is built from, with safe defaults when windows are missing.
 * @param {any} report
 * @param {Lang} lang
 * @returns {{aqi: number, bandLabel: string, best: {label: string, avgAqi: number}, worst: {label: string, avgAqi: number}, shift: number}}
 */
function forecastContext(report, lang) {
  const aqi = report.current.usAqi ?? 0;
  const band = report.current.band;
  return {
    aqi,
    bandLabel: band ? band[lang === 'hi' ? 'labelHi' : 'label'] : EMPTY,
    best: report.best || { label: DEFAULT_BEST_LABEL, avgAqi: aqi },
    worst: report.worst || { label: DEFAULT_WORST_LABEL, avgAqi: aqi },
    shift: exposureShiftReduction(report.best, report.worst) ?? 0,
  };
}

/**
 * Routine items that depend on the forecast windows.
 * @param {ReturnType<typeof forecastContext>} ctx
 * @returns {Record<string, Text | string>[]}
 */
function windowRoutine({ best, worst, shift }) {
  return [
    {
      time: '06:30',
      title: { en: 'Check AQI before opening windows', hi: 'खिड़की खोलने से पहले AQI देखें' },
      detail: { en: `Keep windows shut until the cleaner window (${best.label}).`, hi: `साफ़ समय (${best.label}) तक खिड़कियाँ बंद रखें।` },
      impact: {
        en: '~20-30% lower indoor PM2.5 (approx.) by not letting peak-hour smog in.',
        hi: 'पीक समय का धुआँ अंदर न आने से घर में PM2.5 लगभग 20-30% कम।',
      },
    },
    {
      time: worst.label.slice(0, 5),
      title: { en: 'Avoid outdoor activity', hi: 'बाहर की गतिविधि टालें' },
      detail: {
        en: `Worst air expected ${worst.label} (avg AQI ${worst.avgAqi}). Stay indoors; postpone walks.`,
        hi: `${worst.label} सबसे खराब हवा (औसत AQI ${worst.avgAqi})। घर में रहें, सैर टालें।`,
      },
      impact: { en: 'Skipping this window avoids your highest-dose hours of the day.', hi: 'दिन के सबसे ज़्यादा प्रदूषण वाले घंटे से बचाव।' },
    },
    {
      time: best.label.slice(0, 5),
      title: { en: 'Errands, play & ventilation window', hi: 'काम-काज, खेल और हवादारी का समय' },
      detail: {
        en: `Best air expected ${best.label} (avg AQI ${best.avgAqi}). Do outdoor tasks and air the house for 10 minutes.`,
        hi: `${best.label} सबसे अच्छी हवा (औसत AQI ${best.avgAqi})। बाहर के काम करें, 10 मिनट घर हवादार करें।`,
      },
      impact: {
        en: `~${shift}% lower PM2.5 dose (approx.) vs doing the same activity in the worst window.`,
        hi: `सबसे खराब समय की तुलना में लगभग ${shift}% कम PM2.5 सेवन।`,
      },
    },
  ];
}

/**
 * The full time-sorted routine.
 * @param {ReturnType<typeof forecastContext>} ctx
 * @param {import('./validate').Profile} profile
 * @param {Lang} lang
 * @returns {PlanItem[]}
 */
function buildRoutine(ctx, profile, lang) {
  const bedroom = profile.hasPurifier ? BEDROOM_ROUTINE.purifier : BEDROOM_ROUTINE.sealed;
  const bedtime = { time: '21:30', title: { en: 'Clean-air bedroom for the night', hi: 'रात के लिए साफ़-हवा वाला बेडरूम' }, ...bedroom };
  const items = [...windowRoutine(ctx), COOKING_ROUTINE, bedtime].map((item) => localize(item, lang));
  return items.sort((a, b) => a.time.localeCompare(b.time));
}

/**
 * Commute switch suggestion, or null when there is nothing greener to switch to.
 * @param {import('./validate').Profile} profile
 * @param {Lang} lang
 * @returns {PlanItem | null}
 */
function commuteAlternative(profile, lang) {
  const alt = greenerMode(profile.commuteMode, profile.commuteKm);
  if (profile.workFromHome || alt === profile.commuteMode) return null;
  const { savedDailyKg, savedAnnualKg } = commuteImpact(profile.commuteMode, profile.commuteKm, alt);
  const from = pick(MODE_LABEL[profile.commuteMode], lang);
  const to = pick(MODE_LABEL[alt], lang);
  const km = profile.commuteKm;
  return localize(
    {
      title: { en: `Switch ${from} to ${to}`, hi: `${from} की जगह ${to}` },
      detail: {
        en: `For your ~${km} km commute, try ${to} at least 3 days a week.`,
        hi: `आपके ~${km} किमी सफ़र के लिए हफ़्ते में कम से कम 3 दिन ${to} आज़माएँ।`,
      },
      impact: {
        en: `~${savedDailyKg} kg CO2e saved per day (~${savedAnnualKg} kg/yr, approx.) plus less tailpipe PM on your street.`,
        hi: `रोज़ लगभग ${savedDailyKg} किग्रा CO2e की बचत (~${savedAnnualKg} किग्रा/वर्ष) और सड़क पर कम धुआँ।`,
      },
    },
    lang,
  );
}

/**
 * Sustainable alternatives tailored to commute and cooking fuel.
 * @param {import('./validate').Profile} profile
 * @param {Lang} lang
 * @returns {PlanItem[]}
 */
function buildAlternatives(profile, lang) {
  const cooking = SOLID_FUELS.includes(profile.cookingFuel) ? localize(CLEAN_COOKING, lang) : null;
  const general = GENERAL_ALTERNATIVES.map((item) => localize(item, lang));
  return [commuteAlternative(profile, lang), cooking, ...general].filter(Boolean);
}

/**
 * True when the household has someone at higher risk from smog.
 * @param {import('./validate').Profile} profile
 * @returns {boolean}
 */
function hasVulnerableMember(profile) {
  return profile.children > 0 || profile.elderly > 0 || profile.respiratory || profile.pregnant;
}

/**
 * Health alerts for vulnerable members.
 * @param {ReturnType<typeof forecastContext>} ctx
 * @param {import('./validate').Profile} profile
 * @param {Lang} lang
 * @returns {string[]}
 */
function buildAlerts({ aqi, bandLabel }, profile, lang) {
  /** @type {Text[]} */
  const alerts = [];
  if (aqi > ALERT_AQI && hasVulnerableMember(profile)) {
    alerts.push({
      en: `AQI ${aqi} (${bandLabel}): children, elderly and anyone with asthma should limit outdoor time and wear a well-fitted N95 outside (~90% PM2.5 filtration, approx.).`,
      hi: `AQI ${aqi} (${bandLabel}): बच्चे, बुज़ुर्ग और अस्थमा वाले बाहर कम जाएँ और बाहर सही फ़िट N95 पहनें (~90% PM2.5 रोकता है)।`,
    });
  }
  if (profile.respiratory) {
    alerts.push({
      en: 'Keep inhalers/medicines handy; see a doctor if breathlessness or chest tightness increases.',
      hi: 'इनहेलर/दवा पास रखें; साँस फूलने या सीने में जकड़न बढ़े तो डॉक्टर को दिखाएँ।',
    });
  }
  return alerts.map((text) => pick(text, lang));
}

/**
 * Build the rule-based plan (same shape as a sanitised Gemini plan).
 * @param {any} report air report from the Open-Meteo client
 * @param {import('./validate').Profile} profile validated profile
 * @param {string} [lang='en'] 'en' or 'hi'
 * @returns {Plan}
 */
function buildFallbackPlan(report, profile, lang = 'en') {
  const l = toLang(lang);
  const ctx = forecastContext(report, l);
  const summary = {
    en: `Air now: US AQI ${ctx.aqi} (${ctx.bandLabel}). Plan outdoor time for ${ctx.best.label} and stay in during ${ctx.worst.label}.`,
    hi: `अभी हवा: US AQI ${ctx.aqi} (${ctx.bandLabel})। बाहर का काम ${ctx.best.label} में करें, ${ctx.worst.label} में घर पर रहें।`,
  };
  return {
    summary: pick(summary, l),
    routine: buildRoutine(ctx, profile, l),
    indoorHacks: INDOOR_HACKS.map((item) => localize(item, l)),
    sustainableAlternatives: buildAlternatives(profile, l),
    healthAlerts: buildAlerts(ctx, profile, l),
  };
}

/**
 * Short rule-based chat answer used when Gemini is unavailable.
 * @param {any} report air report
 * @param {string} [lang='en'] 'en' or 'hi'
 * @returns {{answer: string, followUps: string[]}}
 */
function fallbackChat(report, lang = 'en') {
  const aqi = report.current.usAqi;
  const best = report.best?.label;
  const answer = {
    en: `The AI assistant is unavailable right now. Current US AQI is ${aqi}${best ? `; the cleanest window is ${best}` : ''}. Keep windows shut, wear an N95 outdoors, and follow the plan above.`,
    hi: `AI सहायक अभी उपलब्ध नहीं है। अभी US AQI ${aqi} है${best ? `; सबसे साफ़ समय ${best}` : ''}। खिड़कियाँ बंद रखें, बाहर N95 पहनें और ऊपर दी गई योजना देखें।`,
  };
  return { answer: pick(answer, toLang(lang)), followUps: [] };
}

module.exports = { buildFallbackPlan, fallbackChat, localize };
