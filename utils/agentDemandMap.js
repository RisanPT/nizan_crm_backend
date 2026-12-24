// The demand map for marketing (plan 5.3): read-only COUNTS from the CRM's leads and bookings. Rules only (no database, `today` is passed in);
// the database side is services/agentDemandMap.js. Nothing here returns a name, a phone number or any other personal field.
//
// What the dates mean (plan 5.4, checked in models/Lead.js and models/Booking.js):
//  • a lead's ARRIVAL day = `leadDate` (set by staff, may be in the past), else `createdAt`;
//  • a lead's REQUESTED day = the converted booking's `eventDate`, else the tentative `probableDate`, else `enquiryDate` when it is a real
//    asked-about date (utils/bookingIntel.js isDatedLead: not flagged unknown and not the same IST day the lead arrived — the form fills
//    enquiryDate with "today" when no date is given);
//  • a booking's EVENT days = its selected dates (or its package items' dates), else its first day (utils/crmCare.js eventDaysOf); a booking
//    counts only when it is work (not cancelled, rejected, lost, a draft or an unconfirmed request: utils/crmCare.js isWork).
//
// The market of a record (old records have none): (1) the lead's agentMarket; (2) the pincode; (3) place words; (4) else Kerala, ASSUMED,
// because the CRM's history is Kerala work (plan 5.3, 5.4). The answer always says how many records each rule placed (`basis`).
import { isDatedLead } from './bookingIntel.js';
import { eventDaysOf, isWork } from './crmCare.js';
import { addDays, isDay, istDayKey } from './istDate.js';
import { MARKETS } from './agentSettings.js';
import { normalizeLeadSource, LEAD_SOURCES } from './marketingLeadStages.js';

export const DEMAND_MARKETS = [...MARKETS, 'all'];
export const MONTHS_DEFAULT = 12;
export const MONTHS_MAX = 24;
export const LEAD_TIME_THRESHOLD = 120;
export const LEAD_TIME_BUCKETS = [
  { key: '0-30', minDays: 0, maxDays: 30 },
  { key: '31-60', minDays: 31, maxDays: 60 },
  { key: '61-120', minDays: 61, maxDays: 120 },
  { key: '121-180', minDays: 121, maxDays: 180 },
  { key: '181-365', minDays: 181, maxDays: 365 },
  { key: '365+', minDays: 366, maxDays: null },
];
export const BASIS_KEYS = ['agentMarket', 'pincode', 'place', 'assumedKerala', 'other'];
export const SOURCES_RANGE_DAYS_DEFAULT = 365;

const KERALA_WORDS = [
  'kerala', 'kozhikode', 'calicut', 'kochi', 'cochin', 'ernakulam', 'thrissur', 'trichur', 'kannur', 'malappuram', 'trivandrum',
  'thiruvananthapuram', 'kollam', 'palakkad', 'kottayam', 'alappuzha', 'alleppey', 'wayanad', 'kasaragod', 'pathanamthitta', 'idukki',
];

/**
 * The market of a lead or booking and the rule that placed it: { market: 'kerala'|'bangalore'|'chennai'|'other', basis }.
 * rec: { agentMarket?, pincode?, geo?|venueGeo?: { pincode, state, districtName, regionName }, city?, region?, district?, location? }
 */
export const marketOf = (rec = {}) => {
  if (MARKETS.includes(rec.agentMarket)) return { market: rec.agentMarket, basis: 'agentMarket' };
  const geo = rec.geo ?? rec.venueGeo ?? {};
  const pin = [rec.pincode, geo.pincode].map((p) => String(p ?? '').trim()).find((p) => /^[1-8]\d{5}$/.test(p));
  if (pin) {
    const p3 = Number(pin.slice(0, 3));
    if (p3 >= 560 && p3 <= 562) return { market: 'bangalore', basis: 'pincode' };
    if (p3 >= 600 && p3 <= 603) return { market: 'chennai', basis: 'pincode' };
    if (p3 >= 670 && p3 <= 695) return { market: 'kerala', basis: 'pincode' };
    return { market: 'other', basis: 'other' };
  }
  const words = [rec.city, rec.region, rec.district, rec.location, geo.state, geo.districtName, geo.regionName].map((w) => String(w ?? '').toLowerCase()).join(' | ');
  if (/bangalore|bengaluru/.test(words)) return { market: 'bangalore', basis: 'place' };
  if (/chennai|madras/.test(words)) return { market: 'chennai', basis: 'place' };
  if (KERALA_WORDS.some((w) => words.includes(w))) return { market: 'kerala', basis: 'place' };
  if (/karnataka|tamil ?nadu/.test(words)) return { market: 'other', basis: 'other' };
  return { market: 'kerala', basis: 'assumedKerala' };
};

const dayOf = (d) => {
  if (!d) return null;
  const t = new Date(d).getTime();
  return Number.isFinite(t) ? istDayKey(new Date(t)) : null;
};

/** The IST day a lead arrived. */
export const arrivalDayOf = (lead) => dayOf(lead?.leadDate ?? lead?.createdAt);

/** The IST day a lead asked about (or the converted event), or null. */
export const requestedDayOf = (lead) => dayOf(lead?.eventDate) ?? dayOf(lead?.probableDate) ?? (isDatedLead(lead) ? dayOf(lead.enquiryDate) : null);

/** Whole days between two IST days (b - a). */
export const daysBetweenDays = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

export const emptyBasis = () => Object.fromEntries(BASIS_KEYS.map((k) => [k, 0]));

/** Keeps the records of a market ('all' keeps every one) and counts how each was placed. */
export const inMarket = (records, market) => {
  const basis = emptyBasis();
  const kept = [];
  for (const r of records ?? []) {
    const m = marketOf(r);
    if (market !== 'all' && m.market !== market) continue;
    basis[m.basis] += 1;
    kept.push(r);
  }
  return { kept, basis };
};

