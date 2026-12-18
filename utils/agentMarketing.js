// The marketing console's Ads Studio, step 1 "drafts only" (plan 5.2, 5.2.1): marketing writes a brief, the marketing bot drafts ad copy per
// language, marketing reviews. Rules only (no database, no clock); the database side is services/agentMarketing.js.
//
//  • OFF by default: the bot reads briefs only while the setting marketingMode is 'drafts' (409 MARKETING_OFF otherwise).
//  • Approving a draft changes its STATUS only. Nothing goes to Meta in this step: metaAdId stays null.
//  • The daily budget cap is informational (nothing spends). A brief may name an offer only from the admin's approved presets
//    (marketingOfferPresets), never free text (plan 8.1: preset offers only).
//  • Every draft gets a unique ref code BLRCHN_<market>_<lang>_<n> (plan 5.2 guardrail: only the project's own BLRCHN_ campaigns).
import { isObjectId } from './agentHandovers.js';
import { AGENT_LANGUAGES } from './agentModelConfig.js';
import { MARKETS } from './agentSettings.js';
import { isDay } from './istDate.js';
import { MARKETING_MODES, OFFER_MAX, OFFER_MIN, OFFER_PRESETS_MAX, checkMarketingMode, checkOfferPresets } from './agentCallsMarketingConfig.js';

// Who may write (briefs, reviews) and who may only read. Sales roles and everyone else: 403.
export const MARKETING_STAFF_ROLES = ['marketing', 'marketing_admin', 'marketingadmin', 'marketing_manager', 'marketing_executive'];
export const MARKETING_WRITE_ROLES = ['admin', ...MARKETING_STAFF_ROLES];
export const MARKETING_READ_ROLES = [...MARKETING_WRITE_ROLES, 'manager', 'sales_manager', 'regional_manager'];

export { MARKETING_MODES, OFFER_MAX, OFFER_MIN, OFFER_PRESETS_MAX };
export const BRIEF_GOALS = ['leads', 'awareness'];
export const BRIEF_STATUSES = ['new', 'drafting', 'drafted', 'failed', 'closed'];
export const DRAFT_STATUSES = ['pending_review', 'approved', 'rejected', 'changes_requested'];
export const CTAS = ['SEND_WHATSAPP_MESSAGE', 'LEARN_MORE'];
export const BRIEF_TIMELINE_ACTIONS = ['created', 'claimed', 'drafted', 'failed', 'redraft', 'closed'];
export const REF_PREFIX = 'BLRCHN';
export const CURRENCY = 'INR';

export const BUDGET_MAX = 1_000_000;
export const PORTFOLIO_REFS_MAX = 20;
export const PORTFOLIO_REF_MAX = 300;
export const EXTRA_MAX = 1000;
export const HEADLINE_MAX = 40;
export const PRIMARY_MAX = 500;
export const DRAFTS_PER_POST_MAX = 15;
export const CITIES_MAX = 20;
export const CITY_MAX = 60;
export const PINCODES_MAX = 200;
export const AGE_MIN = 18;
export const AGE_MAX = 65;
export const RADIUS_MAX = 80;
export const COMMENT_MIN = 3;
export const COMMENT_MAX = 500;
export const REASON_MIN = 3;
export const REASON_MAX = 300;
export const BOT_BRIEFS_LIMIT = 20;
export const BRIEF_LIMIT_DEFAULT = 50;
export const BRIEF_LIMIT_MAX = 200;

const PINCODE = /^[1-8]\d{5}$/;
const text = (v, max) => String(v ?? '').trim().slice(0, max);
const blank = (v) => v === undefined || v === null || v === '';

export { checkMarketingMode, checkOfferPresets };

/** A rupee amount or a percentage in ad copy (shown to the reviewer; it does not refuse the draft). */
export const mentionsPrice = (...texts) => texts.some((t) => /₹|\brs\.?\s*\d|\binr\b|\d\s*%|%\s*off/i.test(String(t ?? '')));

/**
 * Checks POST /api/agent-marketing/briefs: { ok, value, errors }. `presets` = the admin's approved offers (marketingOfferPresets).
 *   { market, languages, goal, dailyBudgetCap, weddingWindow?: { from, to }, offerText?, portfolioRefs?, extraInstructions? }
 */
