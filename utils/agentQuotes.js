// Phase B, plan step 5: the bot's quotes. Rules only (no database, no clock: `today` and `now` are passed in); the database side is
// services/agentQuotes.js. Everything is OFF until an admin switches quotesEnabled on for a market (utils/agentModelConfig.js).
//
// The rules (plan 4.9, 8.2, 9):
//  • The price is ONLY what the CRM holds for the package at the venue: the package's district price for the venue pincode's district, else
//    its region price. The package's base price is never used here (it is the Kerala "Home" price; using it for any other place would be
//    an invented price). No CRM price -> no quote, a `no_price` handover to sales.
//  • The booking window (per market setting): a NEW quote for a date inside the window is not issued; it opens a `short_notice` handover.
//    A quote issued while the date was at or beyond the window stays bookable until it expires (the grandfather rule, utils/bookingWindow.js).
//  • A venue outside the served areas, a custom package, or a package the admin has not listed for the AI: no quote, a handover.
//  • A quote is valid for the quote validity days (setting, default 3) and holds NO date. Expiry is computed on read; nothing is scheduled.
import { MARKETS } from './agentSettings.js';
import { daysBetween } from './bookingWindow.js';
import { isObjectId } from './agentHandovers.js';

export const QUOTE_STATUSES = ['draft', 'sent', 'expired', 'superseded', 'accepted'];
/** The statuses whose quote is still alive until its validUntil passes. */
export const LIVE_STATUSES = ['draft', 'sent'];
export const NO_QUOTE_REASONS = ['outside_area', 'custom_package', 'short_notice', 'no_price'];
// The handover each refusal opens (utils/botRouter.js HANDOVER_REASONS).
export const HANDOVER_OF = { outside_area: 'outside_area', custom_package: 'other', short_notice: 'short_notice', no_price: 'no_price' };
export const CURRENCY = 'INR';
export const DAY_MS = 86_400_000;
export const QUOTE_LIMIT_DEFAULT = 50;
export const QUOTE_LIMIT_MAX = 200;

const PINCODE = /^[1-8]\d{5}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const text = (v, max) => String(v ?? '').trim().slice(0, max);

/**
 * Checks POST /api/bot/quotes: { ok, value, errors }.
 *   { leadId, packageId | packageName, eventDate: 'YYYY-MM-DD', venue: { pincode, city? }, market?, customPackage?, note? }
 */
export const validateQuoteInput = (body = {}) => {
  const errors = [];
  if (!isObjectId(body.leadId)) errors.push('"leadId" is required and must be a valid id.');
  const packageId = body.packageId == null || body.packageId === '' ? '' : String(body.packageId);
  const packageName = text(body.packageName, 120);
  if (packageId && !isObjectId(packageId)) errors.push('"packageId" must be a valid id.');
  if (!packageId && !packageName) errors.push('Give "packageId" or "packageName".');
  const eventDate = String(body.eventDate ?? '');
  if (!DAY.test(eventDate) || daysBetween(eventDate, eventDate) !== 0) errors.push('"eventDate" must be a real date as YYYY-MM-DD.');
  const venue = body.venue && typeof body.venue === 'object' ? body.venue : {};
  const pincode = text(venue.pincode, 12);
  if (!PINCODE.test(pincode)) errors.push('"venue.pincode" is required: 6 digits, starting 1-8.');
  const market = body.market == null || body.market === '' ? '' : String(body.market).toLowerCase();
  if (market && !MARKETS.includes(market)) errors.push(`"market" must be one of ${MARKETS.join(', ')}.`);
  if (body.customPackage != null && typeof body.customPackage !== 'boolean') errors.push('"customPackage" must be true or false.');
  if (errors.length) return { ok: false, value: null, errors };
  return {
    ok: true,
    errors: [],
    value: { leadId: String(body.leadId), packageId, packageName, eventDate, venue: { pincode, city: text(venue.city, 120) }, market, customPackage: body.customPackage === true, note: text(body.note, 300) },
  };
};

/**
 * Why the bot may not make a quote now, or null. Order: stopped (423), quotes switched off for the market (409), manual mode (409), a person
 * has taken the lead over (409). `mode` is the market's effective sales mode.
 */
