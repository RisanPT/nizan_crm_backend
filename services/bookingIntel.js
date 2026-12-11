/**
 * BOOKING INTELLIGENCE (2026-12-02; plan: Implementation Guide, part "Booking intelligence") — sell artist slots before they go to waste.
 *   intelGrid      each day × region: planned / booked / free slots (services/capacity.js), open dated leads × their chance, last year's
 *                  same day, auspicious days, the level (Quiet … Overflow) and the selling window
 *   dayStatus(es)  the level of one date (or many) for a lead's date chip, with free alternatives near a full date
 *   recordBookingChange   a booking's dates moved / it was cancelled, postponed or deleted: the date-change log, the cancel time, and
 *                  one FreedSlot per freed day-half (whatever the allocation mode)
 *   sweepDeadSlots the dead slots (empty team slots, quiet days, slots freed late) kept current in DeadSlot; alerts when switched on
 *   openDateLeads  the "Leads for open dates" worklist: open dated leads on days with free slots in their region, in working order
 *   waitlist, offered, shadow report, settings, auspicious days.
 * The rules are utils/bookingIntel.js; who may do what, utils/bookingIntelAccess.js. Clients are never messaged from here.
 */
import mongoose from 'mongoose';
import ArtistAllocation from '../models/ArtistAllocation.js';
import AuspiciousDay from '../models/AuspiciousDay.js';
import BlockedDate from '../models/BlockedDate.js';
import Booking from '../models/Booking.js';
import BookingIntelSettings from '../models/BookingIntelSettings.js';
import DeadSlot from '../models/DeadSlot.js';
import District from '../models/District.js';
import Employee from '../models/Employee.js';
import FreedSlot from '../models/FreedSlot.js';
import Lead from '../models/Lead.js';
import SlotCapacity from '../models/SlotCapacity.js';
import User from '../models/User.js';
import * as BI from '../utils/bookingIntel.js';
import { mayActOnBookingIntel, ownLeadsOnly } from '../utils/bookingIntelAccess.js';
import { addDays, istDayKey, istEnd, istStart } from '../utils/istDate.js';
import { getUserIdsByRoles, notify, NOTIFICATION_TYPES } from '../utils/notify.js';
import { districtKey, isValidPincode, normalizePincode } from '../utils/pincodeLookup.js';
import { consumesSlot, dayKey, dayWindow } from '../utils/slots.js';
import { placedUnitsOf } from './artistAllocation.js';
import { loadTeams } from './artistTeams.js';
import { bumpCapacity, capacityGrid, dayRange, MAX_GRID_DAYS } from './capacity.js';
import { placesForPincodes } from './placeOfPincode.js';

const SINGLETON = 'booking-intel';
const idOf = (v) => (v == null ? '' : String(v?._id ?? v));
const lc = (v) => String(v ?? '').trim().toLowerCase();
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const CANCELLED = ['cancelled', 'canceled'];
const CANCEL_REASONS = ['price', 'date_changed', 'competitor', 'family', 'other'];
const ROLES = {
  sales: ['sales', 'sales_executive', 'sales_manager', 'salesmanager'],
  crm: ['crm', 'crm_manager'],
  artistHead: ['artist_head'],
  marketing: ['marketing_admin', 'marketingadmin', 'marketing_manager', 'marketing_executive'],
  managers: ['sales_manager', 'salesmanager', 'crm_manager'],
};

export class IntelError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ── settings ────────────────────────────────────────────────────────────────

let settingsCache = { at: 0, doc: null };
const settingsDoc = async () => {
  if (settingsCache.doc && Date.now() - settingsCache.at < 30_000) return settingsCache.doc;
  const doc =
    (await BookingIntelSettings.findOne({ singleton: SINGLETON }).lean()) ??
    (await BookingIntelSettings.findOneAndUpdate({ singleton: SINGLETON }, { $setOnInsert: { singleton: SINGLETON } }, { upsert: true, new: true, setDefaultsOnInsert: true }).lean());
  settingsCache = { at: Date.now(), doc };
  return doc;
};
/** The settings, every value in range (utils/bookingIntel.js normalizeIntelSettings). */
export const getIntelSettings = async () => BI.normalizeIntelSettings(await settingsDoc());
export const _resetIntelCaches = () => {
  settingsCache = { at: 0, doc: null };
  ratesCache = { at: 0, value: null };
  resolverCache = { at: 0, value: null };
  valueCache = { at: 0, value: null };
  healthCache = { at: 0, value: null };
};

const SETTING_KEYS = Object.keys(BI.DEFAULT_INTEL_SETTINGS);
/** Change the thresholds / switches ([body]: any of the settings). → the settings view */
export const saveIntelSettings = async (body, user) => {
  const current = await getIntelSettings();
  const merged = { ...current };
  for (const k of SETTING_KEYS) if (body?.[k] !== undefined) merged[k] = k === 'rates' ? { ...current.rates, ...(body.rates ?? {}) } : body[k];
  const clean = BI.normalizeIntelSettings(merged);
  await BookingIntelSettings.updateOne({ singleton: SINGLETON }, { $set: { ...clean, updatedBy: user?._id ?? null, updatedByName: user?.name ?? '' } }, { upsert: true });
  settingsCache = { at: 0, doc: null };
  ratesCache = { at: 0, value: null };
  return settingsView();
};
export const settingsView = async () => {
  const doc = await settingsDoc();
  const s = BI.normalizeIntelSettings(doc);
  const learned = await currentRates(s);
  return { ...s, learnedRates: learned.rates, learnedFrom: learned.learned, sweptAt: doc?.sweptAt ?? null, updatedByName: doc?.updatedByName ?? '', updatedAt: doc?.updatedAt ?? null };
};

// ── a lead's chance, learned from the last 12 months ─────────────────────────

let ratesCache = { at: 0, value: null };
export const currentRates = async (s) => {
  if (ratesCache.value && Date.now() - ratesCache.at < 6 * 3600_000) return ratesCache.value;
  const today = istDayKey(new Date());
  const rows = await Lead.aggregate([
    { $match: { enquiryDate: { $gte: istStart(addDays(today, -365)), $lt: istStart(today) }, enquiryDateKnown: { $ne: false } } },
    {
      $project: {
        priority: 1,
        converted: { $cond: [{ $or: [{ $eq: ['$status', 'Converted'] }, { $ne: [{ $ifNull: ['$bookingId', null] }, null] }] }, 1, 0] },
        eday: { $dateToString: { format: '%Y-%m-%d', date: '$enquiryDate', timezone: '+05:30' } },
        lday: { $dateToString: { format: '%Y-%m-%d', date: { $ifNull: ['$leadDate', '$createdAt'] }, timezone: '+05:30' } },
      },
    },
    { $match: { $expr: { $ne: ['$eday', '$lday'] } } },
    { $group: { _id: '$priority', n: { $sum: 1 }, converted: { $sum: '$converted' } } },
  ]);
  const value = BI.learnRates(rows.map((r) => ({ priority: r._id ?? 'Warm', n: r.n, converted: r.converted })), s);
  ratesCache = { at: Date.now(), value };
  return value;
};

// ── a lead's region ─────────────────────────────────────────────────────────

