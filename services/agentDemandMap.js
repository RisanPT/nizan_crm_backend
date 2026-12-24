// The demand map for marketing (plan 5.3) — the database side (rules: utils/agentDemandMap.js). READ ONLY: it never writes a lead or a
// booking. Only the fields the counts need are read (never a name, phone, email or address), and only counts leave this file.
import Booking from '../models/Booking.js';
import Campaign from '../models/Campaign.js';
import Lead from '../models/Lead.js';
import { isWork } from '../utils/crmCare.js';
import { istEnd, istStart, todayIst } from '../utils/istDate.js';
import { checkMarket, checkMonths, checkRange, demandByMonth, inMarket, leadTimes, monthsFrom, sourcesOf } from '../utils/agentDemandMap.js';

// The fields read: dates, status, place and source only.
const LEAD_FIELDS = 'agentMarket pincode geo.pincode geo.state geo.districtName geo.regionName city region district location leadDate createdAt enquiryDate enquiryDateKnown probableDate eventDate status bookingId source campaignId';
const BOOKING_FIELDS = 'status selectedDates bookingItems.selectedDates serviceStart bookingDate pincode venueGeo.pincode venueGeo.state venueGeo.districtName venueGeo.regionName region district leadId createdAt';
const READ_CAP = 200_000; // far above the CRM's size; a guard, not a page

const NOTES = [
  'Counts only: no name, phone or other personal field is read out.',
  'Open capacity is not read in this step (null = unknown).',
  'Records with no market, pincode or place are counted as Kerala (assumed): see basis.assumedKerala.',
];

/** GET /api/agent-marketing/demand-map?market=&months= */
export const demandMap = async (query = {}, today = todayIst()) => {
  const m = checkMarket(query.market);
  const n = checkMonths(query.months);
  if (!m.ok || !n.ok) return { ok: false, status: 400, errors: [...(m.errors ?? []), ...(n.errors ?? [])] };
  const months = monthsFrom(today, n.value);
  const firstDay = `${months[0]}-01`;
  const start = istStart(firstDay);
  const [leads, bookings] = await Promise.all([
    Lead.find({ $or: [{ eventDate: { $gte: start } }, { probableDate: { $gte: start } }, { enquiryDate: { $gte: start } }] }).select(LEAD_FIELDS).limit(READ_CAP).lean(),
    Booking.find({ $or: [{ serviceStart: { $gte: start } }, { selectedDates: { $gte: firstDay } }, { 'bookingItems.selectedDates': { $gte: firstDay } }] }).select(BOOKING_FIELDS).limit(READ_CAP).lean(),
  ]);
  const L = inMarket(leads, m.value);
  const B = inMarket(bookings.filter(isWork), m.value);
  const { items, totals } = demandByMonth({ bookings: B.kept, leads: L.kept, months });
  return { ok: true, map: { market: m.value, months: n.value, from: months[0], to: months[months.length - 1], items, totals, basis: { leads: L.basis, bookings: B.basis }, notes: NOTES } };
};

/** GET /api/agent-marketing/lead-times?market= */
export const leadTimeMap = async (query = {}) => {
  const m = checkMarket(query.market);
  if (!m.ok) return { ok: false, status: 400, errors: m.errors };
  const leads = await Lead.find({}).select(LEAD_FIELDS).limit(READ_CAP).lean();
  const L = inMarket(leads, m.value);
  return { ok: true, map: { market: m.value, ...leadTimes(L.kept), basis: { leads: L.basis } } };
};

/** GET /api/agent-marketing/sources?market=&from=&to= */
export const sourcesMap = async (query = {}, today = todayIst()) => {
  const m = checkMarket(query.market);
  const r = checkRange(query, today);
  if (!m.ok || !r.ok) return { ok: false, status: 400, errors: [...(m.errors ?? []), ...(r.errors ?? [])] };
  const range = { $gte: istStart(r.value.from), $lte: istEnd(r.value.to) };
  const leads = await Lead.find({ $or: [{ leadDate: range }, { leadDate: null, createdAt: range }] }).select(LEAD_FIELDS).limit(READ_CAP).lean();
  const L = inMarket(leads, m.value);
  const ids = L.kept.map((l) => l._id);
  const linkedIds = L.kept.map((l) => l.bookingId).filter(Boolean);
  const [byLead, byId, unlinked] = await Promise.all([
    Booking.find({ leadId: { $in: ids } }).select('status leadId').lean(),
    Booking.find({ _id: { $in: linkedIds } }).select('status').lean(),
    Booking.find({ leadId: null, createdAt: range }).select(BOOKING_FIELDS).limit(READ_CAP).lean(),
  ]);
  const booked = new Set(byLead.filter(isWork).map((b) => String(b.leadId)));
  const liveIds = new Set(byId.filter(isWork).map((b) => String(b._id)));
  for (const l of L.kept) if (l.bookingId && liveIds.has(String(l.bookingId))) booked.add(String(l._id));
  const campaignIds = [...new Set(L.kept.map((l) => l.campaignId).filter(Boolean).map(String))];
  const campaigns = campaignIds.length ? await Campaign.find({ _id: { $in: campaignIds } }).select('title').lean() : [];
  const titles = new Map(campaigns.map((c) => [String(c._id), c.title ?? '']));
  const U = inMarket(unlinked.filter(isWork), m.value);
  return {
    ok: true,
    map: { market: m.value, from: r.value.from, to: r.value.to, ...sourcesOf({ leads: L.kept, bookedLeadIds: booked, campaignTitles: titles }), unlinkedBookings: U.kept.length, basis: { leads: L.basis, unlinkedBookings: U.basis } },
  };
};
