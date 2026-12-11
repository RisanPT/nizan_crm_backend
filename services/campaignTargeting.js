// CAMPAIGN TARGETING — the loading half (utils/campaignTargeting.js holds the rules).
//   withDistrictNames   the target districts of a save, their names filled from the District list (an unknown one is refused)
//   campaignTargeting   "did it reach them" for one campaign over a period: its leads, their bookings → targetReport
//   targetingSuggestions where demand was: leads that arrived and bookings whose EVENT fell in the window (last season / last 12 months)
import District from '../models/District.js';
import Lead from '../models/Lead.js';
import Booking from '../models/Booking.js';
import Campaign from '../models/Campaign.js';
import { makeCountsTowardSales } from '../utils/salesRules.js';
import { ensureGstConfig } from './posting.js';
import { istStart, istEnd } from '../utils/istDate.js';
import { outcomeContext } from '../utils/marketingOutcomes.js';
import { brandOfCampaign } from '../utils/marketingCampaignStats.js';
import { leadBrand } from '../utils/marketingLeadStages.js';
import { targetReport, targetView, demandSuggestions, suggestionWindow } from '../utils/campaignTargeting.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));

const LEAD_FIELDS = 'campaignId source region district districtId pincode geo bookingId leadDate createdAt status';
// value (marketingOutcomes.bookingMoney), the sales rule (createdBy), place and culture (utils/bookingCulture.js)
const BOOKING_FIELDS =
  'leadId status totalPrice discountAmount createdBy createdAt bookingNumber region district districtId pincode venueGeo culture service eventSlot addons.service bookingItems.service bookingItems.eventSlot bookingItems.addons.service';
const LEAD_CAP = 30000;
const BOOKING_CAP = 30000;

const leadWindow = (from, to) => ({
  $or: [{ leadDate: { $gte: istStart(from), $lte: istEnd(to) } }, { leadDate: null, createdAt: { $gte: istStart(from), $lte: istEnd(to) } }],
});

/**
 * [targetDistricts] [{ districtId }] (from cleanTargeting) → { ok, value: [{ districtId, name }] } | { ok: false, message, field }.
 * The names are copied so the campaign reads well even if a district is renamed or switched off later.
 */
export const withDistrictNames = async (targetDistricts = []) => {
  if (!targetDistricts.length) return { ok: true, value: [] };
  const ids = targetDistricts.map((d) => d.districtId);
  const found = await District.find({ _id: { $in: ids } }).select('name').lean();
  const nameOf = new Map(found.map((d) => [idOf(d), d.name]));
  if (ids.some((id) => !nameOf.has(String(id)))) return { ok: false, message: 'One of the districts is not in the list any more. Choose again.', field: 'targetDistricts' };
  return { ok: true, value: ids.map((districtId) => ({ districtId, name: nameOf.get(String(districtId)) })) };
};

/** "Did it reach them" for [campaign] over [from, to] — null when the campaign aims at no place and no culture (a season alone has no report). */
export const campaignTargeting = async (campaign, { from, to }) => {
  const t = targetView(campaign);
  if (!t.districts.length && !t.pincodes.length && !t.cultures.length) return null;
  const leads = await Lead.find({ campaignId: campaign._id, ...leadWindow(from, to) }).select(LEAD_FIELDS).limit(LEAD_CAP).lean();
  const leadIds = leads.map((l) => l._id);
  const bookingIds = leads.map((l) => l.bookingId).filter(Boolean);
  const [bookings, countsTowardSales, gst] = await Promise.all([
    leadIds.length ? Booking.find({ $or: [{ leadId: { $in: leadIds } }, { _id: { $in: bookingIds } }] }).select(BOOKING_FIELDS).limit(BOOKING_CAP).lean() : [],
    makeCountsTowardSales(),
    ensureGstConfig(),
  ]);
  const ctx = outcomeContext({ leads, bookings, gst, countsTowardSales });
  return { from, to, ...targetReport({ campaign, leads, ctx }) };
};

/**
 * Where demand was, for the editor's "Suggest from past demand": [start, end] are the campaign's dates (optional), [brand] all | main |
 * kerala (a lead's brand as everywhere in Marketing; a booking's by its place).
 */
export const targetingSuggestions = async ({ start = '', end = '', brand = 'all', today }) => {
  const w = suggestionWindow({ start, end, today });
  const [leads, bookings, campaigns] = await Promise.all([
    Lead.find(leadWindow(w.from, w.to)).select(LEAD_FIELDS).limit(LEAD_CAP + 1).lean(),
    Booking.find({
      // the event day: bookingDate, or any of its dates (a date may carry a time after the day, hence the top end)
      $or: [
        { bookingDate: { $gte: istStart(w.from), $lte: istEnd(w.to) } },
        { selectedDates: { $elemMatch: { $gte: w.from, $lte: `${w.to}\uffff` } } },
        { 'bookingItems.selectedDates': { $elemMatch: { $gte: w.from, $lte: `${w.to}\uffff` } } },
      ],
    })
      .select(BOOKING_FIELDS)
      .limit(BOOKING_CAP + 1)
      .lean(),
    brand === 'all' ? [] : Campaign.find().select('title channel platform brand').limit(2000).lean(),
  ]);
  const truncated = leads.length > LEAD_CAP || bookings.length > BOOKING_CAP;
  let L = leads.slice(0, LEAD_CAP);
  let B = bookings.slice(0, BOOKING_CAP);
  if (brand !== 'all') {
    const brandOf = new Map(campaigns.map((c) => [idOf(c), brandOfCampaign(c)]));
    L = L.filter((l) => leadBrand({ ...l, campaignBrand: l.campaignId ? brandOf.get(idOf(l.campaignId)) : undefined }) === brand);
    B = B.filter((b) => leadBrand({ source: '', region: b.region, district: `${b.district ?? ''} ${b.venueGeo?.districtName ?? ''}` }) === brand);
  }
  const ids = [...new Set([...L.map((l) => idOf(l.districtId) || idOf(l.geo?.districtId)), ...B.map((b) => idOf(b.districtId) || idOf(b.venueGeo?.districtId))].filter(Boolean))];
  const districts = ids.length ? await District.find({ _id: { $in: ids } }).select('name').lean() : [];
  const districtNames = new Map(districts.map((d) => [idOf(d), d.name]));
  return { ...w, brand, truncated, ...demandSuggestions({ leads: L, bookings: B, districtNames }) };
};