let resolverCache = { at: 0, value: null };
/** → { regionOfLead(lead), regionOfDistrict(id), regionName } — a lead's region: its own, its district's, else its district / place text. */
const regionResolver = async () => {
  if (resolverCache.value && Date.now() - resolverCache.at < 5 * 60_000) return resolverCache.value;
  const districts = await District.find({}).select('name region').populate({ path: 'region', select: 'name' }).lean();
  const byId = new Map(districts.map((d) => [idOf(d), idOf(d.region)]));
  const names = new Map(districts.filter((d) => d.region).map((d) => [idOf(d.region), d.region?.name ?? '']));
  const byKey = new Map();
  for (const d of districts) {
    const k = districtKey(d.name);
    if (k && !byKey.has(k)) byKey.set(k, idOf(d.region));
  }
  const fromText = (text) => {
    const t = String(text ?? '').trim();
    if (!t) return '';
    for (const part of [t, ...t.split(/[,/()\-|]+/)]) {
      const r = byKey.get(districtKey(part));
      if (r) return r;
    }
    return '';
  };
  const value = {
    regionOfDistrict: (id) => byId.get(idOf(id)) ?? '',
    regionName: (id) => names.get(idOf(id)) ?? '',
    regionOfLead: (lead) =>
      idOf(lead?.regionId) || byId.get(idOf(lead?.districtId)) || byId.get(idOf(lead?.geo?.districtId)) || fromText(lead?.district) || fromText(lead?.geo?.district) || fromText(lead?.location) || '',
  };
  resolverCache = { at: Date.now(), value };
  return value;
};

const LEAD_FIELDS = 'name phone whatsapp enquiryDate enquiryDateKnown leadDate createdAt priority status regionId districtId district location geo assignedTo followUpDate firstContactAt intelLastOfferedAt intelOfferCount waitlist';
const openLeadsBetween = (from, to, extra = {}) =>
  Lead.find({ status: { $in: BI.OPEN_LEAD_STATUSES }, enquiryDate: { $gte: istStart(from), $lte: istEnd(to) }, ...extra }).select(LEAD_FIELDS).lean();

// ── last year ───────────────────────────────────────────────────────────────

/** Bookings on the same day last year (364 days back: the same weekday), per day and region (by the booking's district). */
const lastYearCounts = async (from, to, regionOfDistrict) => {
  const lf = addDays(from, -364);
  const lt = addDays(to, -364);
  const rows = await Booking.find({
    $or: [{ selectedDates: { $gte: lf, $lte: lt } }, { 'bookingItems.selectedDates': { $gte: lf, $lte: lt } }, { bookingDate: { $gte: istStart(lf), $lte: istEnd(lt) } }],
  })
    .select('status selectedDates bookingDate bookingItems.selectedDates districtId')
    .lean();
  const out = new Map();
  const bump = (k) => out.set(k, (out.get(k) ?? 0) + 1);
  for (const b of rows) {
    if (!consumesSlot(b)) continue;
    const days = new Set([...(b.selectedDates ?? []), ...(b.bookingItems ?? []).flatMap((i) => i.selectedDates ?? [])].map(String).filter((d) => DAY.test(d)));
    if (!days.size && b.bookingDate) days.add(BI.istDay(b.bookingDate));
    const region = regionOfDistrict(b.districtId);
    for (const d of days) {
      if (d < lf || d > lt) continue;
      const now = addDays(d, 364);
      bump(`${now}|*`);
      bump(`${now}|${region}`);
    }
  }
  return out;
};

// ── the grid with demand and levels ──────────────────────────────────────────

/**
 * The capacity grid with, per day: daysOut, window, auspicious; and per region and for all regions: level, expected, leads (count),
 * weighted (leads × chance), lastYear. → { from, to, today, regions, days, rates }
 */
export const intelGrid = async ({ from, to }) => {
  const s = await getIntelSettings();
  const today = istDayKey(new Date());
  const days = dayRange(from, to);
  if (!days.length) throw new IntelError(400, 'Choose a date range of up to 120 days.');
  const [grid, { rates }, resolver, leads, auspicious] = await Promise.all([
    capacityGrid({ from: days[0], to: days.at(-1), countTrials: s.countTrials }),
    currentRates(s),
    regionResolver(),
    openLeadsBetween(days[0], days.at(-1)),
    AuspiciousDay.find({ day: { $in: days } }).lean(),
  ]);
  const demand = new Map();
  const addDemand = (k, w) => {
    const d = demand.get(k) ?? { count: 0, weighted: 0 };
    d.count += 1;
    d.weighted += w;
    demand.set(k, d);
  };
  for (const lead of leads) {
    if (!BI.isDatedLead(lead)) continue;
    const day = BI.istDay(lead.enquiryDate);
    const w = BI.chanceOf(lead, rates);
    addDemand(`${day}|*`, w);
    addDemand(`${day}|${resolver.regionOfLead(lead)}`, w);
  }
  const lastYear = await lastYearCounts(days[0], days.at(-1), resolver.regionOfDistrict);
  const ausBy = new Map(auspicious.map((a) => [a.day, { name: a.name ?? '', note: a.note ?? '' }]));
  const decorate = (row, key) => {
    const d = demand.get(key) ?? { count: 0, weighted: 0 };
    const expected = BI.expectedOf(row.total.booked, d.weighted);
    return { ...row, leads: d.count, weighted: Math.round(d.weighted * 10) / 10, expected, lastYear: lastYear.get(key) ?? 0, level: BI.levelOf({ planned: row.total.planned, booked: row.total.booked, expected }, s) };
  };
  const out = grid.days.map((g) => {
    const daysOut = BI.daysBetween(today, g.day);
    return {
      ...g,
      daysOut,
      window: BI.windowOf(daysOut, s),
      auspicious: ausBy.get(g.day) ?? null,
      all: decorate(g.all, `${g.day}|*`),
      regions: g.regions.map((r) => decorate(r, `${g.day}|${r.regionId}`)),
    };
  });
  return { from: grid.from, to: grid.to, today, regions: grid.regions, days: out, rates };
};

/** The region of a place given as a region id, a district id or a pincode. */
const regionOfPlace = async ({ regionId, districtId, pincode }) => {
  if (mongoose.isValidObjectId(regionId)) return String(regionId);
  const resolver = await regionResolver();
  if (mongoose.isValidObjectId(districtId)) return resolver.regionOfDistrict(districtId);
  const pin = normalizePincode(pincode);
  if (isValidPincode(pin)) {
    const places = await placesForPincodes([pin], { hot: true });
    return resolver.regionOfDistrict(places.districtOf(pin));
  }
  return '';
};

const statusOf = (g, region) => {
  const row = region ? g.regions.find((r) => r.regionId === region) : null;
  const r = row ?? g.all;
  return {
    day: g.day, daysOut: g.daysOut, window: g.window, auspicious: g.auspicious, blocked: g.blocked, regionId: row ? region : '', regionName: row?.regionName ?? '',
    regionKnown: !!row, level: r.level, planned: r.total.planned, booked: r.total.booked, free: r.total.free, expected: r.expected, leads: r.leads,
  };
};

/**
 * The level of many dates at once (a page of lead cards): [items] = [{ key, day, regionId?, districtId?, pincode? }] → { key: status }.
 * A date with no free slots also gets the nearest dates within 3 days that have some in that region (alternatives).
 */