export const validateBriefInput = (body = {}, presets = []) => {
  const errors = [];
  const market = String(body.market ?? '').toLowerCase();
  if (!MARKETS.includes(market)) errors.push(`"market" must be one of ${MARKETS.join(', ')}.`);
  const languages = Array.isArray(body.languages) ? body.languages.map((l) => String(l ?? '').toLowerCase()) : null;
  if (!languages || !languages.length || languages.some((l) => !AGENT_LANGUAGES.includes(l)) || new Set(languages).size !== languages.length) {
    errors.push(`"languages" must be a non-empty list of different codes from ${AGENT_LANGUAGES.join(', ')}.`);
  }
  if (!BRIEF_GOALS.includes(body.goal)) errors.push(`"goal" must be one of ${BRIEF_GOALS.join(', ')}.`);
  const cap = typeof body.dailyBudgetCap === 'string' && body.dailyBudgetCap.trim() !== '' ? Number(body.dailyBudgetCap) : body.dailyBudgetCap;
  if (typeof cap !== 'number' || !Number.isFinite(cap) || cap <= 0 || cap > BUDGET_MAX) errors.push(`"dailyBudgetCap" is required: an amount in INR above 0 and at most ${BUDGET_MAX}.`);
  let weddingWindow = null;
  if (!blank(body.weddingWindow)) {
    const w = body.weddingWindow;
    if (typeof w !== 'object' || !isDay(w.from) || !isDay(w.to) || Number.isNaN(new Date(`${w.from}T00:00:00Z`).getTime()) || Number.isNaN(new Date(`${w.to}T00:00:00Z`).getTime())) {
      errors.push('"weddingWindow" must be { from, to } as YYYY-MM-DD, or left out.');
    } else if (w.from > w.to) errors.push('"weddingWindow.from" must be on or before "weddingWindow.to".');
    else weddingWindow = { from: w.from, to: w.to };
  }
  const offerText = text(body.offerText, OFFER_MAX + 1);
  if (offerText && !(presets ?? []).includes(offerText)) errors.push('"offerText" must be one of the approved preset offers (agent settings, marketingOfferPresets), or left out.');
  let portfolioRefs = [];
  if (!blank(body.portfolioRefs)) {
    const refs = Array.isArray(body.portfolioRefs) ? body.portfolioRefs.map((r) => text(r, PORTFOLIO_REF_MAX + 1)) : null;
    if (!refs || refs.length > PORTFOLIO_REFS_MAX || refs.some((r) => !r || r.length > PORTFOLIO_REF_MAX)) errors.push(`"portfolioRefs" must be a list of 0 to ${PORTFOLIO_REFS_MAX} references, each 1 to ${PORTFOLIO_REF_MAX} characters.`);
    else portfolioRefs = [...new Set(refs)];
  }
  const extraInstructions = text(body.extraInstructions, EXTRA_MAX + 1);
  if (extraInstructions.length > EXTRA_MAX) errors.push(`"extraInstructions" may hold at most ${EXTRA_MAX} characters.`);
  if (errors.length) return { ok: false, value: null, errors };
  return { ok: true, errors: [], value: { market, languages, goal: body.goal, dailyBudgetCap: Math.round(cap * 100) / 100, weddingWindow, offerText, portfolioRefs, extraInstructions } };
};

