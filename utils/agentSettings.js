// Settings of the AI sales and marketing agents: the booking window, quote validity, the payment lock, follow-up limits, and the mode
// (manual, hybrid, automatic) of marketing and of sales in each market, with the admin stop. The rules are here; the database side is
// services/agentSettings.js. Everything starts on the safe side: manual mode, nothing stopped.

export const MARKETS = ['kerala', 'bangalore', 'chennai'];
export const FUNCTIONS = ['marketing', 'sales'];
export const MODES = ['manual', 'hybrid', 'automatic'];

const perMarket = (value) => Object.fromEntries(MARKETS.map((m) => [m, value]));

export const DEFAULT_AGENT_SETTINGS = {
  // The AI books only an event at least this many days after the day of the booking step; nearer dates go to the sales team.
  bookingWindowDays: perMarket(120),
  // How long a quote's price stays valid. A quote never holds a date.
  quoteValidityDays: 3,
  // The slot lock while the customer pays, and the most it may be extended while a payment is in progress.
  lockMinutes: 10,
  lockExtensionMaxMinutes: 30,
  // "Other customers are interested" counts quotes and locks on the same date or within this many days.
  interestNearbyDays: 3,
  followUp: { maxMessages: 3, withinDays: 7, maxCallAttempts: 2 },
  modes: Object.fromEntries(FUNCTIONS.map((f) => [f, perMarket('manual')])),
  // The admin stop: while true the function acts as manual in every market.
  stopped: { marketing: false, sales: false },
};

// [min, max] of each whole-number setting.
export const LIMITS = {
  bookingWindowDays: [30, 365],
  quoteValidityDays: [1, 30],
  lockMinutes: [5, 30],
  lockExtensionMaxMinutes: [10, 120],
  interestNearbyDays: [0, 14],
  'followUp.maxMessages': [0, 10],
  'followUp.withinDays': [1, 30],
  'followUp.maxCallAttempts': [0, 5],
};

const clone = (v) => JSON.parse(JSON.stringify(v));

export const getPath = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

export const setPath = (obj, path, value) => {
  const keys = path.split('.');
  const last = keys.pop();
  const target = keys.reduce((o, k) => {
    if (o[k] == null || typeof o[k] !== 'object') o[k] = {};
    return o[k];
  }, obj);
  target[last] = value;
  return obj;
};

/** Every leaf of a nested object as { 'a.b.c': value }. */
export const flatten = (obj, prefix = '') =>
  Object.entries(obj ?? {}).reduce((out, [k, v]) => {
    const path = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) Object.assign(out, flatten(v, path));
    else out[path] = v;
    return out;
  }, {});

/** Stored values over the defaults, so a setting added later always has a value. */
export const mergeSettings = (stored = {}) => {
  const out = clone(DEFAULT_AGENT_SETTINGS);
  for (const [path, value] of Object.entries(flatten(stored))) {
    if (getPath(DEFAULT_AGENT_SETTINGS, path) !== undefined) setPath(out, path, value);
  }
  return out;
};

const ruleOf = (path) => {
  const [a, b, c] = path.split('.');
  if (a === 'bookingWindowDays' && MARKETS.includes(b) && !c) return { kind: 'int', limits: LIMITS.bookingWindowDays };
  if (a === 'modes' && FUNCTIONS.includes(b) && MARKETS.includes(c)) return { kind: 'mode' };
  if (a === 'stopped' && FUNCTIONS.includes(b) && !c) return { kind: 'bool' };
  if (LIMITS[path]) return { kind: 'int', limits: LIMITS[path] };
  return null;
};

/**
 * Checks a nested patch such as { bookingWindowDays: { bangalore: 117 }, lockMinutes: 12 }.
 * Returns { ok, changes: { 'bookingWindowDays.bangalore': 117, ... }, errors: [text] } — one unknown or out-of-range setting refuses the whole patch.
 */
export const validatePatch = (patch) => {
  const changes = {};
  const errors = [];
  const flat = flatten(patch);
  if (!Object.keys(flat).length) errors.push('Nothing to change.');
  for (const [path, raw] of Object.entries(flat)) {
    const rule = ruleOf(path);
    if (!rule) {
      errors.push(`"${path}" is not a setting.`);
    } else if (rule.kind === 'int') {
      const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
      const [min, max] = rule.limits;
      if (!Number.isInteger(n) || n < min || n > max) errors.push(`"${path}" must be a whole number from ${min} to ${max}.`);
      else changes[path] = n;
    } else if (rule.kind === 'mode') {
      if (!MODES.includes(raw)) errors.push(`"${path}" must be one of ${MODES.join(', ')}.`);
      else changes[path] = raw;
    } else if (typeof raw !== 'boolean') {
      errors.push(`"${path}" must be true or false.`);
    } else {
      changes[path] = raw;
    }
  }
  return { ok: errors.length === 0, changes, errors };
};

/** The changes that actually differ from the current settings: [{ field, from, to }]. */
export const diffChanges = (current, changes) =>
  Object.entries(changes)
    .map(([field, to]) => ({ field, from: getPath(current, field), to }))
    .filter((c) => c.from !== c.to);

export const applyChanges = (current, changes) => {
  const next = clone(current);
  for (const [path, value] of Object.entries(changes)) setPath(next, path, value);
  return next;
};

/** What a function really does in a market: manual whenever the admin has stopped it. */
export const effectiveMode = (settings, fn, market) => {
  if (!FUNCTIONS.includes(fn) || !MARKETS.includes(market)) return 'manual';
  if (getPath(settings, `stopped.${fn}`) === true) return 'manual';
  const mode = getPath(settings, `modes.${fn}.${market}`);
  return MODES.includes(mode) ? mode : 'manual';
};

export const windowDaysFor = (settings, market) => getPath(settings, `bookingWindowDays.${market}`) ?? DEFAULT_AGENT_SETTINGS.bookingWindowDays.kerala;

/** A change needs its reason written down (the history shows who, when, from, to and why). */
export const cleanReason = (reason) => String(reason ?? '').trim().slice(0, 300);
export const REASON_MIN = 3;