export const dayStatuses = async (items) => {
  const list = (Array.isArray(items) ? items : []).slice(0, 200).filter((i) => DAY.test(String(i?.day ?? '')));
  if (!list.length) return {};
  const regions = await Promise.all(list.map((i) => regionOfPlace(i)));
  const days = list.map((i) => i.day).sort();
  let from = addDays(days[0], -3);
  const to = addDays(days.at(-1), 3);
  if (dayRange(from, to).length >= MAX_GRID_DAYS) from = addDays(to, -(MAX_GRID_DAYS - 1));
  const grid = await intelGrid({ from, to });
  const byDay = new Map(grid.days.map((g) => [g.day, g]));
  const out = {};
  list.forEach((item, i) => {
    const g = byDay.get(item.day);
    if (!g) return;
    const st = statusOf(g, regions[i]);
    if (['full', 'overflow', 'last_slots'].includes(st.level)) {
      st.alternatives = [-1, 1, -2, 2, -3, 3]
        .map((n) => byDay.get(addDays(item.day, n)))
        .filter((x) => x && x.daysOut >= 0)
        .map((x) => statusOf(x, regions[i]))
        .filter((x) => x.free > 0 && !['full', 'overflow', 'closed'].includes(x.level))
        .map((x) => ({ day: x.day, level: x.level, free: x.free }));
    }
    out[String(item.key ?? item.day)] = st;
  });
  return out;
};

// ── a booking changed: date log, cancel time, freed slots ─────────────────────

const daysOfBooking = (b) => {
  const days = new Set([...(b?.selectedDates ?? []), ...(b?.bookingItems ?? []).flatMap((i) => i?.selectedDates ?? [])].map(String).filter((d) => DAY.test(d)));
  if (!days.size) {
    const d = BI.istDay(b?.serviceStart ?? b?.bookingDate);
    if (d) days.add(d);
  }
  return [...days].sort();
};

/**
 * After a booking was saved ([after]) or deleted ([after] null): log a change of its dates, stamp a cancellation, and record a
 * FreedSlot for every day-half it no longer holds (today or later). Never throws to the caller (wrap in safeIntel). → { freed }
 */
export const recordBookingChange = async ({ before, after = null, user = null, reason = '' }) => {
  if (!before?._id) return { freed: 0 };
  const today = istDayKey(new Date());
  const st = lc(after?.status);
  const was = lc(before.status);
  const beforeDays = daysOfBooking(before);
  const afterDays = after ? daysOfBooking(after) : [];
  const moved = !!after && beforeDays.join(',') !== afterDays.join(',');
  if (moved) {
    await Booking.collection.updateOne(
      { _id: before._id },
      { $push: { dateChanges: { fromDays: beforeDays, toDays: afterDays, at: new Date(), by: user?._id ?? null, byName: user?.name ?? '' } } },
    );
  }
  if (after && CANCELLED.includes(st) && !CANCELLED.includes(was)) {
    await Booking.collection.updateOne({ _id: before._id }, { $set: { cancelledAt: new Date(), ...(CANCEL_REASONS.includes(reason) ? { cancelReason: reason } : {}) } });
  }
  let freed = [];
  if (consumesSlot(before)) {
    const afterOn = !!after && consumesSlot(after);
    const placed = await placedUnitsOf([before, ...(afterOn ? [after] : [])]);
    const tally = (units) => {
      const m = new Map();
      for (const u of units ?? []) {
        for (const d of u.days) {
          const k = `${d.day}|${d.half}`;
          const e = m.get(k) ?? { n: 0, place: d.place, package: u.label ?? '' };
          e.n += 1;
          m.set(k, e);
        }
      }
      return m;
    };
    const had = tally(placed[0]?.units);
    const has = afterOn ? tally(placed[1]?.units) : new Map();
    const cause = !after ? 'deleted' : !afterOn ? (st === 'postponed' ? 'postponed' : CANCELLED.includes(st) ? 'cancelled' : 'other_status') : moved ? 'moved' : 'package_removed';
    for (const [k, e] of had) {
      const [day, half] = k.split('|');
      const gone = e.n - (has.get(k)?.n ?? 0);
      if (gone <= 0 || day < today) continue;
      for (let i = 0; i < gone; i += 1) {
        freed.push({
          bookingId: before._id, bookingNumber: String(before.bookingNumber ?? ''), day, half, regionId: e.place?.regionId ?? '', districtId: e.place?.districtId ?? '', pincode: e.place?.pincode ?? '',
          package: e.package, cause, freedAt: new Date(), leadDays: BI.daysBetween(today, day), by: user?._id ?? null, byName: user?.name ?? '',
        });
      }
    }
    if (freed.length) freed = await FreedSlot.insertMany(freed);
  }
  bumpCapacity();
  if (freed.length) {
    const s = await getIntelSettings();
    if (freed.some((f) => f.leadDays <= s.lateFreedDays)) setImmediate(() => sweepDeadSlots().catch((e) => console.error('[booking-intel] sweep after a freed slot failed:', e?.message ?? e)));
  }
  return { freed: freed.length };
};

/** A deleted booking gives its artists' slots back (its allocation rows stop holding them). */
export const releaseAllocationsOf = async (bookingId) => {
  if (!mongoose.isValidObjectId(bookingId)) return 0;
  const r = await ArtistAllocation.updateMany({ bookingId, active: true }, { $set: { active: false, releasedAt: new Date(), releasedReason: 'deleted' } });
  return r.modifiedCount ?? 0;
};

// ── the dead-slot sweep ─────────────────────────────────────────────────────

