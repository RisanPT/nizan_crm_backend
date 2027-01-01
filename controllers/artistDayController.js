import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import { istDayKey, todayIst, istMonthBounds } from '../utils/istDate.js';
import { positionsInDay } from '../utils/artistDay.js';
import { DEAD_STATUSES } from '../services/dayTrip.js';
import { loadArtistWorksOnDay, getArtistDayLegs, isArtistOn, ARTIST_DAY_FIELDS, dayStart } from '../services/artistDay.js';
import { workArtistFilter, workRangeFilter } from '../utils/galleryWorks.js';
import { artistDays, myWorkRows, myWorkSummary } from '../utils/myWorks.js';
import { regionScopedMatch } from '../utils/geoScope.js';
import { outsideTeams } from '../services/associates.js';

const MAX_IDS = 60;
const MAX_DAYS = 31;

// Roles that may look at ANOTHER artist's day (?employeeId=); an artist only ever sees their own.
const MAY_VIEW_OTHERS = new Set(['admin', 'manager', 'artist_head']);
// The road between an artist's works: staff opening a booking (Manage Booking's "Today's works") may name the artist, as the
// booking list lets them (bookingController getPaginatedBookings) — an artist or a driver gets only their own (2026-12-24).
const OWN_DAY_ONLY = new Set(['artist', 'driver']);
const mayNameArtist = (user) => !OWN_DAY_ONLY.has(user?.role) || user?.artistHead === true;

const mapValue = (m, key) => (!m ? '' : typeof m.get === 'function' ? m.get(key) || '' : m[key] || '');

/// Where the work is, in a few words for the strip on the card.
const placeText = (b) => {
  const address = String(b.address || '').replace(/\s+/g, ' ').trim();
  if (address) return address.length > 80 ? `${address.slice(0, 77)}…` : address;
  return b.pincode ? `Pincode ${b.pincode}` : '';
};

/// The road INTO a work (2026-12-24, the user: "first work show the HiLITE Business Park to first work, then the second work the time
/// and distance from the first … if n works"): from the office for her first work of the day, else from the work before it.
const fromOf = (p, byId) => {
  if (!p?.inLeg) return null;
  const leg = { km: p.inLeg.km ?? null, durationMin: p.inLeg.durationMin ?? 0, approximate: !!p.inLeg.approximate, note: p.inLeg.note || '' };
  if (p.inLeg.fromStart) return { kind: 'office', label: dayStart().label, ...leg };
  const prev = byId.get(p.prevId);
  return { kind: 'work', bookingId: p.prevId, serviceStart: prev?.serviceStart ?? null, ...leg };
};

/**
 * @desc   For each of the artist's works asked about (?ids=a,b,c) and each DAY she works it (every day of a multi-day work): where it
 *         falls in that day ("work 2 of 3") and, when there is a later work the same day, which one it is and how far it is from this
 *         one. A day counts all her works that day, a later day of another multi-day work included (2026-12-07; before, a work only
 *         counted on its first day, so "work 1 of 2" could sit under a day with three).
 * @route  GET /api/bookings/next-work?ids=…[&employeeId=…]
 * @access Private — an artist gets their own; admin / manager / artist_head may pass ?employeeId=
 * @returns { distanceReady, office: { label },
 *            dayHints: { [bookingId]: { [dayKey]: { dayKey, position, total, next: {...} | null, from: {...} | null } } },
 *              from = the road into the work (a day with several works): { kind: 'office', label } for her first, else
 *              { kind: 'work', bookingId, serviceStart } — with km, durationMin, approximate, note
 *            hints: { [bookingId]: <the hint of its first day worked> } }   (hints: what app builds before 2026-12-07 read)
 */