const checkAudience = (raw, where, errors) => {
  if (blank(raw)) return { cities: [], pincodes: [], ageMin: null, ageMax: null, radiusKm: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push(`${where}"audienceSuggestion" must be an object.`);
    return null;
  }
  const cities = blank(raw.cities) ? [] : Array.isArray(raw.cities) ? raw.cities.map((c) => text(c, CITY_MAX + 1)) : null;
  if (!cities || cities.length > CITIES_MAX || cities.some((c) => !c || c.length > CITY_MAX)) errors.push(`${where}"audienceSuggestion.cities" must be 0 to ${CITIES_MAX} names of 1 to ${CITY_MAX} characters.`);
  const pincodes = blank(raw.pincodes) ? [] : Array.isArray(raw.pincodes) ? raw.pincodes.map((p) => text(p, 12)) : null;
  if (!pincodes || pincodes.length > PINCODES_MAX || pincodes.some((p) => !PINCODE.test(p))) errors.push(`${where}"audienceSuggestion.pincodes" must be 0 to ${PINCODES_MAX} pincodes of 6 digits.`);
  const age = (v, name) => {
    if (blank(v)) return null;
    if (!Number.isInteger(v) || v < AGE_MIN || v > AGE_MAX) {
      errors.push(`${where}"audienceSuggestion.${name}" must be a whole number from ${AGE_MIN} to ${AGE_MAX}, or null.`);
      return null;
    }
    return v;
  };
  const ageMin = age(raw.ageMin, 'ageMin');
  const ageMax = age(raw.ageMax, 'ageMax');
  if (ageMin != null && ageMax != null && ageMax < ageMin) errors.push(`${where}"audienceSuggestion.ageMax" must not be below ageMin.`);
  let radiusKm = null;
  if (!blank(raw.radiusKm)) {
    if (typeof raw.radiusKm !== 'number' || !Number.isFinite(raw.radiusKm) || raw.radiusKm < 1 || raw.radiusKm > RADIUS_MAX) errors.push(`${where}"audienceSuggestion.radiusKm" must be from 1 to ${RADIUS_MAX}, or null.`);
    else radiusKm = raw.radiusKm;
  }
  return { cities: [...new Set(cities ?? [])], pincodes: [...new Set(pincodes ?? [])], ageMin, ageMax, radiusKm };
};

/**
 * Checks POST /api/bot/marketing/briefs/:id/drafts against the brief: { ok, value: [draft], errors }. One bad draft refuses all of them;
 * each error names the draft's index.
 */
export const validateDraftsInput = (body = {}, brief) => {
  const errors = [];
  const list = Array.isArray(body?.drafts) ? body.drafts : null;
  if (!list || !list.length || list.length > DRAFTS_PER_POST_MAX) return { ok: false, value: null, errors: [`"drafts" must be a list of 1 to ${DRAFTS_PER_POST_MAX} drafts.`] };
  const value = list.map((d, i) => {
    const where = `drafts[${i}]: `;
    if (!d || typeof d !== 'object') {
      errors.push(`${where}must be an object.`);
      return null;
    }
    const language = String(d.language ?? '').toLowerCase();
    if (!(brief?.languages ?? []).includes(language)) errors.push(`${where}"language" must be one of the brief's languages (${(brief?.languages ?? []).join(', ')}).`);
    const headline = text(d.headline, HEADLINE_MAX + 1);
    if (!headline || headline.length > HEADLINE_MAX) errors.push(`${where}"headline" needs 1 to ${HEADLINE_MAX} characters.`);
    const primaryText = text(d.primaryText, PRIMARY_MAX + 1);
    if (!primaryText || primaryText.length > PRIMARY_MAX) errors.push(`${where}"primaryText" needs 1 to ${PRIMARY_MAX} characters.`);
    if (!CTAS.includes(d.callToAction)) errors.push(`${where}"callToAction" must be one of ${CTAS.join(', ')}.`);
    const audienceSuggestion = checkAudience(d.audienceSuggestion, where, errors);
    return { language, headline, primaryText, callToAction: d.callToAction, audienceSuggestion };
  });
  return errors.length ? { ok: false, value: null, errors } : { ok: true, value, errors: [] };
};

/** The ref code of the n-th draft of a market and language. */
export const refCodeOf = (market, language, n) => `${REF_PREFIX}_${market}_${language}_${n}`;
/** The number at the end of a ref code (0 when it does not parse). */
export const refNumberOf = (refCode) => {
  const m = /_(\d+)$/.exec(String(refCode ?? ''));
  return m ? Number(m[1]) : 0;
};

/** May a brief move from one status to another by this action? */
export const briefMoveAllowed = (action, from, { changesRequested = 0 } = {}) => {
  if (action === 'claim') return from === 'new';
  if (action === 'drafts' || action === 'fail') return from === 'drafting';
  if (action === 'redraft') return from === 'failed' || (from === 'drafted' && changesRequested > 0);
  if (action === 'close') return from !== 'closed';
  return false;
};

export const DECISIONS = { approve: 'approved', reject: 'rejected', 'request-changes': 'changes_requested' };

