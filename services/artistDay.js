import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import ArtistDayRoute from '../models/ArtistDayRoute.js';
import { planArtistLegs, artistDaySignature, inTimeOrder } from '../utils/artistDay.js';
import { artistsOf } from '../utils/workArtists.js';
import { resolveWorkPlace, routeLeg, distanceConfigured, headquarters } from '../utils/distance.js';
import { istStart, istEnd } from '../utils/istDate.js';
import { DEAD_STATUSES } from './dayTrip.js';
import { workArtistFilter, workRangeFilter } from '../utils/galleryWorks.js';
import { workOnArtistDay } from '../utils/myWorks.js';

// A plan that couldn't measure a leg is retried, but not on every single read.
const RETRY_AFTER_MS = 10 * 60 * 1000;

export const ARTIST_WORK_FIELDS =
  'bookingNumber customerName service eventSlot status address pincode mapUrl dateMaps ' +
  'serviceStart serviceEnd travelDistanceKm bookingItems.travelDistanceKm assignedStaff bookingItems.assignedStaff';

const mapValue = (m, key) => (!m ? '' : typeof m.get === 'function' ? m.get(key) || '' : m[key] || '');

/// True when the artist (lead or assistant — never the driver) is on the booking,
/// at the booking level or on any of its per-package items.
export const isArtistOn = (booking, employeeId) =>
  artistsOf(booking).some((a) => a.employeeId === String(employeeId));

/// The artist's works for one IST calendar day, earliest first, without cancelled ones.
/// A work counts on the day it STARTS (a multi-date booking appears on its first day —
/// the same rule the driver's day uses).
export const loadArtistDayWorks = async (employeeId, dayKey) => {
  const eid = new mongoose.Types.ObjectId(String(employeeId));
  const rows = await Booking.find({
    serviceStart: { $gte: istStart(dayKey), $lte: istEnd(dayKey) },
    $or: [{ 'assignedStaff.employeeId': eid }, { 'bookingItems.assignedStaff.employeeId': eid }],
  })
    .select(ARTIST_WORK_FIELDS)
    .sort({ serviceStart: 1, _id: 1 })
    .lean();
  return rows.filter((b) => !DEAD_STATUSES.has(String(b.status ?? '').toLowerCase()) && isArtistOn(b, employeeId));
};

/// What placing a work on one of its days needs on top of [ARTIST_WORK_FIELDS]: its days and each package's days and hours.
export const ARTIST_DAY_FIELDS =
  `${ARTIST_WORK_FIELDS} selectedDates bookingDate bookingItems.selectedDates bookingItems.startTime bookingItems.endTime bookingItems.timeNotFixed bookingItems.service`;

/// The artist's works ON one IST day for the travel strip — EVERY day she works of a multi-day booking, not only its first — each
/// with serviceStart / serviceEnd moved to that day (utils/myWorks.js workOnArtistDay), earliest first, without cancelled ones.
/// (loadArtistDayWorks above keeps the first-day rule for the meal allocation.)
export const loadArtistWorksOnDay = async (employeeId, dayKey) => {
  const eid = new mongoose.Types.ObjectId(String(employeeId));
  const rows = await Booking.find({ $and: [workArtistFilter(eid), workRangeFilter(dayKey, dayKey)] })
    .select(ARTIST_DAY_FIELDS)
    .lean();
  return rows
    .filter((b) => !DEAD_STATUSES.has(String(b.status ?? '').toLowerCase()) && isArtistOn(b, employeeId))
    .map((b) => workOnArtistDay(b, employeeId, dayKey))
    .filter(Boolean)
    .sort((a, b) => a.serviceStart - b.serviceStart || String(a._id).localeCompare(String(b._id)));
};

/// How a work is named in a route: "2610 1234 · Anjali".
export const artistWorkLabel = (b) => [b.bookingNumber, b.customerName].filter(Boolean).join(' · ') || 'Work';

export const toArtistPlanWork = (b, dayKey) => ({
  id: String(b._id),
  label: artistWorkLabel(b),
  serviceStart: b.serviceStart,
  // What the location depends on — feeds the signature, so changing the venue recalculates.
  mapUrl: String(mapValue(b.dateMaps, dayKey) || b.mapUrl || '').trim(),
  address: b.address || '',
  pincode: b.pincode || '',
});