export const getNextWorkHints = async (req, res) => {
  try {
    let employeeId = req.user?.employeeId ? String(req.user.employeeId) : '';
    if (mayNameArtist(req.user) && req.query.employeeId && mongoose.isValidObjectId(req.query.employeeId)) {
      employeeId = String(req.query.employeeId);
    }

    const ids = [...new Set(String(req.query.ids ?? '').split(',').map((s) => s.trim()).filter((s) => mongoose.isValidObjectId(s)))].slice(0, MAX_IDS);
    const office = { label: dayStart().label };
    if (!employeeId || ids.length === 0) return res.json({ distanceReady: true, office, hints: {}, dayHints: {} });

    // The works asked about — only the ones this artist is really on.
    const asked = (await Booking.find({ _id: { $in: ids } }).select(ARTIST_DAY_FIELDS).lean()).filter(
      (b) => !DEAD_STATUSES.has(String(b.status ?? '').toLowerCase()) && isArtistOn(b, employeeId),
    );
    // Every day she works each of them (the days from today first, then the past; at most MAX_DAYS days).
    const askedByDay = new Map();
    const daysOf = new Map();
    for (const b of asked) {
      const days = artistDays(b, employeeId).map((d) => d.day);
      if (days.length === 0) days.push(istDayKey(b.serviceStart));
      daysOf.set(String(b._id), days);
      for (const day of days) {
        if (!askedByDay.has(day)) askedByDay.set(day, []);
        askedByDay.get(day).push(String(b._id));
      }
    }
    const today = todayIst();
    const dayKeys = [...askedByDay.keys()].sort((x, y) => Number(x < today) - Number(y < today) || x.localeCompare(y)).slice(0, MAX_DAYS);

    const dayHints = {};
    let distanceReady = true;
    for (const dayKey of dayKeys) {
      const works = await loadArtistWorksOnDay(employeeId, dayKey);
      const { order, legs, distanceReady: ready } = await getArtistDayLegs({ employeeId, dayKey, works });
      if (!ready) distanceReady = false;
      const positions = positionsInDay(order, legs);
      const byId = new Map(works.map((b) => [String(b._id), b]));

      for (const id of askedByDay.get(dayKey)) {
        const p = positions.get(id);
        if (!p) continue;
        const nextBooking = p.nextId ? byId.get(p.nextId) : null;
        (dayHints[id] ??= {})[dayKey] = {
          dayKey,
          position: p.position,
          total: p.total,
          next: nextBooking
            ? {
                bookingId: String(nextBooking._id),
                bookingNumber: nextBooking.bookingNumber || '',
                customerName: nextBooking.customerName || '',
                service: nextBooking.service || '',
                // that day's hours (a multi-day work's own times on that day)
                serviceStart: nextBooking.serviceStart,
                serviceEnd: nextBooking.serviceEnd,
                place: placeText(nextBooking),
                mapUrl: String(mapValue(nextBooking.dateMaps, dayKey) || nextBooking.mapUrl || '').trim(),
                km: p.leg?.km ?? null,
                durationMin: p.leg?.durationMin ?? 0,
                approximate: !!p.leg?.approximate,
              }
            : null,
          from: fromOf(p, byId),
        };
      }
    }

    // Older app builds read one hint per work: its first day worked that was worked out.
    const hints = {};
    for (const [id, byDay] of Object.entries(dayHints)) {
      const first = (daysOf.get(id) ?? []).find((d) => byDay[d]) ?? Object.keys(byDay).sort()[0];
      hints[id] = byDay[first];
    }

    res.json({ distanceReady, office, hints, dayHints });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

const MAX_ARTISTS = 40;

/**
 * @desc   The Calendar's day: for each artist asked about, every work of hers that day with the road INTO it — her first work from
 *         the office (HiLITE Business Park), each later one from the work before (2026-12-24). A day with one work has its office
 *         leg too. Only ids, times and distances — the app names the works from the bookings it already shows.
 * @route  GET /api/bookings/day-routes?date=YYYY-MM-DD&employeeIds=a,b,c
 * @access Private — staff may ask about any artist; an artist or a driver only about themselves
 * @returns { date, distanceReady, office: { label },
 *            artists: { [employeeId]: { [bookingId]: { position, total, from: { kind, label?|bookingId+serviceStart?, km, durationMin, approximate, note } } } } }
 */
export const getDayRoutes = async (req, res) => {
  try {
    const date = String(req.query.date ?? '').trim();
    if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(date)) {
      return res.status(400).json({ message: 'Pick a day (date=YYYY-MM-DD).' });
    }
    let ids = [...new Set(String(req.query.employeeIds ?? '').split(',').map((s) => s.trim()).filter((s) => mongoose.isValidObjectId(s)))];
    if (!mayNameArtist(req.user)) {
      const own = req.user?.employeeId ? String(req.user.employeeId) : '';
      ids = ids.filter((id) => id === own);
    }
    ids = ids.slice(0, MAX_ARTISTS);
    const office = { label: dayStart().label };

    const artists = {};
    let distanceReady = true;
    // one artist after another: the map service limits how many routes are asked for at once
    for (const employeeId of ids) {
      const works = await loadArtistWorksOnDay(employeeId, date);
      if (works.length === 0) continue;
      const { order, legs, distanceReady: ready } = await getArtistDayLegs({ employeeId, dayKey: date, works, singleToo: true });
      if (!ready) distanceReady = false;
      const positions = positionsInDay(order, legs);
      const byId = new Map(works.map((b) => [String(b._id), b]));
      const out = {};
      for (const id of order) {
        const p = positions.get(id);
        out[id] = { position: p.position, total: p.total, from: fromOf(p, byId) };
      }
      artists[employeeId] = out;
    }
    res.json({ date, distanceReady, office, artists });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

const MY_WORKS_CAP = 1000;
const DEAD_LIST = ['cancelled', 'canceled', 'rejected', 'lost', 'Cancelled', 'Canceled', 'Rejected', 'Lost'];

/**
 * @desc   An artist's works, one row per DAY she works (utils/myWorks.js): upcoming = today (IST) on, soonest first by start time;
 *         completed = the month's days marked completed or already over (autoDone when never marked — the booking is not changed).
 * @route  GET /api/bookings/my-works?view=upcoming|completed[&month=YYYY-MM][&page][&limit][&employeeId=…]
 * @access Private — an artist gets their own; admin / manager / artist_head may pass ?employeeId=
 * @returns { items: [{ booking, day, dayIndex, dayCount, start, end, autoDone }], page, limit, totalItems, totalPages, view, today, summary }
 */
export const getMyWorks = async (req, res) => {
  try {
    const role = req.user?.role;
    let employeeId = req.user?.employeeId ? String(req.user.employeeId) : '';
    if (MAY_VIEW_OTHERS.has(role) && req.query.employeeId && mongoose.isValidObjectId(req.query.employeeId)) {
      employeeId = String(req.query.employeeId);
    }
    const view = String(req.query.view ?? '').trim().toLowerCase() === 'completed' ? 'completed' : 'upcoming';
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 30));
    const today = todayIst();
    const monthRaw = String(req.query.month ?? '').trim();
    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(monthRaw) ? monthRaw : today.slice(0, 7);

    // A login not linked to a staff profile sees none — never everyone's.
    if (!employeeId || !mongoose.isValidObjectId(employeeId)) {
      return res.json({ items: [], page, limit, totalItems: 0, totalPages: 1, view, today, month: view === 'completed' ? month : '', summary: myWorkSummary([], view, today) });
    }

    const { from, to } = view === 'completed' ? istMonthBounds(Number(month.slice(0, 4)), Number(month.slice(5, 7))) : { from: today, to: '' };
    // a work marked completed AHEAD of its day belongs to Completed (its month), so the completed query must not stop at today
    const and = [workArtistFilter(new mongoose.Types.ObjectId(employeeId)), workRangeFilter(from, to), { status: { $nin: DEAD_LIST } }];
    const scope = await regionScopedMatch(req.user);
    if (scope && Object.keys(scope).length) and.push(scope);

    const bookings = await Booking.find({ $and: and.filter(Boolean) }).sort({ serviceStart: 1, _id: 1 }).limit(MY_WORKS_CAP).lean();
    const rows = myWorkRows(bookings, employeeId, { view, todayKey: today, month: view === 'completed' ? month : '' });
    const totalItems = rows.length;
    const items = rows.slice((page - 1) * limit, page * limit);
    // the associates (outside artists, not staff) coming to the same work that day; her works still show if these cannot be read
    const outside = await outsideTeams(items.map((r) => r.booking._id)).catch((e) => { console.error('my-works associates:', e.message); return new Map(); });
    const associatesOf = (r) => (outside.get(String(r.booking._id)) ?? []).filter((a) => a.days.includes(r.day)).map(({ name, phone, parts }) => ({ name, phone, parts }));
    res.json({
      items: items.map((r) => ({ ...r, associates: associatesOf(r) })),
      page,
      limit,
      totalItems,
      totalPages: Math.max(1, Math.ceil(totalItems / limit)),
      view,
      today,
      month: view === 'completed' ? month : '',
      summary: myWorkSummary(rows, view, today),
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};