let sweeping = null;
let sweepAgain = false; // a change came in while a sweep was running: run once more after it
const fmtDay = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Keep DeadSlot current for the days ahead: add new ones, refresh open ones, close the filled, expire the past. One run at a time. */
export const sweepDeadSlots = async ({ now = new Date() } = {}) => {
  if (sweeping) {
    sweepAgain = true;
    return sweeping;
  }
  sweeping = (async () => {
    const s = await getIntelSettings();
    const stale = new Date(now.getTime() - 10 * 60_000);
    const lock = await BookingIntelSettings.findOneAndUpdate(
      { singleton: SINGLETON, $or: [{ sweepingSince: null }, { sweepingSince: { $lt: stale } }] },
      { $set: { sweepingSince: now } },
      { new: true },
    );
    if (!lock) return { skipped: true };
    try {
      const today = istDayKey(now);
      const horizon = Math.min(MAX_GRID_DAYS - 1, Math.max(s.teamSlotWithinDays, s.quietWithinDays, s.lateQuietWithinDays, s.lateFreedDays));
      const to = addDays(today, horizon);
      const grid = await capacityGrid({ from: today, to, countTrials: s.countTrials, fresh: true });
      const gridDays = new Map(grid.days.map((d) => [d.day, d]));
      const candidates = grid.days.flatMap((d) => BI.deadSlotCandidates(d, BI.daysBetween(today, d.day), s));
      const merged = new Set(grid.days.flatMap((d) => [...BI.teamSlotsInQuietRegions(d, BI.daysBetween(today, d.day), s)]));
      const freed = await FreedSlot.find({ day: { $gte: today, $lte: to }, leadDays: { $lte: s.lateFreedDays } }).lean();
      candidates.push(...BI.lateFreedCandidates(freed, gridDays, today, s));
      const keys = candidates.map((c) => c.key);
      const existing = await DeadSlot.find({ $or: [{ key: { $in: keys } }, { status: { $in: ['open', 'offered'] } }] }).lean();
      const byKey = new Map(existing.map((e) => [e.key, e]));
      const seen = new Set(keys);
      const ops = [];
      const fresh = [];
      for (const c of candidates) {
        const set = {
          kind: c.kind, day: c.day, half: c.half, regionId: c.regionId, regionName: c.regionName, teamId: c.teamId, teamName: c.teamName, free: c.free, planned: c.planned, window: c.window,
          hot: !!c.hot, lastSeenAt: now, ...(c.freedSlotId ? { freedSlotId: c.freedSlotId } : {}), ...(c.bookingId ? { fromBookingId: c.bookingId } : {}),
        };
        const e = byKey.get(c.key);
        if (!e) {
          ops.push({ insertOne: { document: { key: c.key, ...set, status: 'open', firstSeenAt: now, notes: [] } } });
          fresh.push(c);
        } else if (e.status === 'filled' || e.status === 'merged') {
          ops.push({ updateOne: { filter: { _id: e._id }, update: { $set: { ...set, status: 'open', closedAt: null }, $push: { notes: { at: now, action: 'reopened', text: 'Free again' } } } } });
        } else if (['open', 'offered'].includes(e.status)) {
          ops.push({ updateOne: { filter: { _id: e._id }, update: { $set: set } } });
        }
      }
      let closed = 0;
      let expired = 0;
      for (const e of existing) {
        if (!['open', 'offered'].includes(e.status) || seen.has(e.key)) continue;
        if (e.day < today) {
          ops.push({ updateOne: { filter: { _id: e._id }, update: { $set: { status: 'expired', closedAt: now } } } });
          expired += 1;
        } else if (merged.has(e.key)) {
          ops.push({ updateOne: { filter: { _id: e._id }, update: { $set: { status: 'merged', closedAt: now } } } });
        } else {
          ops.push({ updateOne: { filter: { _id: e._id }, update: { $set: { status: 'filled', closedAt: now } } } });
          closed += 1;
        }
      }
      if (ops.length) await DeadSlot.bulkWrite(ops, { ordered: false });
      if (s.alertsOn && fresh.length) await alertNew(fresh, today);
      return { found: candidates.length, new: fresh.length, closed, expired };
    } finally {
      await BookingIntelSettings.updateOne({ singleton: SINGLETON }, { $set: { sweptAt: new Date(), sweepingSince: null } });
      settingsCache = { at: 0, doc: null };
    }
  })().finally(() => {
    sweeping = null;
    if (sweepAgain) {
      sweepAgain = false;
      setImmediate(() => sweepDeadSlots().catch((e) => console.error('[booking-intel] follow-up sweep failed:', e?.message ?? e)));
    }
  });
  return sweeping;
};

/** One notification per new slot freed late (sales, CRM, Artist Head) and per new quiet day (marketing, sales and CRM managers). */
const alertNew = async (fresh, today) => {
  const late = fresh.filter((c) => c.kind === 'late_freed');
  const quiet = fresh.filter((c) => c.kind === 'quiet_day');
  if (late.length) {
    const ids = await getUserIdsByRoles([...ROLES.sales, ...ROLES.crm, ...ROLES.artistHead]);
    for (const c of late) {
      const waiting = await Lead.countDocuments({ 'waitlist.day': c.day, status: { $in: BI.OPEN_LEAD_STATUSES } });
      await notify({
        recipients: ids, type: NOTIFICATION_TYPES.SLOT_FREED, title: `A slot opened on ${fmtDay(c.day)} (${c.half})`,
        body: `${c.regionName || 'Region not known'} · ${BI.daysBetween(today, c.day)} days to go${waiting ? ` · ${waiting} waitlisted lead${waiting === 1 ? '' : 's'}` : ''}. Offer it from Booking Intelligence.`,
        link: '/booking-intel?tab=slots', forDate: new Date(`${c.day}T00:00:00+05:30`), dedupe: true,
      });
    }
  }
  if (quiet.length) {
    const ids = await getUserIdsByRoles([...ROLES.marketing, ...ROLES.managers]);
    for (const c of quiet) {
      await notify({
        recipients: ids, type: NOTIFICATION_TYPES.QUIET_DAY, title: `Quiet day: ${fmtDay(c.day)}${c.regionName ? ` in ${c.regionName}` : ''}`,
        body: `${c.free} of ${c.planned} artist slots free, ${BI.daysBetween(today, c.day)} days out. Plan an offer, a campaign or leave on this day.`,
        link: '/booking-intel?tab=calendar', forDate: new Date(`${c.day}T00:00:00+05:30`), dedupe: true,
      });
    }
  }
};

/** Run the sweep when the last one is older than 5 minutes (the worklists call this when opened). */
const maybeSweep = async () => {
  settingsCache = { at: 0, doc: null };
  const doc = await settingsDoc();
  const sweptAt = doc?.sweptAt ? new Date(doc.sweptAt) : null;
  // recent enough — unless a slot was freed or a booking made / changed since (the list must show it at once)
  if (
    sweptAt &&
    Date.now() - sweptAt.getTime() < 5 * 60_000 &&
    !(await FreedSlot.exists({ createdAt: { $gt: sweptAt } })) &&
    !(await Booking.exists({ updatedAt: { $gt: sweptAt } }))
  ) {
    return;
  }
  if (sweeping) await sweeping;
  await sweepDeadSlots();
};

const KIND_ORDER = { late_freed: 0, quiet_day: 1, team_slot: 2 };
/** The dead slots worklist. [status]: 'active' (open + offered, the default) | one status | 'all'. */
export const listDeadSlots = async ({ user = null, status = 'active', kind = '', regionId = '', from = '', to = '', withLeads = true } = {}) => {
  await maybeSweep();
  const today = istDayKey(new Date());
  const q = {};
  if (status === 'active') q.status = { $in: ['open', 'offered'] };
  else if (BI.DEAD_STATUSES.includes(status)) q.status = status;
  if (BI.DEAD_KINDS.includes(kind)) q.kind = kind;
  if (regionId) q.regionId = String(regionId);
  q.day = { $gte: DAY.test(from) ? from : status === 'active' ? today : addDays(today, -60), ...(DAY.test(to) ? { $lte: to } : {}) };
  const rows = await DeadSlot.find(q).sort({ day: 1 }).limit(500).lean();
  rows.sort((a, b) => a.day.localeCompare(b.day) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.half.localeCompare(b.half));
  const days = [...new Set(rows.map((r) => r.day))];
  const waits = days.length ? await Lead.find({ 'waitlist.day': { $in: days }, status: { $in: BI.OPEN_LEAD_STATUSES } }).select('waitlist').lean() : [];
  const waitBy = new Map();
  for (const l of waits) for (const w of l.waitlist ?? []) if (days.includes(w.day)) waitBy.set(`${w.day}|${w.regionId || ''}`, (waitBy.get(`${w.day}|${w.regionId || ''}`) ?? 0) + 1);
  const doc = await settingsDoc();
  const counts = { late_freed: 0, quiet_day: 0, team_slot: 0 };
  const items = rows.map((r) => {
    if (['open', 'offered'].includes(r.status)) counts[r.kind] += 1;
    return {
      id: idOf(r), kind: r.kind, day: r.day, half: r.half, daysOut: BI.daysBetween(today, r.day), window: r.window, hot: !!r.hot, regionId: r.regionId, regionName: r.regionName, teamId: r.teamId, teamName: r.teamName,
      free: r.free, planned: r.planned, status: r.status, firstSeenAt: r.firstSeenAt, closedAt: r.closedAt, waitlisted: waitBy.get(`${r.day}|${r.regionId}`) ?? 0,
      notes: (r.notes ?? []).slice(-5).map((n) => ({ at: n.at, byName: n.byName, action: n.action, text: n.text })),
    };
  });
  // what each open slot stands for in money, and the leads who could fill it (names and numbers only for those who act on them)
  const value = await slotValue();
  const active = items.filter((i) => ['open', 'offered'].includes(i.status));
  const pool = withLeads && active.length ? await leadPool(active[0].day, active.at(-1).day, user) : [];
  const showPeople = mayActOnBookingIntel(user);
  let atRiskTotal = 0;
  for (const it of items) {
    const live = ['open', 'offered'].includes(it.status);
    it.atRisk = live ? BI.atRiskOf(it, value.value) : 0;
    atRiskTotal += it.atRisk;
    const matched = live && withLeads ? BI.matchLeadsToSlot(it, pool) : [];
    it.leadCount = matched.length;
    it.anyRegion = !it.regionId;
    it.leads = showPeople ? matched.slice(0, 5).map(leadOut) : [];
  }
  const regions = [...new Map(items.map((i) => [i.regionId || '', i.regionName || ''])).entries()].map(([id, name]) => ({ id, name }));
  return { sweptAt: doc?.sweptAt ?? null, counts, items, slotValue: value, atRiskTotal, regions };
};

