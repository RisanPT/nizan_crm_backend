// Settings of the AI sales and marketing agents: the booking window, quote validity, the payment lock, follow-up limits, and the mode
// (manual, hybrid, automatic) of marketing and of sales in each market, with the admin stop. The rules are here; the database side is
// services/agentSettings.js. Everything starts on the safe side: manual mode, nothing stopped.
import { checkEffort, checkLanguages, checkModel, checkPackageIds } from './agentModelConfig.js';
import { DEFAULT_CALLING_HOURS, MAX_CALL_ATTEMPTS_DEFAULT, MAX_CALL_ATTEMPTS_LIMITS, checkHhmm, checkMarketingMode, checkOfferPresets } from './agentCallsMarketingConfig.js';

export const MARKETS = ['kerala', 'bangalore', 'chennai'];
export const FUNCTIONS = ['marketing', 'sales'];
export const MODES = ['manual', 'hybrid', 'automatic'];
// Option B: the sales mode of a lead that has NO market yet (agentMarket ''). Only manual (the default) or hybrid: never automatic, so the
// agent can never send to such a lead by itself. `market=unknown` is how the bot asks GET /api/bot/agent-config for these leads.
export const MARKETLESS_MODES = ['manual', 'hybrid'];
export const UNKNOWN_MARKET = 'unknown';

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
  // Minutes an open payment_conflict alert waits for the person in charge before it goes to the backup. null = not set (no default decided).
  paymentAlertEscalationMinutes: null,
  // Who holds each duty: lists of staff user ids (a duty is an assignment, not a login role). Until set, the admin handles payment alerts.
  alertDuties: { payment_alert_owner: [], payment_alert_backup: [], refund_approver: [] },
  // When true, marking a lead Lost needs a reason code (the Flutter CRM sends one only after it is updated: keep false until then).
  requireNotBookedReason: false,
  // Phase B (utils/agentModelConfig.js), per market. null = the agent service's own default. The two switches start OFF.
  model: perMarket(null),
  effort: perMarket(null),
  enabledLanguages: perMarket(null),
  quotesEnabled: perMarket(false),
  sendEnabled: perMarket(false),
  // The CRM packages the AI may quote (ids). Empty = none: the AI quotes nothing until an admin lists the current packages.
  quotePackageIds: [],
  // Option B: a lead without a market. 'manual' = staff reply by hand (today's behaviour); 'hybrid' = the AI may DRAFT (the city question),
  // staff approve. Quotes and sent messages stay refused for such a lead whatever this says (no market = no price, no send).
  marketlessLeadMode: 'manual',
  // Calls and marketing (utils/agentCallsMarketingConfig.js). OFF: no outbound call in any market, marketing mode off, no approved offer.
  callsEnabled: perMarket(false),
  callingHours: Object.fromEntries(MARKETS.map((m) => [m, { ...DEFAULT_CALLING_HOURS }])),
  maxCallAttempts: perMarket(MAX_CALL_ATTEMPTS_DEFAULT),
  marketingMode: 'off',
  marketingOfferPresets: [],
  // Voice-notes step (utils/agentVoiceNotes.js): may the agent service transcribe a customer's WhatsApp voice note in this market? OFF.
  // The service's own VOICE_NOTES_ENABLED and a transcriber are needed too. Off = the voice note is stored as "not transcribed".
  voiceNotesEnabled: perMarket(false),
};