/** Checks a staff decision on a draft: { ok, value: { status, comment }, errors }. Reject and request-changes need a comment. */
export const validateDecision = (decision, body = {}) => {
  const status = DECISIONS[decision];
  if (!status) return { ok: false, value: null, errors: ['Unknown decision.'] };
  const comment = text(body?.comment, COMMENT_MAX);
  if (decision !== 'approve' && comment.length < COMMENT_MIN) return { ok: false, value: null, errors: ['Write a comment (what is wrong, or what to change).'] };
  return { ok: true, value: { status, comment }, errors: [] };
};

const idOf = (v) => (v == null ? '' : String(v._id ?? v));

export const toBriefView = (row, draftCounts = null) => ({
  id: String(row._id),
  market: row.market,
  languages: [...(row.languages ?? [])],
  goal: row.goal,
  dailyBudgetCap: row.dailyBudgetCap,
  currency: row.currency ?? CURRENCY,
  weddingWindow: row.weddingWindow?.from ? { from: row.weddingWindow.from, to: row.weddingWindow.to } : null,
  offerText: row.offerText ?? '',
  portfolioRefs: [...(row.portfolioRefs ?? [])],
  extraInstructions: row.extraInstructions ?? '',
  status: row.status,
  failureReason: row.failureReason ?? '',
  round: row.round ?? 1,
  reviewNotes: (row.reviewNotes ?? []).map((n) => ({ draftId: idOf(n.draftId), language: n.language ?? '', refCode: n.refCode ?? '', status: n.status ?? '', comment: n.comment ?? '', byName: n.byName ?? '', at: n.at ?? null })),
  draftCounts: draftCounts ?? Object.fromEntries(DRAFT_STATUSES.map((s) => [s, 0])),
  createdBy: { id: row.createdBy?.id ?? '', name: row.createdBy?.name ?? '' },
  claimedAt: row.claimedAt ?? null,
  claimedByName: row.claimedByName ?? '',
  draftedAt: row.draftedAt ?? null,
  closedAt: row.closedAt ?? null,
  closedByName: row.closedByName ?? '',
  timeline: (row.timeline ?? []).map((t) => ({ at: t.at, by: t.by ?? '', action: t.action, note: t.note ?? '' })),
  createdAt: row.createdAt ?? null,
  updatedAt: row.updatedAt ?? null,
});

export const toDraftView = (row) => ({
  id: String(row._id),
  briefId: idOf(row.briefId),
  round: row.round ?? 1,
  market: row.market,
  language: row.language,
  headline: row.headline,
  primaryText: row.primaryText,
  callToAction: row.callToAction,
  audienceSuggestion: {
    cities: [...(row.audienceSuggestion?.cities ?? [])],
    pincodes: [...(row.audienceSuggestion?.pincodes ?? [])],
    ageMin: row.audienceSuggestion?.ageMin ?? null,
    ageMax: row.audienceSuggestion?.ageMax ?? null,
    radiusKm: row.audienceSuggestion?.radiusKm ?? null,
  },
  refCode: row.refCode,
  status: row.status,
  reviewer: row.reviewer?.id ? { id: row.reviewer.id, name: row.reviewer.name ?? '' } : null,
  reviewComment: row.reviewComment ?? '',
  decidedAt: row.decidedAt ?? null,
  metaAdId: null, // nothing goes to Meta in this step
  checks: { mentionsPrice: mentionsPrice(row.headline, row.primaryText) },
  createdBy: { type: row.createdBy?.type ?? 'bot', id: row.createdBy?.id ?? '', name: row.createdBy?.name ?? '' },
  createdAt: row.createdAt ?? null,
  updatedAt: row.updatedAt ?? null,
});

/** The query of GET /api/agent-marketing/briefs (bad values ignored). */
export const parseBriefQuery = (q = {}) => {
  const market = MARKETS.includes(q.market) ? { market: q.market } : {};
  const filter = { ...market };
  if (BRIEF_STATUSES.includes(q.status)) filter.status = q.status;
  const before = q.before ? new Date(q.before) : null;
  if (before && !Number.isNaN(before.getTime())) filter.createdAt = { $lt: before };
  const n = Math.floor(Number(q.limit));
  const limit = Number.isFinite(n) && n >= 1 ? Math.min(n, BRIEF_LIMIT_MAX) : BRIEF_LIMIT_DEFAULT;
  return { filter, market, limit };
};

export const cleanReason = (v) => text(v, REASON_MAX);
export { isObjectId };