// ── what one slot is worth, and the leads who could fill one ─────────────────

let valueCache = { at: 0, value: null };
/** The average value of one work over the bookings made in the last 180 days (utils averageWorkValue); cached 6 hours. */
export const slotValue = async () => {
  if (valueCache.value && Date.now() - valueCache.at < 6 * 3600_000) return valueCache.value;
  const since = new Date(Date.now() - 180 * 86_400_000);
  const rows = await Booking.find({ createdAt: { $gte: since }, status: { $nin: ['cancelled', 'canceled', 'rejected', 'draft', 'lost', 'postponed'] } })
    .select('totalPrice discountAmount selectedDates bookingItems.selectedDates')
    .lean();
  const value = BI.averageWorkValue(rows);
  valueCache = { at: Date.now(), value };
  return value;
};

/** The open dated leads whose event falls between [fromDay] − 3 and [toDay] + 3 days (a sales executive: only her own). */
const leadPool = async (fromDay, toDay, user) => {
  const [leads, resolver, s] = await Promise.all([
    openLeadsBetween(addDays(fromDay, -3), addDays(toDay, 3), ownLeadsOnly(user) ? { assignedTo: user._id } : {}),
    regionResolver(),
    getIntelSettings(),
  ]);
  const now = new Date();
  return leads.filter(BI.isDatedLead).map((l) => ({
    id: idOf(l),
    name: l.name ?? '',
    phone: l.phone ?? '',
    whatsapp: l.whatsapp || l.phone || '',
    priority: l.priority ?? '',
    day: BI.istDay(l.enquiryDate),
    regionId: resolver.regionOfLead(l),
    offerable: BI.offerable(l, now, s),
    lastOfferedAt: l.intelLastOfferedAt ?? null,
  }));
};
const leadOut = (l) => ({
  leadId: l.id, name: l.name, phone: l.phone, whatsapp: l.whatsapp, priority: l.priority, day: l.day, daysAway: l.daysAway, offerable: l.offerable, lastOfferedAt: l.lastOfferedAt,
});

/** Act on a dead slot: offered (someone is working it), filler (a trial / shoot / training put in it), a note, or reopen. */
export const actOnDeadSlot = async (id, { action, note = '' } = {}, user) => {
  if (!mongoose.isValidObjectId(id)) throw new IntelError(400, 'Choose a dead slot.');
  if (!['offered', 'filler', 'note', 'reopened'].includes(action)) throw new IntelError(400, 'Choose what was done: offered, filler work or a note.');
  const text = String(note ?? '').trim().slice(0, 500);
  if (action === 'note' && !text) throw new IntelError(400, 'Write the note.');
  const slot = await DeadSlot.findById(id);
  if (!slot) throw new IntelError(404, 'That dead slot is gone.');
  if (['filled', 'expired'].includes(slot.status) && action !== 'note') throw new IntelError(409, slot.status === 'filled' ? 'This slot is already booked.' : 'This day has passed.');
  if (action === 'offered' && slot.status === 'open') slot.status = 'offered';
  if (action === 'filler') {
    slot.status = 'filler';
    slot.closedAt = new Date();
  }
  if (action === 'reopened') {
    slot.status = 'open';
    slot.closedAt = null;
  }
  slot.notes.push({ at: new Date(), by: user?._id ?? null, byName: user?.name ?? '', action, text });
  await slot.save();
  return { id: idOf(slot), status: slot.status };
};

/** The same action on many dead slots (at most 200). Slots that can't take it (already booked, day passed) are skipped and named. */
export const actOnDeadSlots = async (ids, { action, note = '' } = {}, user) => {
  if (!['offered', 'filler', 'note'].includes(action)) throw new IntelError(400, 'Choose what was done: offered, filler work or a note.');
  if (action !== 'offered' && !String(note ?? '').trim()) throw new IntelError(400, action === 'filler' ? 'Say what fills them.' : 'Write the note.');
  const list = [...new Set((Array.isArray(ids) ? ids : []).map(String))].slice(0, 200);
  if (!list.length) throw new IntelError(400, 'Choose the dead slots.');
  let done = 0;
  const skipped = [];
  for (const id of list) {
    try {
      await actOnDeadSlot(id, { action, note }, user);
      done += 1;
    } catch (e) {
      if (!(e instanceof IntelError)) throw e;
      skipped.push({ id, reason: e.message });
    }
  }
  return { done, skipped };
};

// ── the "Leads for open dates" worklist ───────────────────────────────────────

/**
 * Open dated leads whose date still has free slots in their region, in working order (utils/bookingIntel.js leadRankKey). A sales
 * executive sees only her own leads. [includeFull] also lists leads on full dates (to put them on the waitlist / offer alternatives).
 */
