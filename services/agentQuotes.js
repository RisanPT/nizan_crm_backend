// Phase B, plan step 5: the bot's quotes — the database side (rules: utils/agentQuotes.js).
//  • createBotQuote: refused unless quotesEnabled is on for the market (and not stopped, manual or paused); looks up the served area, the
//    CRM's own pincode -> district -> region and the package's CRM price there; issues a draft quote, or opens a handover instead
//    (outside_area, custom package, short_notice, no_price). A new quote supersedes the lead's live ones. It never books or holds a date.
//  • getQuote / listQuotes: expiry is computed on read. expireQuote: staff end a live quote early (one conditional update).
//  • listQuotablePackages: the CRM packages with whether the admin has listed them for the AI (for the settings screen).
// Nothing here sends anything to a customer.
import mongoose from 'mongoose';
import AgentHandover from '../models/AgentHandover.js';
import AgentQuote from '../models/AgentQuote.js';
import District from '../models/District.js';
import Lead from '../models/Lead.js';
import ServicePackage from '../models/Package.js';
import Pincode from '../models/Pincode.js';
import Region from '../models/Region.js';
import { effectiveMode, windowDaysFor } from '../utils/agentSettings.js';
import { daysBetween } from '../utils/bookingWindow.js';
import { todayIst } from '../utils/istDate.js';
import {
  CURRENCY,
  LIVE_STATUSES,
  QUOTE_STATUSES,
  noQuoteSummary,
  parseQuoteQuery,
  priceFor,
  quoteDecision,
  quoteRefusal,
  statusCondition,
  toQuoteView,
  validUntilOf,
  validateQuoteInput,
} from '../utils/agentQuotes.js';
import { loadAgentSettings } from './agentSettings.js';
import { findServiceArea } from './serviceAreas.js';
import { createHandover } from './agentHandovers.js';

const notFound = { ok: false, status: 404, errors: ['Quote not found.'] };
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The package asked for: by id, or by its exact name (any case). Two packages with the same name: refused (never a guess). */
const findPackage = async ({ packageId, packageName }) => {
  if (packageId) {
    const p = await ServicePackage.findById(packageId).select('name advanceAmount districtPrices regionPrices').lean();
    return p ? { ok: true, pkg: p } : { ok: false, status: 404, errors: ['Package not found.'] };
  }
  const rows = await ServicePackage.find({ name: new RegExp(`^${escapeRegex(packageName)}$`, 'i') }).select('name advanceAmount districtPrices regionPrices').lean();
  if (!rows.length) return { ok: false, status: 404, errors: ['Package not found.'] };
  if (rows.length > 1) return { ok: false, status: 400, errors: ['More than one package has that name: give "packageId".'] };
  return { ok: true, pkg: rows[0] };
};

/** The CRM's own place for a pincode we serve and price (models/Pincode.js): { districtId, district, regionId, region } or null. */
const crmPlaceOf = async (pincode) => {
  const pin = await Pincode.findOne({ code: pincode, status: { $ne: 'inactive' } }).select('district').lean();
  if (!pin?.district) return null;
  const district = await District.findOne({ _id: pin.district, status: { $ne: 'inactive' } }).select('name region').lean();
  if (!district) return null;
  const region = district.region ? await Region.findById(district.region).select('name').lean() : null;
  return { districtId: district._id, district: district.name ?? '', regionId: region?._id ?? null, region: region?.name ?? '' };
};

/**
 * body: POST /api/bot/quotes. client: the bot client. Returns
 *   { ok: true, issued: true, quote, superseded: [ids] }
 *   { ok: true, issued: false, reason, handover: { id, reason, created }, quote: null }
 *   { ok: false, status, code?, errors, refused? }
 */
