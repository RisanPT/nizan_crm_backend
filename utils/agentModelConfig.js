// Phase B: the per-market settings the agent service reads (its model and effort, the languages it may use) and the two switches that
// keep the new behaviour off until an admin turns it on (quotes, recording messages really sent). Rules only, no imports: the settings
// shape and the admin-only, reason-required save are utils/agentSettings.js and services/agentSettings.js.

/** The languages the agent may be allowed to use, per market. kn, hi and te need a native speaker's review first (plan step 8). */
export const AGENT_LANGUAGES = ['en', 'ml', 'ta', 'kn', 'hi', 'te'];
export const LANGUAGES_NEEDING_REVIEW = ['kn', 'hi', 'te'];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const MODEL_PATTERN = /^claude-[a-z0-9-]+$/;
export const MODEL_MAX = 64;
export const QUOTE_PACKAGES_MAX = 20;

const blank = (v) => v === null || v === undefined || v === '';

/** A model id, or null for "the service's default". Returns { ok, value }. */
export const checkModel = (raw) => {
  if (blank(raw)) return { ok: true, value: null };
  const v = typeof raw === 'string' ? raw.trim() : '';
  return v && v.length <= MODEL_MAX && MODEL_PATTERN.test(v) ? { ok: true, value: v } : { ok: false, value: null };
};

/** An effort level, or null for "the service's default". */
export const checkEffort = (raw) => {
  if (blank(raw)) return { ok: true, value: null };
  return EFFORTS.includes(raw) ? { ok: true, value: raw } : { ok: false, value: null };
};

/** null (the service's default) or a NON-EMPTY list of known language codes without repeats. An empty list is refused (it would mean "no language"). */
export const checkLanguages = (raw) => {
  if (raw === null) return { ok: true, value: null };
  if (!Array.isArray(raw) || !raw.length || raw.some((x) => !AGENT_LANGUAGES.includes(x)) || new Set(raw).size !== raw.length) return { ok: false, value: null };
  return { ok: true, value: [...raw] };
};

/** The packages the AI may quote: 0 to QUOTE_PACKAGES_MAX different ids. Empty = the AI quotes no package. */
export const checkPackageIds = (raw) => {
  const ids = Array.isArray(raw) ? raw.map((x) => String(x ?? '').trim()) : null;
  if (!ids || ids.length > QUOTE_PACKAGES_MAX || ids.some((x) => !/^[0-9a-f]{24}$/i.test(x)) || new Set(ids).size !== ids.length) return { ok: false, value: null };
  return { ok: true, value: ids };
};