export const openDateLeads = async ({ user, from = '', to = '', regionId = '', includeFull = false, limit = 200 } = {}) => {
  const s = await getIntelSettings();
  const today = istDayKey(new Date());
  const f = DAY.test(from) && from >= today ? from : today;
  const t = DAY.test(to) && to >= f ? to : addDays(f, s.watchDays);
  const days = dayRange(f, t);
  const [grid, resolver, deadLate] = await Promise.all([
    intelGrid({ from: days[0], to: days.at(-1) }),
    regionResolver(),
    DeadSlot.find({ kind: 'late_freed', status: { $in: ['open', 'offered'] }, day: { $gte: days[0], $lte: days.at(-1) } }).select('day regionId').lean(),
  ]);
  const leads = await openLeadsBetween(days[0], days.at(-1), ownLeadsOnly(user) ? { assignedTo: user._id } : {});
  const byDay = new Map(grid.days.map((g) => [g.day, g]));
  const lateBy = new Set(deadLate.map((d) => `${d.day}|${d.regionId || ''}`));
  const now = new Date();
  const rows = [];
  for (const lead of leads) {
    if (!BI.isDatedLead(lead)) continue;
    const day = BI.istDay(lead.enquiryDate);
    const g = byDay.get(day);
    if (!g) continue;
    const region = resolver.regionOfLead(lead);
    if (regionId && region !== (String(regionId) === 'none' ? '' : String(regionId))) continue; // 'none' = leads with no region
    const st = statusOf(g, region);
    if (!includeFull && (st.free <= 0 || ['full', 'overflow', 'closed'].includes(st.level))) continue;
    const lastTouchAt = lead.intelLastOfferedAt ?? lead.firstContactAt ?? lead.leadDate ?? lead.createdAt;
    const lateFreed = lateBy.has(`${day}|${region}`) || lateBy.has(`${day}|`);
    rows.push({
      lead, day, st, region, lateFreed,
      key: BI.leadRankKey({ daysOut: st.daysOut, level: st.level, lateFreed, priority: lead.priority, lastTouchAt }, s),
    });
  }
  rows.sort((a, b) => BI.compareKeys(a.key, b.key));
  const picked = rows.slice(0, Math.min(500, Math.max(1, Number(limit) || 200)));
  const ownerIds = [...new Set(picked.map((r) => idOf(r.lead.assignedTo)).filter((x) => mongoose.isValidObjectId(x)))];
  const owners = new Map((ownerIds.length ? await User.find({ _id: { $in: ownerIds } }).select('name').lean() : []).map((u) => [idOf(u), u.name ?? '']));
  return {
    total: rows.length,
    items: picked.map(({ lead, day, st, region, lateFreed }) => ({
      leadId: idOf(lead), name: lead.name ?? '', phone: lead.phone ?? '', whatsapp: lead.whatsapp || lead.phone || '', priority: lead.priority ?? '', status: lead.status ?? '',
      day, daysOut: st.daysOut, window: st.window, level: st.level, free: st.free, planned: st.planned, auspicious: st.auspicious?.name ?? '',
      regionId: region, regionName: st.regionName || resolver.regionName(region), regionKnown: st.regionKnown, lateFreed,
      assignedToName: owners.get(idOf(lead.assignedTo)) ?? '', lastOfferedAt: lead.intelLastOfferedAt ?? null, offerCount: lead.intelOfferCount ?? 0,
      offerable: BI.offerable(lead, now, s), waitlisted: (lead.waitlist ?? []).map((w) => w.day),
    })),
  };
};

const loadOwnLead = async (leadId, user) => {
  if (!mongoose.isValidObjectId(leadId)) throw new IntelError(400, 'Choose a lead.');
  const lead = await Lead.findById(leadId);
  if (!lead) throw new IntelError(404, 'That lead is gone.');
  if (ownLeadsOnly(user) && idOf(lead.assignedTo) !== idOf(user?._id)) throw new IntelError(403, 'You can only work your own leads.');
  return lead;
};

/** Sales offered her an open date (by call / WhatsApp, by hand): not offered again for offerCooldownDays. */
export const markLeadOffered = async (leadId, { deadSlotId = '', channel = '' } = {}, user) => {
  const lead = await loadOwnLead(leadId, user);
  const at = new Date();
  await Lead.collection.updateOne({ _id: lead._id }, { $set: { intelLastOfferedAt: at }, $inc: { intelOfferCount: 1 } });
  if (deadSlotId && mongoose.isValidObjectId(deadSlotId)) {
    await actOnDeadSlot(deadSlotId, { action: 'offered', note: `Offered to ${lead.name ?? 'a lead'}${channel ? ` by ${channel}` : ''}` }, user).catch(() => {});
  }
  return { leadId: idOf(lead), lastOfferedAt: at, offerCount: (lead.intelOfferCount ?? 0) + 1 };
};

/** Put a lead on the waitlist for [day] (its date was full), or take her off. */
export const setWaitlist = async (leadId, { day, on = true } = {}, user) => {
  if (!DAY.test(String(day ?? ''))) throw new IntelError(400, 'Choose the date she is waiting for.');
  const lead = await loadOwnLead(leadId, user);
  const resolver = await regionResolver();
  const list = (lead.waitlist ?? []).filter((w) => w.day !== day);
  if (on) list.push({ day, regionId: resolver.regionOfLead(lead), at: new Date(), by: user?._id ?? null });
  await Lead.collection.updateOne({ _id: lead._id }, { $set: { waitlist: list.map((w) => ({ day: w.day, regionId: w.regionId ?? '', at: w.at ?? new Date(), by: w.by ?? null })) } });
  return { leadId: idOf(lead), waitlist: list.map((w) => w.day).sort() };
};

// ── the shadow report: today's studio-wide count against the team count ───────

/** Per day: the old count (one per booking on its first date, against the 3 + 3 default or the day's HR override) and the new one. */
export const shadowReport = async ({ from, to }) => {
  const days = dayRange(from, to);
  if (!days.length) throw new IntelError(400, 'Choose a date range of up to 120 days.');
  const s = await getIntelSettings();
  const win = dayWindow(dayKey(`${days[0]}T00:00:00+05:30`), dayKey(`${addDays(days.at(-1), 1)}T00:00:00+05:30`));
  const [grid, def, dated, blocked, old] = await Promise.all([
    capacityGrid({ from: days[0], to: days.at(-1), countTrials: s.countTrials }),
    SlotCapacity.findOne({ date: null }).lean(),
    SlotCapacity.find({ date: { $ne: null, ...win } }).lean(),
    BlockedDate.find({ active: { $ne: false }, date: win }).select('date').lean(),
    Booking.find({ bookingDate: win }).select('bookingDate status').lean(),
  ]);
  const key = (d) => dayKey(d).toISOString().slice(0, 10);
  const capOf = new Map(dated.map((c) => [key(c.date), (Number(c.morning) || 0) + (Number(c.evening) || 0)]));
  const blockedSet = new Set(blocked.map((b) => key(b.date)));
  const oldBooked = new Map();
  for (const b of old) if (consumesSlot(b)) oldBooked.set(key(b.bookingDate), (oldBooked.get(key(b.bookingDate)) ?? 0) + 1);
  const defaultCap = (Number(def?.morning ?? 3) || 0) + (Number(def?.evening ?? 3) || 0);
  const rows = grid.days.map((g) => {
    const oldPlanned = blockedSet.has(g.day) ? 0 : capOf.get(g.day) ?? defaultCap;
    const oldB = oldBooked.get(g.day) ?? 0;
    const oldFree = Math.max(0, oldPlanned - oldB);
    return { day: g.day, old: { planned: oldPlanned, booked: oldB, free: oldFree }, new: { planned: g.all.total.planned, booked: g.all.total.booked, free: g.all.total.free }, differs: oldFree !== g.all.total.free };
  });
  return { from: grid.from, to: grid.to, differing: rows.filter((r) => r.differs).length, rows };
};

// ── auspicious days ─────────────────────────────────────────────────────────

