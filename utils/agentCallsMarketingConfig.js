// The settings of the calling agent and the marketing console (calls and marketing step). Rules only, NO imports (utils/agentSettings.js
// imports this file, as it does utils/agentModelConfig.js). Everything starts OFF: calls switched off in every market, marketing mode 'off',
// no approved offer.

export const DEFAULT_CALLING_HOURS = { start: '09:00', end: '21:00' }; // Indian time
export const MAX_CALL_ATTEMPTS_DEFAULT = 3;
export const MAX_CALL_ATTEMPTS_LIMITS = [1, 6];
export const MARKETING_MODES = ['off', 'drafts'];
export const OFFER_PRESETS_MAX = 20;
export const OFFER_MIN = 3;
export const OFFER_MAX = 200;

/** 'HH:MM', 24 hours. */
export const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const checkHhmm = (raw) => (typeof raw === 'string' && HHMM.test(raw.trim()) ? { ok: true, value: raw.trim() } : { ok: false, value: null });

/** The marketing mode: 'off' (the bot reads no brief) or 'drafts' (the bot drafts ads for review; nothing goes to Meta). */
export const checkMarketingMode = (raw) => (MARKETING_MODES.includes(raw) ? { ok: true, value: raw } : { ok: false, value: null });

/** The approved offer texts a brief may name: 0 to 20 different texts, each 3 to 200 characters (trimmed). */
export const checkOfferPresets = (raw) => {
  if (!Array.isArray(raw)) return { ok: false, value: null };
  const list = raw.map((x) => (typeof x === 'string' ? x.trim() : null));
  if (list.length > OFFER_PRESETS_MAX || list.some((x) => x == null || x.length < OFFER_MIN || x.length > OFFER_MAX) || new Set(list).size !== list.length) return { ok: false, value: null };
  return { ok: true, value: list };
};

/** After a patch, each market's calling hours must start before they end. Returns [error text] (empty = fine). */
export const callingHoursProblems = (settings, markets) =>
  markets.flatMap((m) => {
    const h = settings?.callingHours?.[m];
    return h && HHMM.test(String(h.start)) && HHMM.test(String(h.end)) && h.start < h.end ? [] : [`"callingHours.${m}" must start before it ends (HH:MM, 24 h).`];
  });
