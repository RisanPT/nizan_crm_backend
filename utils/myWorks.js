// AN ARTIST'S "MY WORKS" LIST (2026-12-07, pure; tests/myWorks.test.js) — one row per DAY the artist works, so a three-day wedding
// is three rows ("Day 2 of 3") and the list reads like a diary:
//   upcoming  — the days from today (IST) on, soonest first, by start time within a day; a work marked completed is never here.
//   completed — the month's days that are over or marked completed, newest day first. A day that is over but whose work was never
//               marked completed (the artist did not finish the timer) is here too, flagged autoDone — the booking itself is NOT
//               changed (CRM, Accounts and the client review key off its status).
// Cancelled / rejected / lost works are never listed; pending / draft / postponed ones only while their day is still ahead.
// Which days are the artist's comes from the packages she is on (utils/galleryWorks.js packagesOf): someone on the booking but on
// none of its packages counts on every day (as dayTeamOf does). A package's own HH:MM times win over the booking's.
import { packagesOf } from './galleryWorks.js';
import { IST_OFFSET_MS, DAY_MS, addDays } from './istDate.js';

export const DEAD_STATUSES = new Set(['cancelled', 'canceled', 'rejected', 'lost']);
/** Never actually worked — a past day of one of these is not "done". */
const NOT_WORKED = new Set(['pending', 'draft', 'postponed']);

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const statusOf = (b) => String(b?.status ?? '').trim().toLowerCase();

const idOf = (s) => (s?.employeeId ? String(s.employeeId._id ?? s.employeeId) : '');
const isMe = (list, id) => (list ?? []).some((s) => s && s.roleType !== 'driver' && idOf(s) === id);

/** 'HH:MM' (IST) of an instant; '' when there is none. */
export const istTime = (d) => {
  if (!d) return '';
  const t = new Date(d).getTime();
  return Number.isNaN(t) ? '' : new Date(t + IST_OFFSET_MS).toISOString().slice(11, 16);
};

const clean = (s) => (HHMM.test(String(s ?? '').trim()) ? String(s).trim() : '');

/**
 * The days [employeeId] works [booking], in order, each with that day's hours: [{ day, start, end }] ('HH:MM', '' = not set).
 * The hours are the earliest start / latest end of her packages that day; a package with no time of its own takes the booking's;
 * a package whose time is "not fixed yet" has none.
 */
export const artistDays = (booking, employeeId) => {
  const id = String(employeeId ?? '');
  if (!id) return [];
  const pk = packagesOf(booking);
  const items = Array.isArray(booking?.bookingItems) ? booking.bookingItems : [];
  const onPackage = pk.map((p) => isMe(p.staff, id));
  const placed = onPackage.some(Boolean);
  if (!placed && !isMe(booking?.assignedStaff, id)) return [];
  const bookingStart = istTime(booking?.serviceStart);
  const bookingEnd = istTime(booking?.serviceEnd);

  const byDay = new Map();
  pk.forEach((p, i) => {
    if (placed && !onPackage[i]) return;
    const item = items[i];
    const fixed = !item?.timeNotFixed;
    const start = fixed ? clean(item?.startTime) || bookingStart : '';
    const end = fixed ? clean(item?.endTime) || bookingEnd : '';
    for (const day of p.days) {
      if (!DAY.test(day)) continue;
      const cur = byDay.get(day) ?? { day, start: '', end: '' };
      if (start && (!cur.start || start < cur.start)) cur.start = start;
      if (end && (!cur.end || end > cur.end)) cur.end = end;
      byDay.set(day, cur);
    }
  });
  return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
};

const atIst = (day, hhmm) => new Date(`${day}T${hhmm}:00+05:30`);

/**
 * [booking] as one of [employeeId]'s works ON [day] — a later day of a multi-day work included — with serviceStart / serviceEnd moved
 * to that day (her hours there; else the booking's time of day), so a day's works sort and read by that day's own times. The travel
 * strip ("work 2 of 3 today", the road to the next one) is built from these. null when she does not work [day] of it.
 */
export const workOnArtistDay = (booking, employeeId, day) => {
  const d = artistDays(booking, employeeId).find((x) => x.day === day);
  if (!d) return null;
  const startHm = d.start || istTime(booking?.serviceStart) || '00:00';
  const endHm = d.end || istTime(booking?.serviceEnd) || startHm;
  const start = atIst(day, startHm);
  let end = atIst(day, endHm);
  if (end < start) end = new Date(end.getTime() + DAY_MS); // runs past midnight
  return { ...booking, serviceStart: start, serviceEnd: end };
};