export const listAuspicious = async ({ from = '', to = '' } = {}) => {
  const q = {};
  if (DAY.test(from) || DAY.test(to)) q.day = { ...(DAY.test(from) ? { $gte: from } : {}), ...(DAY.test(to) ? { $lte: to } : {}) };
  return (await AuspiciousDay.find(q).sort({ day: 1 }).limit(1000).lean()).map((a) => ({ id: idOf(a), day: a.day, name: a.name ?? '', note: a.note ?? '' }));
};
export const saveAuspicious = async ({ day, name = '', note = '' } = {}, user) => {
  if (!DAY.test(String(day ?? ''))) throw new IntelError(400, 'Choose the date.');
  const doc = await AuspiciousDay.findOneAndUpdate(
    { day },
    { $set: { name: String(name).trim().slice(0, 120), note: String(note).trim().slice(0, 300) }, $setOnInsert: { createdBy: user?._id ?? null } },
    { upsert: true, new: true },
  ).lean();
  return { id: idOf(doc), day: doc.day, name: doc.name, note: doc.note };
};
export const removeAuspicious = async (day) => {
  if (!DAY.test(String(day ?? ''))) throw new IntelError(400, 'Choose the date.');
  const r = await AuspiciousDay.deleteOne({ day });
  return { removed: r.deletedCount ?? 0 };
};

// ── the timer ───────────────────────────────────────────────────────────────

let timer = null;
/**
 * Sweep every 30 minutes (first after 2 minutes) — only when BOOKING_INTEL_SWEEP=on (set it on the live server). Opt-in, so a developer's
 * machine pointed at live data never writes on its own; the worklists still sweep whenever someone opens them.
 */
export const startBookingIntelSweep = () => {
  if (timer || String(process.env.BOOKING_INTEL_SWEEP ?? '').toLowerCase() !== 'on') return;
  const tick = () => sweepDeadSlots().catch((e) => console.error('[booking-intel] sweep failed:', e?.message ?? e));
  setTimeout(tick, 2 * 60_000).unref?.();
  timer = setInterval(tick, 30 * 60_000);
  timer.unref?.();
};

// ── the calendar's works: every package on every day, for the Calendar's filters ──

/** At most this many days of works in one call (the calendar asks for its days and the same number before, for "vs before"). */
export const MAX_WORKS_DAYS = 250;
const WORK_FIELDS =
  'bookingNumber customerName phone status selectedDates bookingDate serviceStart serviceEnd eventSlot service pincode address district region districtId regionId mapUrl dateMaps bookingItems assignedStaff salesPersonId influencerWork origin totalPrice discountAmount advanceAmount collectedAmount advanceStatus culture internalRemarks createdAt';
const isDriver = (s) => /driver/i.test(String(s?.roleType ?? '')) || /driver/i.test(String(s?.role ?? ''));
const leadOfStaff = (staff) =>
  (staff ?? []).find((s) => String(s?.roleType ?? '').toLowerCase() === 'lead' && idOf(s.employeeId)) ?? (staff ?? []).find((s) => !isDriver(s) && idOf(s.employeeId)) ?? null;

/**
 * The works on [from]..[to] (IST days, both in, at most MAX_WORKS_DAYS): one row per package per day — rejected bookings left out,
 * cancelled and postponed kept (the calendar counts them). Each row: { id, bookingId, bookingNumber, client, day, half, eventType,
 * status, regionId, districtId, teamId, artistIds, artists, unassigned, influencer, website, repeat, salesPersonId, culture, amount,
 * advance, advanceVerified, owed }. A login that may only look (HR, leadership) gets the client's initials, never the name.
 * Also: the teams (with their people, for the Artist menu), the districts and the salespeople named on the rows.
 */
export const intelWorks = async ({ user, from, to } = {}) => {
  const days = [];
  if (DAY.test(String(from)) && DAY.test(String(to)) && to >= from) {
    for (let d = from; d <= to && days.length < MAX_WORKS_DAYS; d = addDays(d, 1)) days.push(d);
  }
  if (!days.length) throw new IntelError(400, 'Pick the dates to show (from and to, YYYY-MM-DD).');
  const inRange = new Set(days);
  const bookings = await Booking.find({
    status: { $nin: ['rejected', 'draft'] },
    $or: [{ selectedDates: { $in: days } }, { 'bookingItems.selectedDates': { $in: days } }, { serviceStart: { $gte: istStart(days[0]), $lte: istEnd(days.at(-1)) } }],
  })
    .select(WORK_FIELDS)
    .lean();
  const phones = [...new Set(bookings.map((b) => BI.phoneKey(b.phone)).filter(Boolean))];
  const [placed, teams, earlier] = await Promise.all([
    placedUnitsOf(bookings),
    loadTeams(),
    phones.length
      ? Booking.find({ phone: { $in: [...phones.flatMap(BI.phoneVariants), ...new Set(bookings.map((b) => b.phone).filter(Boolean))] }, status: { $nin: ['rejected', 'draft'] } })
          .select('phone createdAt')
          .lean()
      : [],
  ]);
  const earliest = new Map();
  for (const e of earlier) {
    const k = BI.phoneKey(e.phone);
    const at = new Date(e.createdAt ?? 0).getTime();
    if (k && (!earliest.has(k) || at < earliest.get(k))) earliest.set(k, at);
  }
  const teamOf = new Map();
  for (const t of teams) for (const id of [t.lead?.id, ...(t.assistants ?? []).map((a) => a.id)].filter(Boolean)) if (!teamOf.has(id)) teamOf.set(id, t);
  const showNames = mayActOnBookingIntel(user);

  const works = [];
  for (const { booking: b, units } of placed) {
    const net = Math.max(0, (Number(b.totalPrice) || 0) - (Number(b.discountAmount) || 0));
    const advance = Number(b.advanceAmount) || 0;
    const owed = Math.max(0, net - advance - (Number(b.collectedAmount) || 0));
    const common = {
      bookingId: idOf(b._id),
      bookingNumber: String(b.bookingNumber ?? ''),
      client: showNames ? String(b.customerName ?? '') : BI.initialsOf(b.customerName),
      influencer: BI.isInfluencerBooking(b),
      website: b.origin === 'public',
      repeat: BI.isRepeatBooking(b, earliest),
      salesPersonId: idOf(b.salesPersonId),
      culture: String(b.culture ?? '').trim(),
      amount: net,
      advance,
      advanceVerified: String(b.advanceStatus ?? '').toLowerCase() === 'verified',
      owed,
    };
    for (const u of units) {
      const people = (u.staff ?? []).filter((s) => !isDriver(s));
      const lead = leadOfStaff(u.staff);
      const team = lead ? teamOf.get(idOf(lead.employeeId)) ?? null : null;
      for (const d of u.days) {
        if (!inRange.has(d.day)) continue;
        works.push({
          id: `${common.bookingId}|${u.unitKey}|${d.day}`,
          ...common,
          day: d.day,
          half: d.half,
          eventType: String(u.label ?? '').trim(),
          status: BI.workStatusOf(b, u.itemIndex),
          regionId: idOf(d.place?.regionId) || team?.regionId || '',
          districtId: idOf(d.place?.districtId),
          teamId: team?.id ?? '',
          artistIds: people.map((s) => idOf(s.employeeId)).filter(Boolean),
          artists: people.map((s) => String(s.artistName ?? '').trim()).filter(Boolean),
          unassigned: !people.some((s) => String(s.artistName ?? '').trim()),
        });
      }
    }
  }
  works.sort((a, b) => (a.day === b.day ? (a.half === b.half ? a.client.localeCompare(b.client) : a.half === 'morning' ? -1 : 1) : a.day < b.day ? -1 : 1));

  const districtIds = [...new Set(works.map((w) => w.districtId).filter((x) => mongoose.isValidObjectId(x)))];
  const salesIds = [...new Set(works.map((w) => w.salesPersonId).filter((x) => mongoose.isValidObjectId(x)))];
  const [districts, sales] = await Promise.all([
    districtIds.length ? District.find({ _id: { $in: districtIds } }).select('name region').lean() : [],
    salesIds.length ? Employee.find({ _id: { $in: salesIds } }).select('name').lean() : [],
  ]);
  return {
    from: days[0],
    to: days.at(-1),
    works,
    teams: teams.map((t) => ({
      id: t.id,
      name: t.name,
      regionId: t.regionId || '',
      people: [t.lead, ...(t.assistants ?? [])].filter((p) => p?.id).map((p) => ({ id: p.id, name: p.name ?? '' })),
    })),
    districts: districts.map((d) => ({ id: idOf(d), name: d.name ?? '', regionId: idOf(d.region) })).sort((a, b) => a.name.localeCompare(b.name)),
    salespeople: sales.map((e) => ({ id: idOf(e), name: e.name ?? '' })).sort((a, b) => a.name.localeCompare(b.name)),
  };
};