export const createBotQuote = async (body, client, { today = todayIst(), now = new Date() } = {}) => {
  const check = validateQuoteInput(body);
  if (!check.ok) return { ok: false, status: 400, errors: check.errors };
  const input = check.value;

  const lead = await Lead.findById(input.leadId);
  if (!lead) return { ok: false, status: 404, errors: ['Lead not found.'] };
  const found = await findPackage(input);
  if (!found.ok) return found;
  const pkg = found.pkg;

  const daysAhead = daysBetween(today, input.eventDate);
  if (daysAhead < 0) return { ok: false, status: 400, code: 'PAST_DATE', errors: ['"eventDate" is in the past.'] };

  // The market: the served area of the pincode wins (as in the router), then what the bot says, then the lead's own.
  const area = await findServiceArea(input.venue.pincode);
  const market = area?.market || input.market || lead.agentMarket || '';
  if (!market) return { ok: false, status: 400, errors: ['The market is not known: give "market" (the venue pincode is not in a served area and the lead has no market).'] };

  const { settings } = await loadAgentSettings();
  const assigned = await AgentHandover.findOne({ leadId: lead._id, open: true, status: 'assigned' }).select('status').lean();
  const refusal = quoteRefusal({ settings, market, mode: effectiveMode(settings, 'sales', market), handoverStatus: assigned?.status ?? null });
  if (refusal) return { ok: false, status: refusal.status, code: refusal.code, errors: [refusal.message], refused: true, market };

  const windowDays = windowDaysFor(settings, market);
  const place = area ? await crmPlaceOf(input.venue.pincode) : null;
  const price = place ? priceFor(pkg, place) : { ok: false };
  const packageAllowed = (settings.quotePackageIds ?? []).map(String).includes(String(pkg._id));
  const decision = quoteDecision({ today, eventDate: input.eventDate, windowDays, area, customPackage: input.customPackage, packageAllowed, price });
  const by = `AI agent (${client.name})`;

  if (!decision.issue) {
    const made = await createHandover({
      lead,
      reason: decision.handoverReason,
      summary: noQuoteSummary({
        reason: decision.reason,
        packageName: pkg.name,
        eventDate: input.eventDate,
        daysAhead,
        windowDays,
        market,
        pincode: input.venue.pincode,
        city: input.venue.city,
        district: place?.district,
      }),
      market,
      by,
      today,
    });
    if (!made.ok) return made;
    return { ok: true, issued: false, reason: decision.reason, handover: { id: made.handover.id, reason: made.handover.reason, created: made.created }, quote: null, market };
  }

  const validityDays = settings.quoteValidityDays ?? 3;
  const advance = Number(pkg.advanceAmount);
  const row = await AgentQuote.create({
    leadId: lead._id,
    market,
    packageId: pkg._id,
    packageName: pkg.name ?? '',
    eventDate: input.eventDate,
    venue: { city: input.venue.city, pincode: input.venue.pincode, ...place, zone: price.source === 'district' ? place.district : place.region },
    priceSource: price.source,
    lineItems: [{ kind: 'package', label: pkg.name ?? '', amount: price.amount }],
    total: price.amount,
    advance: Number.isFinite(advance) && advance >= 0 ? advance : 0, // the package's own advance amount in the CRM
    currency: CURRENCY,
    status: 'draft',
    validityDays,
    validUntil: validUntilOf(now, validityDays),
    windowAtQuote: daysAhead,
    windowDays,
    note: input.note,
    createdBy: { type: 'bot', id: String(client._id ?? ''), name: client.name ?? '' },
    createdAt: now, // so validUntil is exactly createdAt + the validity days
  });
  // A new quote replaces the lead's live ones (they stay in the history as superseded).
  const older = await AgentQuote.find({ leadId: lead._id, _id: { $ne: row._id }, status: { $in: LIVE_STATUSES }, validUntil: { $gte: now } }).select('_id').lean();
  if (older.length) {
    await AgentQuote.updateMany({ _id: { $in: older.map((q) => q._id) }, status: { $in: LIVE_STATUSES } }, { $set: { status: 'superseded', supersededAt: now, supersededBy: row._id } });
  }
  return { ok: true, issued: true, quote: toQuoteView(row.toObject(), now), superseded: older.map((q) => String(q._id)), market };
};

export const getQuote = async (id, now = new Date()) => {
  if (!mongoose.isValidObjectId(id)) return notFound;
  const row = await AgentQuote.findById(id).populate('leadId', 'name status').lean();
  return row ? { ok: true, quote: toQuoteView(row, now) } : notFound;
};

/** query: { status, market, leadId, limit, before }. Newest first; counts by effective status (for the market filter only). */
export const listQuotes = async (query = {}, now = new Date()) => {
  const { filter, market, limit } = parseQuoteQuery(query, now);
  const [rows, ...counts] = await Promise.all([
    AgentQuote.find(filter).populate('leadId', 'name status').sort({ createdAt: -1 }).limit(limit).lean(),
    ...QUOTE_STATUSES.map((s) => AgentQuote.countDocuments({ ...market, ...statusCondition(s, now) })),
  ]);
  return { items: rows.map((r) => toQuoteView(r, now)), counts: Object.fromEntries(QUOTE_STATUSES.map((s, i) => [s, counts[i]])) };
};

/** Staff end a live quote early: { reason? }. A quote that already expired, or is superseded or accepted: 409. */
export const expireQuote = async (id, user, reason, now = new Date()) => {
  if (!mongoose.isValidObjectId(id)) return notFound;
  const why = String(reason ?? '').trim().slice(0, 300);
  const row = await AgentQuote.findOneAndUpdate(
    { _id: id, status: { $in: LIVE_STATUSES }, validUntil: { $gte: now } },
    { $set: { status: 'expired', expiredAt: now, expiredBy: user?._id ?? null, expiredByName: user?.name ?? '', expireReason: why } },
    { new: true },
  )
    .populate('leadId', 'name status')
    .lean();
  if (row) return { ok: true, quote: toQuoteView(row, now) };
  const existing = await AgentQuote.findById(id).lean();
  if (!existing) return notFound;
  return { ok: false, status: 409, errors: [`This quote is already ${toQuoteView(existing, now).status}.`] };
};

/** The CRM packages for the "packages the AI may quote" picker: name, advance, how many place prices it holds, and whether it is listed. */
export const listQuotablePackages = async () => {
  const [{ settings }, rows] = await Promise.all([
    loadAgentSettings(),
    ServicePackage.find({}).select('name advanceAmount districtPrices regionPrices sortOrder createdAt').lean(),
  ]);
  const allowed = new Set((settings.quotePackageIds ?? []).map(String));
  rows.sort((a, b) => (a.sortOrder ?? Infinity) - (b.sortOrder ?? Infinity) || new Date(a.createdAt) - new Date(b.createdAt));
  return {
    items: rows.map((p) => ({
      id: String(p._id),
      name: p.name ?? '',
      advanceAmount: p.advanceAmount ?? null,
      districtPriceCount: (p.districtPrices ?? []).length,
      regionPriceCount: (p.regionPrices ?? []).length,
      allowed: allowed.has(String(p._id)),
    })),
  };
};
