// CAMPAIGN TARGETING — place, culture and season (the user's list, 2026-12-07 item #6 "pincode and cultural campaigns logic"; built
// 2026-12-08 on the design the user OK'd). Pure: services/campaignTargeting.js loads; the Campaigns hub saves and shows it.
//
//  • WHAT A CAMPAIGN AIMS AT — any of: districts (our District list), pincodes, cultures (Hindu / Muslim / Christian / Other — the
//    Manage Booking list) and one festival / season. All optional; a campaign with none is "not targeted".
//  • DID IT REACH THEM — over the campaign's own leads (Lead.campaignId) that arrived in the period:
//      places    a lead is in a target district when its district (Lead.districtId, else its pincode's district) is one, in a target
//                pincode when its pincode (Lead.pincode, else the pincode of its place) is one. Each target shows its leads, how many
//                booked and their revenue (ex-GST — utils/marketingOutcomes.js); then "outside the targets" and "place not known".
//      cultures  leads carry no culture, so cultures are read on the BOOKINGS the leads made (utils/bookingCulture.js — the one set on
//                the booking, else read from what was booked): booked leads per target culture, then other cultures and not known.
//  • WHERE DEMAND IS (the suggestions) — leads that arrived and live bookings whose EVENT falls in a window: the campaign's own dates one
//    year earlier when it has dates (last season), else the last 12 months. Districts and pincodes ranked by bookings then leads;
//    cultures by bookings.
import { CULTURES, cultureKey, cultureOfBooking } from './bookingCulture.js';
import { normalizePincode, isValidPincode } from './pincodeLookup.js';
import { linkedBookingOf, valuedBookingOf, bookingMoney, isLiveBooking } from './marketingOutcomes.js';
import { addDays, daysBetween } from './marketingTeamStats.js';

export { CULTURES };

/** The festivals / seasons a campaign can be aimed at. */
export const SEASONS = [
  { key: 'wedding_season', label: 'Wedding season' },
  { key: 'muhurtham', label: 'Muhurtham days' },
  { key: 'onam', label: 'Onam' },
  { key: 'vishu', label: 'Vishu' },
  { key: 'ramadan_eid', label: 'Ramadan / Eid' },
  { key: 'christmas', label: 'Christmas' },
  { key: 'diwali', label: 'Diwali' },
  { key: 'new_year', label: 'New Year' },
  { key: 'other', label: 'Other festival' },
];
export const SEASON_KEYS = SEASONS.map((s) => s.key);
export const MAX_TARGET_DISTRICTS = 30;
export const MAX_TARGET_PINCODES = 60;
/** How many suggestions of each kind. */
export const SUGGEST_LIMIT = 8;

const ID_RE = /^[a-f0-9]{24}$/i;
const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const round2 = (n) => Math.round(n * 100) / 100;
const fail = (message, field) => ({ ok: false, message, field });
const listOf = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,;\n]+/) : v == null ? [] : [v]);
/** Typed pincodes: split at commas / semicolons / new lines; "673001 673002" (6-digit groups) splits too, "673 001" stays one. */
const pincodePieces = (v) => listOf(v).flatMap((x) => (/^\s*\d{6}(\s+\d{6})+\s*$/.test(String(x ?? '')) ? String(x).trim().split(/\s+/) : [x]));

/**
 * The targeting fields of a campaign request body (only those sent — `has(key)`) → { ok, value } | { ok: false, message, field }.
 *   targetDistricts  [districtId] (or [{ districtId }]) — the names are filled from the District list by the caller
 *   targetPincodes   [code] or "673001, 673002"
 *   targetCultures   ['Hindu', …]
 *   targetSeason     one of SEASON_KEYS, or '' for none
 */