const isIncomplete = (r) => (r.legs || []).some((l) => l.km === null);

/// Where an artist's day starts: the office (HiLITE Business Park, Kozhikode — HQ_LAT / HQ_LNG / HQ_LABEL), 2026-12-24.
export const dayStart = () => {
  const hq = headquarters();
  return { lat: hq.lat, lng: hq.lng, label: hq.label };
};

/**
 * The legs of one artist's day — office → first work, then each work → the next. Reuses the stored legs
 * while nothing they depend on has changed; otherwise measures them with the map
 * services and stores the result. Never throws for map problems — a leg that could
 * not be measured has `km: null`.
 *
 * @param {object} o
 * @param {*}      o.employeeId
 * @param {string} o.dayKey  'YYYY-MM-DD' (IST)
 * @param {Array}  o.works   from loadArtistDayWorks (so callers load them once)
 * @param {boolean} [o.singleToo]  measure a day with ONE work too (office → that work: the calendar shows it on every work);
 *                  without it a one-work day has no legs and nothing is looked up (the works screen only needs days with several)
 * @returns {{ order: string[], legs: Array, distanceReady: boolean }}
 *          legs: [{ fromId, fromStart?, toId, km, durationMin, approximate, note }] — the first from the office (fromId null)
 */
export const getArtistDayLegs = async ({ employeeId, dayKey, works, singleToo = false }) => {
  const ordered = inTimeOrder(works.map((b) => toArtistPlanWork(b, dayKey)));
  const order = ordered.map((w) => w.id);

  // No works: nothing to travel. One work: only the calendar asks for its office leg (a stored one is kept for it).
  if (works.length === 0 || (works.length === 1 && !singleToo)) return { order, legs: [], distanceReady: true };

  const start = dayStart();
  const signature = artistDaySignature({ works: ordered, start });
  const asLegs = (stored) =>
    (stored.legs || []).map((l) => ({
      fromId: l.fromStart ? null : String(l.fromBookingId),
      ...(l.fromStart ? { fromStart: true } : {}),
      toId: String(l.toBookingId),
      km: l.km,
      durationMin: l.durationMin || 0,
      approximate: !!l.approximate,
      note: l.note || '',
    }));

  const stored = await ArtistDayRoute.findOne({ employeeId, dayKey }).lean();
  if (stored && stored.signature === signature) {
    const fresh = Date.now() - new Date(stored.calculatedAt).getTime() < RETRY_AFTER_MS;
    if (!isIncomplete(stored) || fresh) return { order, legs: asLegs(stored), distanceReady: true };
  }

  // Several works but no map service configured: say so (nothing was calculated,
  // so nothing is stored). The legs are listed without distances.
  if (!distanceConfigured()) {
    const legs = [null, ...order.slice(0, -1)].map((fromId, i) => ({
      fromId, ...(fromId === null ? { fromStart: true } : {}), toId: order[i], km: null, durationMin: 0, approximate: true, note: 'not_configured',
    }));
    return { order, legs, distanceReady: false };
  }

  const byId = new Map(works.map((b) => [String(b._id), b]));
  const plan = await planArtistLegs({
    works: ordered,
    placeOf: (w) => resolveWorkPlace(byId.get(w.id), dayKey),
    legOf: routeLeg,
    start,
  });

  const doc = {
    signature,
    legs: plan.legs.map((l) => ({
      fromBookingId: l.fromStart ? null : new mongoose.Types.ObjectId(l.fromId),
      fromStart: !!l.fromStart,
      toBookingId: new mongoose.Types.ObjectId(l.toId),
      km: l.km,
      durationMin: l.durationMin,
      approximate: l.approximate,
      note: l.note,
    })),
    warnings: plan.warnings,
    calculatedAt: new Date(),
  };
  const save = () =>
    ArtistDayRoute.findOneAndUpdate({ employeeId, dayKey }, { $set: doc }, { upsert: true, new: true, setDefaultsOnInsert: true }).lean();
  let saved;
  try {
    saved = await save();
  } catch (err) {
    if (err?.code !== 11000) throw err; // two requests raced to create the same day: the second just updates
    saved = await save();
  }
  return { order, legs: asLegs(saved), distanceReady: true };
};