export const DUTY_KEYS = ['payment_alert_owner', 'payment_alert_backup', 'refund_approver'];
export const DUTY_MAX_PEOPLE = 5;
export const ESCALATION_LIMITS = [2, 240];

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
  if (path === 'requireNotBookedReason') return { kind: 'bool' };
  if (path === 'paymentAlertEscalationMinutes') return { kind: 'nullint', limits: ESCALATION_LIMITS };
  if (a === 'alertDuties' && DUTY_KEYS.includes(b) && !c) return { kind: 'userlist' };
  if (['quotesEnabled', 'sendEnabled'].includes(a) && MARKETS.includes(b) && !c) return { kind: 'bool' };
  if (a === 'model' && MARKETS.includes(b) && !c) return { kind: 'check', check: checkModel, says: 'a model id such as claude-sonnet-5-5 (lower case, ^claude-[a-z0-9-]+$), or null for the service default' };
  if (a === 'effort' && MARKETS.includes(b) && !c) return { kind: 'check', check: checkEffort, says: 'one of low, medium, high, xhigh, max, or null for the service default' };
  if (a === 'enabledLanguages' && MARKETS.includes(b) && !c) return { kind: 'check', check: checkLanguages, says: 'null (the service default) or a non-empty list of different codes from en, ml, ta, kn, hi, te' };
  if (path === 'quotePackageIds') return { kind: 'check', check: checkPackageIds, says: 'a list of 0 to 20 different package ids' };
  if (path === 'marketlessLeadMode') return { kind: 'marketless' };
  if (a === 'callsEnabled' && MARKETS.includes(b) && !c) return { kind: 'bool' };
  if (a === 'voiceNotesEnabled' && MARKETS.includes(b) && !c) return { kind: 'bool' };
  if (a === 'callingHours' && MARKETS.includes(b) && ['start', 'end'].includes(c)) return { kind: 'check', check: checkHhmm, says: 'a time as HH:MM (24 hours, Indian time)' };
  if (a === 'maxCallAttempts' && MARKETS.includes(b) && !c) return { kind: 'int', limits: MAX_CALL_ATTEMPTS_LIMITS };
  if (path === 'marketingMode') return { kind: 'check', check: checkMarketingMode, says: 'off or drafts' };
  if (path === 'marketingOfferPresets') return { kind: 'check', check: checkOfferPresets, says: 'a list of 0 to 20 different offer texts, each 3 to 200 characters' };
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
    } else if (rule.kind === 'nullint') {
      const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
      const [min, max] = rule.limits;
      if (raw === null || raw === '') changes[path] = null;
      else if (!Number.isInteger(n) || n < min || n > max) errors.push(`"${path}" must be a whole number from ${min} to ${max}, or null to clear it.`);
      else changes[path] = n;
    } else if (rule.kind === 'userlist') {
      const ids = Array.isArray(raw) ? raw.map((x) => String(x ?? '').trim()) : null;
      if (!ids || ids.length > DUTY_MAX_PEOPLE || ids.some((x) => !/^[0-9a-f]{24}$/i.test(x)) || new Set(ids).size !== ids.length) {
        errors.push(`"${path}" must be a list of 0 to ${DUTY_MAX_PEOPLE} different staff user ids.`);
      } else changes[path] = ids;
    } else if (rule.kind === 'check') {
      const r = rule.check(raw);
      if (!r.ok) errors.push(`"${path}" must be ${rule.says}.`);
      else changes[path] = r.value;
    } else if (rule.kind === 'marketless') {
      if (!MARKETLESS_MODES.includes(raw)) errors.push(`"${path}" must be one of ${MARKETLESS_MODES.join(', ')} (a lead without a market is never automatic).`);
      else changes[path] = raw;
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

const sameValue = (a, b) => (Array.isArray(a) || Array.isArray(b) ? JSON.stringify([...(a ?? [])].map(String).sort()) === JSON.stringify([...(b ?? [])].map(String).sort()) : a === b);

/** The changes that actually differ from the current settings: [{ field, from, to }]. */
export const diffChanges = (current, changes) =>
  Object.entries(changes)
    .map(([field, to]) => ({ field, from: getPath(current, field), to }))
    .filter((c) => !sameValue(c.from, c.to));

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

/**
 * Option B: the sales mode for ONE lead, by the lead's market. With a market: that market's mode (effectiveMode, unchanged). Without one
 * ('' / null): marketlessLeadMode — 'hybrid' only when set to exactly that, else manual (so a bad stored value is manual, never automatic) —
 * and manual whenever the admin has stopped sales.
 */
export const leadSalesMode = (settings, market) => {
  if (market) return effectiveMode(settings, 'sales', market);
  if (getPath(settings, 'stopped.sales') === true) return 'manual';
  return getPath(settings, 'marketlessLeadMode') === 'hybrid' ? 'hybrid' : 'manual';
};

export const windowDaysFor = (settings, market) => getPath(settings, `bookingWindowDays.${market}`) ?? DEFAULT_AGENT_SETTINGS.bookingWindowDays.kerala;

/** A change needs its reason written down (the history shows who, when, from, to and why). */
export const cleanReason = (reason) => String(reason ?? '').trim().slice(0, 300);
export const REASON_MIN = 3;

/**
 * Can the payment tests (step 6) start? Only when the escalation minutes are set and each duty has at least one person.
 * Returns { ready, missing: [keys not set] }. The admin handles payment alerts meanwhile.
 */
export const paymentReadiness = (settings) => {
  const missing = [];
  const mins = settings?.paymentAlertEscalationMinutes;
  if (!Number.isInteger(mins)) missing.push('paymentAlertEscalationMinutes');
  for (const d of DUTY_KEYS) if (!(settings?.alertDuties?.[d] ?? []).length) missing.push(`alertDuties.${d}`);
  return { ready: missing.length === 0, missing };
};
