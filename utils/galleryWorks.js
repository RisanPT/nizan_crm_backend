// The Artist Gallery's WORK FINDER (2026-12-03, pure; tests/galleryWorks.test.js) — what the Creative Director / admin pick a Dropbox
// link or an Instagram post to. One row per work DAY: a bride with two events (engagement + wedding, two dates of one booking) has
// two rows, each with that day's own packages and artists, so a video of the engagement is credited to the engagement's artists only.
// Filters: the bride's name / phone / booking number, an artist (only the days she was on), and dates.
import { packageStaffOf } from './bookingStaff.js';
import { isPortfolioWork } from './artistPortfolio.js';
import { teamOfBooking } from './workReview.js';
import { addDays, istDayKey, istStart, istEnd } from './istDate.js';

export { addDays };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const daysIn = (list) => [...new Set((list ?? []).map((d) => String(d).slice(0, 10)).filter((d) => DAY.test(d)))].sort();

/**
 * The packages of [booking], each with its days and its artists: [{ label, days, staff }]. A package with no dates of its own is on the
 * booking's days; a booking with no packages is one package. (The same split as the allocation's workUnits, without the times.)
 */
export const packagesOf = (booking) => {
  const own = daysIn(booking?.selectedDates);
  const first = booking?.serviceStart ?? booking?.bookingDate;
  const base = own.length ? own : first && !Number.isNaN(new Date(first).getTime()) ? [istDayKey(new Date(first))] : [];
  const items = Array.isArray(booking?.bookingItems) ? booking.bookingItems : [];
  if (!items.length) return [{ label: String(booking?.service ?? '').trim() || 'Booking', days: base, staff: booking?.assignedStaff ?? [] }];
  return items.map((it, i) => {
    const days = daysIn(it?.selectedDates);
    return { label: String(it?.service || it?.packageName || '').trim() || `Package ${i + 1}`, days: days.length ? days : base, staff: packageStaffOf(booking, it) };
  });
};

/** Every day [booking] is worked on, in order. */
export const workDaysOf = (booking) => [...new Set(packagesOf(booking).flatMap((p) => p.days))].sort();

const staffKey = (s) => (s?.employeeId ? String(s.employeeId._id ?? s.employeeId) : `n:${String(s?.artistName ?? '').trim().toLowerCase()}`);

/**
 * Who worked [day] of [booking]: the artists of the packages on that day (no drivers), the lead first, each once. Someone on the
 * booking but on none of its packages (older or hand-fixed records) cannot be placed on a day, so she counts for every day of it —
 * better credited twice than never. [] when [day] is not a day of the work.
 */
export const dayTeamOf = (booking, day) => {
  const pk = packagesOf(booking);
  if (!pk.some((p) => p.days.includes(day))) return [];
  const placed = new Set(pk.flatMap((p) => p.staff ?? []).map(staffKey));
  const loose = (booking?.assignedStaff ?? []).filter((s) => !placed.has(staffKey(s)));
  return teamOfBooking({ assignedStaff: [...pk.filter((p) => p.days.includes(day)).flatMap((p) => p.staff ?? []), ...loose] });
};

/** [booking] as it was on [day] alone (that day, its packages) — what a finished work's look, place and month tags come from. */
export const workOnDay = (booking, day) => {
  const items = Array.isArray(booking?.bookingItems) ? booking.bookingItems : [];
  const pk = packagesOf(booking);
  return { ...booking, selectedDates: [day], bookingItems: items.filter((_, i) => pk[i]?.days.includes(day)).map((it) => ({ ...it, selectedDates: [day] })) };
};

/**
 * The finder's rows: one { booking, day, dayIndex, dayCount, otherDays, packages, team } per work day of [bookings] in [from]..[to]
 * (either may be ''), the newest day first; with [artistId], only the days she was on. Cancelled / postponed works are left out.
 */
export const galleryWorkRows = (bookings, { from = '', to = '', artistId = '' } = {}) => {
  const rows = [];
  for (const b of bookings ?? []) {
    if (!isPortfolioWork(b)) continue;
    const pk = packagesOf(b);
    const days = [...new Set(pk.flatMap((p) => p.days))].sort();
    days.forEach((day, i) => {
      if ((from && day < from) || (to && day > to)) return;
      const team = dayTeamOf(b, day);
      if (artistId && !team.some((m) => m.id === artistId)) return;
      rows.push({ booking: b, day, dayIndex: i + 1, dayCount: days.length, otherDays: days.filter((d) => d !== day), packages: [...new Set(pk.filter((p) => p.days.includes(day)).map((p) => p.label))], team });
    });
  }
  return rows.sort((a, b) => b.day.localeCompare(a.day) || String(a.booking.customerName ?? '').localeCompare(String(b.booking.customerName ?? '')));
};

/** The bride's name, the booking number or her phone (any spacing) → a booking filter; null for an empty search. */
export const workSearchFilter = (q) => {
  const s = String(q ?? '').trim().slice(0, 60);
  if (!s) return null;
  const or = [{ customerName: { $regex: escapeRegex(s), $options: 'i' } }, { bookingNumber: { $regex: escapeRegex(s), $options: 'i' } }];
  const digits = s.replace(/\D/g, '');
  if (digits.length >= 5 && digits.length === s.replace(/[\s+()-]/g, '').length) or.push({ phone: { $regex: digits.slice(-10).split('').join('\\D*') } });
  return { $or: or };
};

/** The bookings with a day in [from]..[to] (YYYY-MM-DD, either may be '') — their dates, a package's dates, or (none) their start. */
export const workRangeFilter = (from, to) => {
  if (!from && !to) return null;
  const range = { ...(from ? { $gte: from } : {}), ...(to ? { $lt: addDays(to, 1) } : {}) };
  const start = { ...(from ? { $gte: istStart(from) } : {}), ...(to ? { $lte: istEnd(to) } : {}) };
  return { $or: [{ selectedDates: { $elemMatch: range } }, { 'bookingItems.selectedDates': { $elemMatch: range } }, { 'selectedDates.0': { $exists: false }, serviceStart: start }] };
};

/** The bookings [artistId] is on (anywhere: the booking or one of its packages). */
export const workArtistFilter = (oid) => ({ $or: [{ 'assignedStaff.employeeId': oid }, { 'bookingItems.assignedStaff.employeeId': oid }] });

/** The day a gallery item belongs to: the day it was added for, else the day it is dated (the work's first day, for older ones). */
export const itemDayOf = (it) => it?.workDay || (it?.publishedDate ? istDayKey(new Date(it.publishedDate)) : '');

/**
 * What the Creative Director pasted: text, a list of links, or a list of { link, title } (a name for each — "Full film", "Reel") →
 * [{ link, title }], each link once.
 */
export const linkEntries = (raw) => {
  const out = [];
  const seen = new Set();
  const push = (link, title = '') => {
    const l = String(link ?? '').trim();
    if (!l || seen.has(l)) return;
    seen.add(l);
    out.push({ link: l, title: String(title ?? '').trim().slice(0, 120) });
  };
  for (const e of Array.isArray(raw) ? raw : [raw]) {
    if (e && typeof e === 'object') push(e.link, e.title);
    else for (const l of String(e ?? '').split(/[\s,]+/)) push(l);
  }
  return out;
};