const byTime = (a, b) => (a.start || '99:99').localeCompare(b.start || '99:99');
/**
 * Whether [employeeId]'s work on [day] of [booking] is finished: the booking is completed, or (a booking of several package lines,
 * where the artist's timer completes one day's work at a time, 2026-12-22) every line of that day she is on (all of the day's lines
 * when she is on none) is completed. A line with no status of its own has the booking's.
 */
export const dayCompleted = (booking, employeeId, day) => {
  if (statusOf(booking) === 'completed') return true;
  const items = Array.isArray(booking?.bookingItems) ? booking.bookingItems : [];
  if (items.length < 2) return false;
  const id = String(employeeId ?? '');
  const pk = packagesOf(booking);
  const onDay = pk.map((p, i) => (p.days.includes(day) ? i : -1)).filter((i) => i >= 0);
  const mine = onDay.filter((i) => isMe(pk[i].staff, id));
  const lines = mine.length ? mine : onDay;
  return lines.length > 0 && lines.every((i) => (String(items[i]?.status ?? '').trim().toLowerCase() || statusOf(booking)) === 'completed');
};

/**
 * The rows of [view] ('upcoming' | 'completed') for [employeeId] from [bookings]:
 * [{ booking, day, dayIndex, dayCount, start, end, autoDone }].
 * [todayKey] is today's IST day; [month] ('YYYY-MM', completed only) keeps that month's days.
 */
export const myWorkRows = (bookings, employeeId, { view = 'upcoming', todayKey, month = '' } = {}) => {
  const rows = [];
  for (const b of bookings ?? []) {
    const status = statusOf(b);
    if (DEAD_STATUSES.has(status)) continue;
    const days = artistDays(b, employeeId);
    days.forEach((d, i) => {
      const done = dayCompleted(b, employeeId, d.day); // that day's own work (one day at a time in a booking of several works)
      const row = { booking: b, day: d.day, dayIndex: i + 1, dayCount: days.length, start: d.start, end: d.end, autoDone: false };
      if (view === 'completed') {
        if (month && !d.day.startsWith(month)) return;
        if (done) return rows.push(row);
        if (d.day < todayKey && !NOT_WORKED.has(status)) rows.push({ ...row, autoDone: true });
        return;
      }
      if (!done && d.day >= todayKey) rows.push(row);
    });
  }
  const tie = (a, b) => String(a.booking?._id ?? '').localeCompare(String(b.booking?._id ?? ''));
  return view === 'completed'
    ? rows.sort((a, b) => b.day.localeCompare(a.day) || byTime(a, b) || tie(a, b))
    : rows.sort((a, b) => a.day.localeCompare(b.day) || byTime(a, b) || tie(a, b));
};

const bookingValue = (rows) => {
  const seen = new Map();
  for (const r of rows) seen.set(String(r.booking?._id ?? ''), Number(r.booking?.totalPrice) || 0);
  return [...seen.values()].reduce((a, b) => a + b, 0);
};

/**
 * The figures above the list. Upcoming: the next work's day + start, how many work days are today / tomorrow / in the next 7 days /
 * this calendar month, all of them, and the booking value of the works (each booking once). Completed: days done and booking value.
 */
export const myWorkSummary = (rows, view, todayKey) => {
  if (view === 'completed') {
    return { done: rows.length, autoDone: rows.filter((r) => r.autoDone).length, bookingValue: bookingValue(rows) };
  }
  const tomorrow = addDays(todayKey, 1);
  const weekEnd = addDays(todayKey, 6);
  const month = todayKey.slice(0, 7);
  const next = rows[0];
  return {
    next: next ? { day: next.day, start: next.start, bookingId: String(next.booking?._id ?? '') } : null,
    today: rows.filter((r) => r.day === todayKey).length,
    tomorrow: rows.filter((r) => r.day === tomorrow).length,
    thisWeek: rows.filter((r) => r.day <= weekEnd).length,
    thisMonth: rows.filter((r) => r.day.startsWith(month)).length,
    total: rows.length,
    bookingValue: bookingValue(rows),
  };
};