export const cleanTargeting = (b = {}, has = (k) => b[k] !== undefined) => {
  const out = {};
  if (has('targetDistricts')) {
    const ids = [...new Set(listOf(b.targetDistricts).map((x) => String(x?.districtId ?? x?.id ?? x ?? '').trim()).filter(Boolean))];
    if (ids.some((x) => !ID_RE.test(x))) return fail('Choose the districts from the list.', 'targetDistricts');
    if (ids.length > MAX_TARGET_DISTRICTS) return fail(`Aim at ${MAX_TARGET_DISTRICTS} districts or fewer.`, 'targetDistricts');
    out.targetDistricts = ids.map((districtId) => ({ districtId }));
  }
  if (has('targetPincodes')) {
    const raw = pincodePieces(b.targetPincodes).map((x) => String(x ?? '').trim()).filter(Boolean);
    const codes = [];
    for (const r of raw) {
      const c = normalizePincode(r);
      if (!isValidPincode(c)) return fail(`"${r}" is not a pincode (6 digits).`, 'targetPincodes');
      if (!codes.includes(c)) codes.push(c);
    }
    if (codes.length > MAX_TARGET_PINCODES) return fail(`Aim at ${MAX_TARGET_PINCODES} pincodes or fewer.`, 'targetPincodes');
    out.targetPincodes = codes;
  }
  if (has('targetCultures')) {
    const raw = listOf(b.targetCultures).map((x) => String(x ?? '').trim()).filter(Boolean);
    const keys = raw.map(cultureKey);
    if (keys.some((k) => !k)) return fail(`Choose cultures from: ${CULTURES.join(', ')}.`, 'targetCultures');
    out.targetCultures = CULTURES.filter((c) => keys.includes(c));
  }
  if (has('targetSeason')) {
    const s = String(b.targetSeason ?? '').trim();
    if (s && !SEASON_KEYS.includes(s)) return fail('Choose a festival or season from the list.', 'targetSeason');
    out.targetSeason = s;
  }
  return { ok: true, value: out };
};

/** What a campaign aims at, as the app shows it. */
export const targetView = (c) => {
  const districts = (c?.targetDistricts ?? []).map((d) => ({ id: idOf(d.districtId), name: d.name ?? '' })).filter((d) => d.id);
  const pincodes = [...(c?.targetPincodes ?? [])];
  const cultures = [...(c?.targetCultures ?? [])];
  const season = c?.targetSeason ?? '';
  return {
    districts,
    pincodes,
    cultures,
    season,
    seasonLabel: SEASONS.find((s) => s.key === season)?.label ?? '',
    any: districts.length + pincodes.length + cultures.length > 0 || !!season,
  };
};

/** Where a lead is: { districtId, district, pincode } — its own fields first, else its place snapshot (Lead.geo). */
export const placeOfLead = (l) => ({
  districtId: idOf(l?.districtId) || idOf(l?.geo?.districtId),
  district: String(l?.district || l?.geo?.districtName || l?.geo?.district || '').trim(),
  pincode: normalizePincode(l?.pincode || l?.geo?.pincode),
});

/** Where a booking's event is: its own fields first, else its venue snapshot (Booking.venueGeo). */
export const placeOfBooking = (b) => ({
  districtId: idOf(b?.districtId) || idOf(b?.venueGeo?.districtId),
  district: String(b?.district || b?.venueGeo?.districtName || b?.venueGeo?.district || '').trim(),
  pincode: normalizePincode(b?.pincode || b?.venueGeo?.pincode),
});

const tally = () => ({ leads: 0, booked: 0, revenue: 0 });
const add = (t, booking, value) => {
  t.leads += 1;
  if (booking) t.booked += 1;
  t.revenue += value;
};
const done = (t) => ({ ...t, revenue: round2(t.revenue) });

/**
 * Did the campaign reach what it aimed at — over its [leads] of the period, with [ctx] = utils/marketingOutcomes.js outcomeContext of
 * those leads and their bookings (the bookings carrying culture, service, eventSlot, addons, bookingItems).
 * → { targets, places: { rows, onTarget, outside, noPlace, onTargetPct } | null, cultures: { rows, other, unknown } | null }
 */
export const targetReport = ({ campaign, leads = [], ctx }) => {
  const t = targetView(campaign);
  let places = null;
  if (t.districts.length || t.pincodes.length) {
    const dRows = new Map(t.districts.map((d) => [d.id, { kind: 'district', key: d.id, label: d.name || 'A district', ...tally() }]));
    const pRows = new Map(t.pincodes.map((p) => [p, { kind: 'pincode', key: p, label: p, ...tally() }]));
    const onTarget = tally();
    const outside = tally();
    const noPlace = tally();
    for (const l of leads) {
      const booking = linkedBookingOf(l, ctx);
      const valued = valuedBookingOf(l, ctx);
      const value = valued ? bookingMoney(valued, ctx.gst).value : 0;
      const where = placeOfLead(l);
      const d = dRows.get(where.districtId);
      const p = pRows.get(where.pincode);
      if (d) add(d, booking, value);
      if (p) add(p, booking, value);
      if (d || p) add(onTarget, booking, value);
      else if (where.districtId || where.pincode) add(outside, booking, value);
      else add(noPlace, booking, value);
    }
    places = {
      rows: [...dRows.values(), ...pRows.values()].map(done),
      onTarget: done(onTarget),
      outside: done(outside),
      noPlace: done(noPlace),
      // of the leads whose place is known
      onTargetPct: onTarget.leads + outside.leads ? Math.round((onTarget.leads / (onTarget.leads + outside.leads)) * 1000) / 10 : null,
    };
  }
  let cultures = null;
  if (t.cultures.length) {
    const rows = new Map(t.cultures.map((c) => [c, { kind: 'culture', key: c, label: c, booked: 0, revenue: 0 }]));
    const other = { booked: 0, revenue: 0 };
    const unknown = { booked: 0, revenue: 0 };
    for (const l of leads) {
      const booking = linkedBookingOf(l, ctx);
      if (!booking) continue;
      const valued = valuedBookingOf(l, ctx);
      const value = valued ? bookingMoney(valued, ctx.gst).value : 0;
      const c = cultureOfBooking(booking);
      const row = c ? rows.get(c) ?? other : unknown;
      row.booked += 1;
      row.revenue += value;
    }
    const r2 = (x) => ({ ...x, revenue: round2(x.revenue) });
    cultures = { rows: [...rows.values()].map(r2), other: r2(other), unknown: r2(unknown) };
  }
  return { targets: t, places, cultures };
};