/** 'YYYY-MM' of the current IST month and the next n-1. */
export const monthsFrom = (today, n) => {
  const [y, m] = today.split('-').map(Number);
  return Array.from({ length: n }, (_, i) => {
    const t = (m - 1) + i;
    return `${y + Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
  });
};

export const checkMarket = (raw) => {
  const m = raw == null || raw === '' ? 'all' : String(raw).toLowerCase();
  return DEMAND_MARKETS.includes(m) ? { ok: true, value: m } : { ok: false, errors: [`"market" must be one of ${DEMAND_MARKETS.join(', ')}.`] };
};

export const checkMonths = (raw) => {
  if (raw == null || raw === '') return { ok: true, value: MONTHS_DEFAULT };
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= MONTHS_MAX ? { ok: true, value: n } : { ok: false, errors: [`"months" must be a whole number from 1 to ${MONTHS_MAX}.`] };
};

/** Per month: live bookings with an event day in it, booking-days in it, leads whose requested day is in it. openCapacity is not read: null. */
export const demandByMonth = ({ bookings, leads, months }) => {
  const rows = Object.fromEntries(months.map((mo) => [mo, { month: mo, bookings: 0, eventDays: 0, leads: 0, openCapacity: null }]));
  for (const b of bookings ?? []) {
    if (!isWork(b)) continue;
    const seen = new Set();
    for (const day of eventDaysOf(b)) {
      const mo = day.slice(0, 7);
      if (!rows[mo]) continue;
      rows[mo].eventDays += 1;
      if (!seen.has(mo)) {
        rows[mo].bookings += 1;
        seen.add(mo);
      }
    }
  }
  for (const l of leads ?? []) {
    const d = requestedDayOf(l);
    if (d && rows[d.slice(0, 7)]) rows[d.slice(0, 7)].leads += 1;
  }
  const items = months.map((mo) => rows[mo]);
  const totals = items.reduce((t, r) => ({ bookings: t.bookings + r.bookings, eventDays: t.eventDays + r.eventDays, leads: t.leads + r.leads }), { bookings: 0, eventDays: 0, leads: 0 });
  return { items, totals };
};

const bucketsOf = (days) => {
  const buckets = LEAD_TIME_BUCKETS.map((b) => ({ ...b, count: 0 }));
  for (const d of days) {
    const b = buckets.find((x) => d >= x.minDays && (x.maxDays == null || d <= x.maxDays));
    if (b) b.count += 1;
  }
  const atLeast = days.filter((d) => d >= LEAD_TIME_THRESHOLD).length;
  return { buckets, total: days.length, atLeast120: atLeast, shareAtLeast120: days.length ? Math.round((atLeast / days.length) * 1000) / 1000 : null };
};

/** Lead time = requested day minus arrival day, over every lead with both; converted leads also on their own. */
export const leadTimes = (leads) => {
  const all = [];
  const converted = [];
  const excluded = { noEventDate: 0, eventBeforeLead: 0 };
  for (const l of leads ?? []) {
    const req = requestedDayOf(l);
    const came = arrivalDayOf(l);
    if (!req || !came) {
      excluded.noEventDate += 1;
      continue;
    }
    const days = daysBetweenDays(came, req);
    if (days < 0) {
      excluded.eventBeforeLead += 1;
      continue;
    }
    all.push(days);
    if (l.status === 'Converted' || l.bookingId) converted.push(days);
  }
  return { threshold: LEAD_TIME_THRESHOLD, ...bucketsOf(all), converted: bucketsOf(converted), excluded };
};

/** The range of the sources view: IST days, default the last 365 days up to today. */
export const checkRange = (q = {}, today) => {
  const errors = [];
  const from = q.from == null || q.from === '' ? addDays(today, -SOURCES_RANGE_DAYS_DEFAULT) : String(q.from);
  const to = q.to == null || q.to === '' ? today : String(q.to);
  if (!isDay(from) || !isDay(to)) errors.push('"from" and "to" must be dates as YYYY-MM-DD.');
  else if (from > to) errors.push('"from" must be on or before "to".');
  return errors.length ? { ok: false, errors } : { ok: true, value: { from, to } };
};

/**
 * Leads that arrived in [from, to] by source group and by campaign, and how many of them have a live booking.
 * bookedLeadIds: Set of lead ids with a live booking. campaignTitles: Map id -> title.
 */
export const sourcesOf = ({ leads, bookedLeadIds, campaignTitles }) => {
  const bySource = Object.fromEntries(LEAD_SOURCES.map((s) => [s, { source: s, leads: 0, bookings: 0 }]));
  const byCampaign = new Map();
  let total = 0;
  let booked = 0;
  for (const l of leads ?? []) {
    const src = normalizeLeadSource(l.source);
    const hit = bookedLeadIds.has(String(l._id));
    bySource[src] = bySource[src] ?? { source: src, leads: 0, bookings: 0 };
    bySource[src].leads += 1;
    if (hit) bySource[src].bookings += 1;
    total += 1;
    if (hit) booked += 1;
    if (l.campaignId) {
      const id = String(l.campaignId);
      const row = byCampaign.get(id) ?? { campaignId: id, title: campaignTitles?.get(id) ?? '', leads: 0, bookings: 0 };
      row.leads += 1;
      if (hit) row.bookings += 1;
      byCampaign.set(id, row);
    }
  }
  return {
    items: Object.values(bySource),
    campaigns: [...byCampaign.values()].sort((a, b) => b.leads - a.leads || a.title.localeCompare(b.title)),
    totals: { leads: total, bookings: booked },
  };
};