export const quoteRefusal = ({ settings, market, mode, handoverStatus }) => {
  if (settings?.stopped?.sales === true) return { status: 423, code: 'AGENT_STOPPED', message: 'The sales agent is stopped by an administrator. No quote was made.' };
  if (!market || settings?.quotesEnabled?.[market] !== true) return { status: 409, code: 'QUOTES_DISABLED', message: `Quotes are switched off${market ? ` for ${market}` : ''} (quotesEnabled). No quote was made.` };
  if (mode === 'manual') return { status: 409, code: 'AGENT_MODE_MANUAL', message: 'The agent is in manual mode for this market: it makes no quotes.' };
  if (handoverStatus === 'assigned') return { status: 409, code: 'BOT_PAUSED', message: 'A person has taken over this lead: the bot is paused and makes no quotes.' };
  return null;
};

/**
 * The CRM's price of a package at a place: the district price, else the region price. NEVER the base price. A missing, non-numeric or
 * zero price counts as no price. Returns { ok: true, amount, source: 'district'|'region' } or { ok: false }.
 */
export const priceFor = (pkg, { districtId = null, regionId = null } = {}) => {
  const good = (row) => row && Number.isFinite(Number(row.price)) && Number(row.price) > 0;
  if (districtId) {
    const d = (pkg?.districtPrices ?? []).find((x) => String(x.district?._id ?? x.district) === String(districtId));
    if (good(d)) return { ok: true, amount: Number(d.price), source: 'district' };
  }
  if (regionId) {
    const r = (pkg?.regionPrices ?? []).find((x) => String(x.region?._id ?? x.region) === String(regionId));
    if (good(r)) return { ok: true, amount: Number(r.price), source: 'region' };
  }
  return { ok: false };
};

/**
 * Issue a quote, or which handover instead. The first rule that fires wins:
 *   outside_area (no served area for the pincode) -> custom_package (asked for one, or a package the admin has not listed for the AI)
 *   -> short_notice (a NEW quote for a date inside the window) -> no_price (the CRM holds no price for it here).
 * Returns { issue: true, daysAhead } or { issue: false, reason, handoverReason, daysAhead }.
 */
export const quoteDecision = ({ today, eventDate, windowDays, area, customPackage = false, packageAllowed, price }) => {
  const daysAhead = daysBetween(today, eventDate);
  const no = (reason) => ({ issue: false, reason, handoverReason: HANDOVER_OF[reason], daysAhead });
  if (!area) return no('outside_area');
  if (customPackage || !packageAllowed) return no('custom_package');
  if (daysAhead == null || daysAhead < windowDays) return no('short_notice');
  if (!price?.ok) return no('no_price');
  return { issue: true, daysAhead };
};

/** The handover note for a quote the bot did not make. Only known facts: never a price. */
export const noQuoteSummary = ({ reason, packageName, eventDate, daysAhead, windowDays, market, pincode, city, district }) => {
  const parts = [`The customer asked for a quote${packageName ? ` for ${text(packageName, 80)}` : ''}.`];
  parts.push(`Date ${eventDate}${daysAhead != null && daysAhead >= 0 ? ` (${daysAhead} days away${windowDays ? `, window ${windowDays}` : ''})` : ''}.`);
  parts.push(`Market ${market || 'not known'}; venue pincode ${pincode}${city ? `, city "${text(city, 60)}"` : ''}${district ? `, district ${text(district, 60)}` : ''}.`);
  switch (reason) {
    case 'outside_area': parts.push('The venue is outside the served areas: custom package, price set by sales after consulting management. No quote was made.'); break;
    case 'custom_package': parts.push('A custom package, or one the AI is not allowed to quote: sales prepares the quote. No quote was made.'); break;
    case 'short_notice': parts.push('The date is inside the booking window: a new quote is made by sales, not the AI. No quote was made.'); break;
    case 'no_price': parts.push('The CRM holds no price for this package at this venue, so the AI made no quote: sales quotes it.'); break;
    default: break;
  }
  return parts.join(' ').slice(0, 1000);
};

export const validUntilOf = (createdAt, validityDays) => new Date(new Date(createdAt).getTime() + validityDays * DAY_MS);