/** A day one year earlier (29 Feb → 28 Feb). */
export const yearEarlier = (day) => {
  const [y, m, d] = day.split('-').map(Number);
  const dd = m === 2 && d === 29 ? 28 : d;
  return `${y - 1}-${String(m).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
};

/**
 * The window the suggestions read: the campaign's dates one year earlier ("same dates last year") when both are set, else the 12 months
 * up to [today]. At most a year.
 */
export const suggestionWindow = ({ start = '', end = '', today }) => {
  if (start && end && start <= end) {
    const from = yearEarlier(start);
    let to = yearEarlier(end);
    if (daysBetween(from, to) > 365) to = addDays(from, 365);
    return { from, to, basis: 'same_dates_last_year' };
  }
  return { from: addDays(today, -364), to: today, basis: 'last_12_months' };
};

/**
 * Where demand is: [leads] that arrived in the window and [bookings] whose event is in it (any status — only live ones count) →
 * { districts: [{ districtId, name, leads, bookings }], pincodes: [{ code, district, leads, bookings }],
 *   cultures: [{ culture, bookings, share }], totals: { leads, bookings, cultureUnknown } }.
 * [districtNames] Map(districtId → name) for districts known only by id.
 */
export const demandSuggestions = ({ leads = [], bookings = [], districtNames = new Map(), limit = SUGGEST_LIMIT }) => {
  const dist = new Map();
  const pins = new Map();
  const dRow = (where) => {
    const k = where.districtId;
    if (!dist.has(k)) dist.set(k, { districtId: k, name: districtNames.get(k) || where.district || '', leads: 0, bookings: 0 });
    const r = dist.get(k);
    if (!r.name && where.district) r.name = where.district;
    return r;
  };
  const pRow = (where) => {
    if (!pins.has(where.pincode)) pins.set(where.pincode, { code: where.pincode, district: '', districtId: where.districtId, leads: 0, bookings: 0 });
    const r = pins.get(where.pincode);
    if (!r.districtId && where.districtId) r.districtId = where.districtId;
    if (!r.district) r.district = districtNames.get(r.districtId) || where.district || '';
    return r;
  };
  for (const l of leads) {
    const where = placeOfLead(l);
    if (where.districtId) dRow(where).leads += 1;
    if (where.pincode) pRow(where).leads += 1;
  }
  const cult = new Map();
  let cultureUnknown = 0;
  let liveBookings = 0;
  for (const b of bookings) {
    if (!isLiveBooking(b)) continue;
    liveBookings += 1;
    const where = placeOfBooking(b);
    if (where.districtId) dRow(where).bookings += 1;
    if (where.pincode) pRow(where).bookings += 1;
    const c = cultureOfBooking(b);
    if (c) cult.set(c, (cult.get(c) ?? 0) + 1);
    else cultureUnknown += 1;
  }
  const rank = (a, b) => b.bookings - a.bookings || b.leads - a.leads;
  const known = [...cult.values()].reduce((t, n) => t + n, 0);
  return {
    districts: [...dist.values()].filter((d) => d.name).sort(rank).slice(0, limit),
    pincodes: [...pins.values()].sort(rank).slice(0, limit).map(({ districtId, ...p }) => p),
    cultures: [...cult.entries()]
      .map(([culture, n]) => ({ culture, bookings: n, share: Math.round((n / known) * 1000) / 10 }))
      .sort((a, b) => b.bookings - a.bookings || CULTURES.indexOf(a.culture) - CULTURES.indexOf(b.culture)),
    totals: { leads: leads.length, bookings: liveBookings, cultureUnknown },
  };
};