// ── the Today board, Results and the data check ──────────────────────────────

/** This month's dead slots so far by what became of them (Results' sums for the month). */
const monthSoFar = async (today) => {
  const first = `${today.slice(0, 8)}01`;
  const slots = await DeadSlot.find({ day: { $gte: first, $lte: today }, status: { $ne: 'merged' } }).select('day status free').lean();
  const rows = BI.resultsByWeek(slots, today);
  const sum = (k) => rows.reduce((n, r) => n + r[k], 0);
  const settled = sum('filled') + sum('filler') + sum('expired');
  return { from: first, found: sum('found'), filled: sum('filled'), filler: sum('filler'), expired: sum('expired'), fillRate: settled ? Math.round(((sum('filled') + sum('filler')) / settled) * 100) / 100 : null };
};

/**
 * What to do now, in order (the Sales guide's routine): slots freed late; quiet days and empty slots in the next 7 days, each with the
 * leads who could fill it; Hot leads on last-slot dates (close with the advance today); waitlisted leads whose date has a slot again.
 * Plus the money at risk (next 7 and 30 days) and this month's results so far.
 */
export const todayBoard = async ({ user = null } = {}) => {
  const s = await getIntelSettings();
  const today = istDayKey(new Date());
  const acts = mayActOnBookingIntel(user);
  const [slots, leads, month] = await Promise.all([
    listDeadSlots({ user, status: 'active', to: addDays(today, s.actDays) }),
    acts ? openDateLeads({ user, to: addDays(today, s.actDays), includeFull: true, limit: 500 }) : { items: [], total: 0 },
    monthSoFar(today),
  ]);
  const week = addDays(today, 6);
  const lateFreed = slots.items.filter((i) => i.kind === 'late_freed');
  const soon = slots.items.filter((i) => i.kind !== 'late_freed' && i.day <= week);
  const sumRisk = (list) => list.reduce((n, i) => n + (i.atRisk || 0), 0);
  return {
    today,
    slotValue: slots.slotValue,
    atRisk: { next7: sumRisk(slots.items.filter((i) => i.day <= week)), next30: slots.atRiskTotal },
    openSlots: slots.items.length,
    lateFreed,
    soon,
    hotLastSlots: leads.items.filter((l) => l.priority === 'Hot' && l.level === 'last_slots').slice(0, 12),
    waitlistReady: leads.items.filter((l) => (l.waitlisted ?? []).includes(l.day) && l.free > 0).slice(0, 12),
    month,
  };
};

/**
 * Results: the dead slots of the last [weeks] weeks (this one included), week by week: found, filled, filler work, expired, still open,
 * the fill rate; the totals; the money still at risk ahead; and who made the most offers.
 */
export const intelResults = async ({ weeks = 8 } = {}) => {
  const n = Math.min(26, Math.max(1, Math.round(Number(weeks) || 8)));
  const today = istDayKey(new Date());
  const thisWeek = BI.weekStartOf(today);
  const from = addDays(thisWeek, -7 * (n - 1));
  const [slots, value, ahead] = await Promise.all([
    DeadSlot.find({ day: { $gte: from, $lte: addDays(thisWeek, 6) } }).select('day status free kind notes').lean(),
    slotValue(),
    DeadSlot.find({ day: { $gte: today }, status: { $in: ['open', 'offered'] } }).select('free').lean(),
  ]);
  const byWeek = new Map(BI.resultsByWeek(slots, today).map((r) => [r.week, r]));
  const rows = [];
  for (let w = from; w <= thisWeek; w = addDays(w, 7)) rows.push(byWeek.get(w) ?? { week: w, found: 0, filled: 0, filler: 0, expired: 0, open: 0, freeSlots: 0, fillRate: null });
  const sum = (k) => rows.reduce((acc, r) => acc + r[k], 0);
  const settled = sum('filled') + sum('filler') + sum('expired');
  const offers = new Map();
  for (const sl of slots) for (const note of sl.notes ?? []) if (note.action === 'offered' && note.byName) offers.set(note.byName, (offers.get(note.byName) ?? 0) + 1);
  return {
    from,
    to: addDays(thisWeek, 6),
    weeks: rows,
    totals: { found: sum('found'), filled: sum('filled'), filler: sum('filler'), expired: sum('expired'), open: sum('open'), fillRate: settled ? Math.round(((sum('filled') + sum('filler')) / settled) * 100) / 100 : null },
    slotValue: value,
    atRiskAhead: ahead.reduce((acc, sl) => acc + BI.atRiskOf(sl, value.value), 0),
    topOfferers: [...offers.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 5),
  };
};

let healthCache = { at: 0, value: null };
/**
 * What makes the numbers wrong: artist teams with no region (their slots can't meet the bookings of any region, so days look emptier
 * than they are) and regions with booked works in the next 30 days but no team at all. Cached 5 minutes.
 */
export const intelHealth = async () => {
  if (healthCache.value && Date.now() - healthCache.at < 5 * 60_000) return healthCache.value;
  const today = istDayKey(new Date());
  const [teams, grid] = await Promise.all([loadTeams(), capacityGrid({ from: today, to: addDays(today, 29) })]);
  const orphan = new Map();
  for (const d of grid.days) for (const r of d.regions) if (r.total.planned === 0 && r.total.booked > 0) orphan.set(r.regionId, (orphan.get(r.regionId) ?? 0) + r.total.booked);
  const names = new Map(grid.regions.map((r) => [r.id, r.name]));
  const value = {
    teams: teams.length,
    teamsNoRegion: teams.filter((t) => !t.regionId).map((t) => ({ id: t.id, name: t.name })),
    regionsWithoutTeams: [...orphan.entries()].map(([id, works]) => ({ id, name: id ? names.get(id) || 'Region' : 'Region not known', works })).sort((a, b) => b.works - a.works),
  };
  healthCache = { at: Date.now(), value };
  return value;
};