/** The status a reader sees: a live quote past its validUntil is expired (computed on read, never by a scheduler). */
export const effectiveStatus = (q, now = new Date()) =>
  LIVE_STATUSES.includes(q.status) && q.validUntil && new Date(q.validUntil).getTime() < now.getTime() ? 'expired' : q.status;

/** The Mongo condition for an effective status (so the list filter and counts agree with effectiveStatus). */
export const statusCondition = (status, now = new Date()) => {
  if (status === 'expired') return { $or: [{ status: 'expired' }, { status: { $in: LIVE_STATUSES }, validUntil: { $lt: now } }] };
  if (LIVE_STATUSES.includes(status)) return { status, validUntil: { $gte: now } };
  if (QUOTE_STATUSES.includes(status)) return { status };
  return {};
};

/** The query string of GET /api/agent-quotes as a Mongo filter and a limit; a bad value is ignored (as for the handovers). */
export const parseQuoteQuery = (q = {}, now = new Date()) => {
  const parts = [];
  if (QUOTE_STATUSES.includes(q.status)) parts.push(statusCondition(q.status, now));
  if (MARKETS.includes(q.market)) parts.push({ market: q.market });
  if (isObjectId(q.leadId)) parts.push({ leadId: String(q.leadId) });
  const before = q.before ? new Date(q.before) : null;
  if (before && !Number.isNaN(before.getTime())) parts.push({ createdAt: { $lt: before } });
  const n = Math.floor(Number(q.limit));
  const limit = Number.isFinite(n) && n >= 1 ? Math.min(n, QUOTE_LIMIT_MAX) : QUOTE_LIMIT_DEFAULT;
  const market = MARKETS.includes(q.market) ? { market: q.market } : {};
  return { filter: parts.length ? { $and: parts } : {}, market, limit };
};

const iso = (d) => (d ? new Date(d).toISOString() : null);

/** The shape the bot and the console read. `lead` is the populated lead or null. */
export const toQuoteView = (q, now = new Date()) => {
  const l = q.leadId && typeof q.leadId === 'object' && q.leadId.name !== undefined ? q.leadId : null;
  const leadId = l ? l._id : q.leadId;
  const status = effectiveStatus(q, now);
  return {
    id: String(q._id),
    leadId: leadId ? String(leadId) : null,
    lead: l ? { id: String(l._id), name: l.name ?? '', status: l.status ?? '' } : null,
    market: q.market,
    packageId: q.packageId ? String(q.packageId) : null,
    packageName: q.packageName ?? '',
    eventDate: q.eventDate,
    venue: {
      city: q.venue?.city ?? '',
      pincode: q.venue?.pincode ?? '',
      district: q.venue?.district ?? '',
      region: q.venue?.region ?? '',
      zone: q.venue?.zone ?? '',
    },
    priceSource: q.priceSource ?? '',
    lineItems: (q.lineItems ?? []).map((i) => ({ kind: i.kind, label: i.label, amount: i.amount })),
    total: q.total,
    advance: q.advance,
    currency: q.currency ?? CURRENCY,
    status,
    storedStatus: q.status,
    validUntil: iso(q.validUntil),
    validityDays: q.validityDays ?? null,
    windowAtQuote: q.windowAtQuote ?? null,
    windowDays: q.windowDays ?? null,
    // Bookable on this quote: still alive, and made while the date was at or beyond the window (the grandfather rule).
    bookable: LIVE_STATUSES.includes(status) && q.windowAtQuote != null && q.windowDays != null && q.windowAtQuote >= q.windowDays,
    // What POST /api/bot/route takes as existingQuote for this quote.
    routeQuote: { issuedAt: iso(q.createdAt), forDate: q.eventDate },
    createdBy: { type: q.createdBy?.type ?? '', id: q.createdBy?.id ?? '', name: q.createdBy?.name ?? '' },
    note: q.note ?? '',
    createdAt: q.createdAt,
    updatedAt: q.updatedAt,
    expiredAt: q.expiredAt ?? null,
    expiredByName: q.expiredByName ?? '',
    expireReason: q.expireReason ?? '',
    supersededAt: q.supersededAt ?? null,
    supersededBy: q.supersededBy ? String(q.supersededBy) : null,
  };
};
