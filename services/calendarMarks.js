import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import Employee from '../models/Employee.js';
import LeaveRequest from '../models/LeaveRequest.js';
import MarketingShoot from '../models/MarketingShoot.js';
import Trial from '../models/Trial.js';
import User from '../models/User.js';
import { workDaysOf } from '../utils/crmRegisters.js';
import { SHOOT_WORK_TYPES } from '../utils/shootWork.js';
import { addDays, istDayKey, istEnd, istStart } from '../utils/istDate.js';
import { BRIDE_TEAM_FIELDS, loadBrideTeams } from './brideRecord.js';

// THE CALENDAR'S OTHER TYPES (the CRM report's "Other points", 2026-12-14): besides works and trials (which the app already loads), the
// calendar shows marketing SHOOTS and APPROVED LEAVE (artists' and assistants' only — not office staff or drivers) — each its own type and
// colour — and every work's team (trial artist, makeup, hair, draping) so an entry says who is on it without opening it. Plus: HR is warned
// when a leave clashes with a work, trial or shoot, and any type (or all) is exported as PDF / Excel (services/calendarExport.js).
//
// Who sees what: an artist / assistant sees her own leave and the shoots she is on (a driver: his shoots); HR and management see a leave's
// type and reason; everyone else sees who is on leave and when (not why). Leave that is not approved never shows.

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const lc = (s) => String(s ?? '').trim().toLowerCase();
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const CALENDAR_TYPES = ['works', 'trials', 'shoots', 'leave'];

/** A login's view: own = only her own (an artist, assistant or driver, by her employee record); seesWhy = a leave's type and reason. */
export const calendarViewerOf = (user) => {
  const role = lc(user?.role);
  const own = ['artist', 'assistant', 'driver'].includes(role);
  return { own, employeeId: idOf(user?.employeeId), seesWhy: ['admin', 'manager', 'hr'].includes(role) };
};

/** A from–to of at most 62 days (two calendar months) → { from, to } | { error }. */
export const rangeOf = (q = {}) => {
  const from = String(q.from ?? '').slice(0, 10);
  const to = String(q.to ?? '').slice(0, 10);
  if (!DAY.test(from) || !DAY.test(to)) return { error: 'Give from and to as YYYY-MM-DD.' };
  if (to < from) return { error: 'The end date is before the start date.' };
  if (addDays(from, 62) < to) return { error: 'Pick at most two months at a time.' };
  return { from, to };
};

const daysFrom = (from, to) => {
  const out = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
};

// ── shoots ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// A MARKETING SHOOT is on the calendar once — as its SHOOT (user 2026-12-18: "when add marketing shoot … that reflect the shoot
// calendar"). Its makeup booking (services/shootMakeup.js) is not a separate work there (the app leaves it out of the works): the shoot
// carries it — the makeup time, packages, the artists the Artist Head gave it (they are on the shoot's crew, so an artist's own calendar
// and the staff filter find it) and whether it still needs artists. An INFLUENCER COLLABORATION is a booking that leads its plan: it is
// on the calendar as its work (the violet pill), and its plan's SHOOT mark goes (withoutBookedShoots).
const DEAD = ['cancelled', 'canceled', 'rejected', 'lost', 'Cancelled', 'Rejected'];
const MAKEUP_FIELDS = 'bookingNumber service status serviceStart serviceEnd assignedStaff bookingItems.service bookingItems.startTime bookingItems.endTime bookingItems.assignedStaff';
const hhmmIst = (d) => (d ? new Date(new Date(d).getTime() + 5.5 * 3600e3).toISOString().slice(11, 16) : '');
const staffOfWork = (b) => [...(b?.assignedStaff ?? []), ...(b?.bookingItems ?? []).flatMap((it) => it?.assignedStaff ?? [])];

/** A shoot's makeup booking as the calendar shows it → { bookingId, bookingNumber, time, service, artists, needsArtists } */
const makeupOf = (b) => {
  const item = (b.bookingItems ?? [])[0] ?? {};
  const start = item.startTime || hhmmIst(b.serviceStart);
  const end = item.endTime || hhmmIst(b.serviceEnd);
  const seen = new Set();
  const artists = staffOfWork(b)
    .filter((x) => x?.employeeId && !seen.has(idOf(x.employeeId)) && seen.add(idOf(x.employeeId)))
    .map((x) => ({ employeeId: idOf(x.employeeId), name: String(x.artistName ?? x.name ?? '').trim(), role: x.roleType === 'lead' ? 'Makeup artist' : 'Makeup assistant' }));
  const service = [...new Set((b.bookingItems ?? []).map((i) => i.service).filter(Boolean))].join(' + ') || b.service || '';
  return { bookingId: idOf(b), bookingNumber: b.bookingNumber ?? '', time: [start, end].filter(Boolean).join(' – '), service, artists, needsArtists: !artists.length };
};

const shootView = (s, makeup = null) => {
  // the makeup booking's artists, as it has them now (the shoot's own copy of them follows when it is next opened)
  const own = (s.crew ?? []).filter((c) => !(makeup && c.fromWork));
  const crew = [...own, ...(makeup?.artists ?? [])]
    .map((c) => ({ employeeId: idOf(c.employeeId), name: String(c.name ?? '').trim(), role: String(c.role ?? '').trim() }))
    .filter((c) => c.name || c.employeeId)
    .filter((c, i, all) => !c.employeeId || all.findIndex((x) => x.employeeId === c.employeeId) === i);
  return {
    id: idOf(s),
    type: 'shoot',
    date: s.shootDate,
    title: [s.code, s.title].filter(Boolean).join(' · ') || s.title || '',
    shootType: s.shootType ?? '',
    status: s.status ?? '',
    time: [s.startTime, s.endTime].filter(Boolean).join(' – '),
    place: s.location ?? '',
    crew,
    makeup: makeup ? { bookingId: makeup.bookingId, bookingNumber: makeup.bookingNumber, time: makeup.time, service: makeup.service, needsArtists: makeup.needsArtists } : null,
  };
};

/** The live makeup bookings (Marketing shoots) of [shoots] → Map(shoot id → makeup) */
const makeupsOf = async (shoots) => {
  const ids = [...new Set(shoots.map((s) => idOf(s.bookingId)).filter(Boolean))];
  if (!ids.length) return new Map();
  const works = await Booking.find({ _id: { $in: ids }, workType: 'marketing_shoot', status: { $nin: DEAD } }).select(`${MAKEUP_FIELDS} shootId`).lean();
  const byBooking = new Map(works.map((b) => [idOf(b), b]));
  const out = new Map();
  for (const s of shoots) {
    const b = byBooking.get(idOf(s.bookingId));
    if (b && (!b.shootId || idOf(b.shootId) === idOf(s))) out.set(idOf(s), makeupOf(b));
  }
  return out;
};

/** The Marketing shoots in [days] whose makeup booking has [oid] on it → their ids (an artist's own calendar, her leave's clashes). */
const shootsByMakeupArtist = async (oid, days, from, to) =>
  (
    await Booking.find({
      workType: 'marketing_shoot',
      shootId: { $ne: null },
      status: { $nin: DEAD },
      $and: [
        { $or: [{ 'assignedStaff.employeeId': oid }, { 'bookingItems.assignedStaff.employeeId': oid }] },
        { $or: [{ selectedDates: { $in: days } }, { 'bookingItems.selectedDates': { $in: days } }, { serviceStart: { $gte: istStart(from), $lte: istEnd(to) } }] },
      ],
    })
      .select('shootId')
      .lean()
  ).map((b) => b.shootId);

export const shootsIn = async (from, to, viewer) => {
  const q = { shootDate: { $gte: from, $lte: to }, status: { $ne: 'cancelled' } };
  if (viewer.own) {
    const oid = mongoose.isValidObjectId(viewer.employeeId) ? new mongoose.Types.ObjectId(viewer.employeeId) : null;
    // the shoots she is on: on the crew, or on its makeup booking
    q.$or = [{ 'crew.employeeId': oid }, ...(oid ? [{ _id: { $in: await shootsByMakeupArtist(oid, daysFrom(from, to), from, to) } }] : [])];
  }
  const rows = await MarketingShoot.find(q).select('code title shootType status shootDate startTime endTime location crew bookingId').sort({ shootDate: 1 }).lean();
  const shown = await withoutBookedShoots(rows);
  const makeups = await makeupsOf(shown);
  return shown.map((s) => shootView(s, makeups.get(idOf(s)) ?? null));
};

/**
 * An influencer collaboration (a booking sales make, which its plan follows) is on the calendar once — as its work (the violet pill,
 * services/shootWork.js): its plan's own "SHOOT" mark goes. A Marketing shoot keeps its mark (its makeup booking is shown as the shoot);
 * a plan with no work, or covering a client's work (a bride's shoot during her paid work), keeps its mark.
 */
export const withoutBookedShoots = async (shoots) => {
  const ids = [...new Set(shoots.map((s) => (s.bookingId ? String(s.bookingId) : '')).filter(Boolean))];
  if (!ids.length) return shoots;
  const leading = SHOOT_WORK_TYPES.filter((t) => t !== 'marketing_shoot');
  const booked = new Set((await Booking.find({ _id: { $in: ids }, workType: { $in: leading }, status: { $nin: DEAD } }).select('_id').lean()).map((b) => String(b._id)));
  return shoots.filter((s) => !(s.bookingId && booked.has(String(s.bookingId))));
};

/** A Marketing shoot's makeup booking — shown on the calendar as its shoot, not as a work of its own. */
export const isShootMakeupWork = (b) => lc(b?.workType) === 'marketing_shoot' && !!b?.shootId;

// ── approved leave ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Only ARTISTS' leave goes on the calendar (user 2026-12-14: "only show the artist leave, no need in the admin staffs"): an artist or an
// assistant (Employee.artistRole) who is not office staff. artistRole DEFAULTS to 'artist' and the boot staff sync (utils/syncUserEmployee.js)
// then files every 'artist' under operations, so the record alone can call office staff an artist (e.g. the people the Timebox leave
// webhook made). So an office category, or a linked login with an office role (HR, accounts, CRM, …), means office staff.
const OFFICE = new Set(['admin', 'administrative', 'it', 'marketing', 'sales', 'finance', 'accounts', 'crm', 'hr']);
const ARTIST_LOGINS = new Set(['artist', 'assistant', 'artist_head', 'regional_artist_head']);
/** [login] = the person's login, if any ({ role, artistHead }). */
export const isArtistEmployee = (e, login = null) =>
  !!e &&
  ['artist', 'assistant'].includes(lc(e.artistRole)) &&
  !OFFICE.has(lc(e.category)) &&
  (!login || ARTIST_LOGINS.has(lc(login.role)) || login.artistHead === true);

/** Each employee's login (linked by User.employeeId, else by the same email) → Map(employee id → { role, artistHead }). */
const loginsOf = async (emps) => {
  const ids = emps.map((e) => e._id);
  const emails = emps.map((e) => lc(e.email)).filter(Boolean);
  const users = emps.length
    ? await User.find({ $or: [{ employeeId: { $in: ids } }, ...(emails.length ? [{ email: { $in: emails } }] : [])] })
        .select('role artistHead employeeId email')
        .lean()
    : [];
  const byEmp = new Map(users.filter((u) => u.employeeId).map((u) => [idOf(u.employeeId), u]));
  const byEmail = new Map(users.map((u) => [lc(u.email), u]));
  return new Map(emps.map((e) => [idOf(e), byEmp.get(idOf(e)) ?? (e.email ? byEmail.get(lc(e.email)) : null) ?? null]));
};

export const leaveIn = async (from, to, viewer) => {
  const q = { status: 'approved', fromDate: { $lte: istEnd(to) }, toDate: { $gte: istStart(from) } };
  if (viewer.own) q.employeeId = mongoose.isValidObjectId(viewer.employeeId) ? new mongoose.Types.ObjectId(viewer.employeeId) : null;
  const all = await LeaveRequest.find(q).select('employeeId employeeName leaveTypeName fromDate toDate halfDay reason').sort({ fromDate: 1 }).lean();
  const ids = [...new Set(all.map((r) => idOf(r.employeeId)))];
  const emps = ids.length ? await Employee.find({ _id: { $in: ids } }).select('name email artistRole isAssociate category').lean() : [];
  const logins = await loginsOf(emps);
  const byId = new Map(emps.filter((e) => isArtistEmployee(e, logins.get(idOf(e)))).map((e) => [idOf(e), e]));
  const rows = all.filter((r) => byId.has(idOf(r.employeeId)));
  return rows.map((r) => ({
    id: idOf(r),
    type: 'leave',
    employeeId: idOf(r.employeeId),
    name: byId.get(idOf(r.employeeId))?.name ?? r.employeeName ?? '',
    role: byId.get(idOf(r.employeeId))?.artistRole ?? '',
    from: istDayKey(r.fromDate),
    to: istDayKey(r.toDate),
    halfDay: r.halfDay && r.halfDay !== 'none' ? r.halfDay : '',
    leaveType: viewer.seesWhy ? r.leaveTypeName ?? '' : '',
    reason: viewer.seesWhy ? r.reason ?? '' : '',
  }));
};

// ── works and their teams ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const NOT_WORK = new Set(['cancelled', 'canceled', 'rejected', 'lost', 'draft', 'pending']);
const WORK_FIELDS = `bookingNumber customerName workType shootId status serviceStart serviceEnd bookingDate selectedDates bookingItems.selectedDates bookingItems.service bookingItems.startTime bookingItems.endTime service address ${BRIDE_TEAM_FIELDS}`;

/** The bookings worked on a day in [from, to] (not cancelled, rejected or still a request). */
export const worksIn = async (from, to) => {
  const days = daysFrom(from, to);
  const rows = await Booking.find({
    $or: [{ selectedDates: { $in: days } }, { 'bookingItems.selectedDates': { $in: days } }, { serviceStart: { $gte: istStart(from), $lte: istEnd(to) } }],
  })
    .select(WORK_FIELDS)
    .lean();
  return rows.filter((b) => !NOT_WORK.has(lc(b.status)) && workDaysOf(b).some((d) => d >= from && d <= to));
};

const onBooking = (b, employeeId) =>
  [...(b.assignedStaff ?? []), ...(b.bookingItems ?? []).flatMap((it) => it?.assignedStaff ?? [])].some((s) => idOf(s?.employeeId) === employeeId);

/** Each work's team in [from, to] → { bookingId: team } (an artist: only the works she is on). */
export const teamsIn = async (from, to, viewer) => {
  let works = await worksIn(from, to);
  if (viewer.own) works = works.filter((b) => onBooking(b, viewer.employeeId));
  const teams = await loadBrideTeams(works);
  return Object.fromEntries(teams);
};

/** The calendar's extra layers for [from, to]. */
export const marksFor = async ({ from, to, user }) => {
  const viewer = calendarViewerOf(user);
  const [shoots, leave, teams] = await Promise.all([shootsIn(from, to, viewer), leaveIn(from, to, viewer), teamsIn(from, to, viewer)]);
  return { from, to, shoots, leave, teams, seesWhy: viewer.seesWhy };
};

// ── a leave's clashes (HR is warned before approving) ──────────────────────────────────────────────────────────────────────────────
/** What [leave]'s person already has on its days: works, trials and shoots. → { name, from, to, works, trials, shoots } | null */
export const leaveClashes = async (leaveId) => {
  if (!mongoose.isValidObjectId(leaveId)) return null;
  const leave = await LeaveRequest.findById(leaveId).select('employeeId employeeName fromDate toDate halfDay').lean();
  if (!leave) return null;
  const empId = idOf(leave.employeeId);
  const from = istDayKey(leave.fromDate);
  const to = istDayKey(leave.toDate);
  const inLeave = (d) => d >= from && d <= to;
  const oid = mongoose.isValidObjectId(empId) ? new mongoose.Types.ObjectId(empId) : null;
  const days = daysFrom(from, to);
  const [bookings, trials, shoots] = await Promise.all([
    oid
      ? Booking.find({
          $and: [
            { $or: [{ 'assignedStaff.employeeId': oid }, { 'bookingItems.assignedStaff.employeeId': oid }] },
            { $or: [{ selectedDates: { $in: days } }, { 'bookingItems.selectedDates': { $in: days } }, { serviceStart: { $gte: istStart(from), $lte: istEnd(to) } }] },
          ],
        })
          .select('bookingNumber customerName status serviceStart bookingDate selectedDates bookingItems.selectedDates bookingItems.assignedStaff assignedStaff workType shootId')
          .lean()
      : [],
    oid ? Trial.find({ 'assignedStaff.employeeId': oid, trialDate: { $gte: from, $lte: `${to}\uffff` } }).select('trialNumber clientName trialDate status startTime').lean() : [],
    oid
      ? shootsByMakeupArtist(oid, days, from, to).then((viaMakeup) =>
          MarketingShoot.find({ $or: [{ 'crew.employeeId': oid }, { _id: { $in: viaMakeup } }], shootDate: { $gte: from, $lte: to }, status: { $ne: 'cancelled' } })
            .select('code title shootType shootDate bookingId')
            .lean()
            .then(withoutBookedShoots),
        )
      : [],
  ]);
  const works = [];
  for (const b of bookings) {
    if (NOT_WORK.has(lc(b.status)) || lc(b.status) === 'postponed') continue;
    if (isShootMakeupWork(b)) continue; // a Marketing shoot's makeup: listed as its shoot
    // only the days she is on: the whole booking's team works every day; a package's team its own days
    const mine = new Set();
    if ((b.assignedStaff ?? []).some((s) => idOf(s?.employeeId) === empId)) for (const d of workDaysOf(b)) mine.add(d);
    for (const it of b.bookingItems ?? []) if ((it.assignedStaff ?? []).some((s) => idOf(s?.employeeId) === empId)) for (const d of it.selectedDates ?? []) mine.add(String(d).slice(0, 10));
    for (const d of [...mine].filter(inLeave).sort()) works.push({ day: d, bookingId: idOf(b), bookingNumber: b.bookingNumber ?? '', client: b.customerName ?? '' });
  }
  return {
    name: leave.employeeName ?? '',
    from,
    to,
    halfDay: leave.halfDay && leave.halfDay !== 'none' ? leave.halfDay : '',
    works,
    trials: trials
      .filter((t) => !['cancelled'].includes(lc(t.status)))
      .map((t) => ({ day: String(t.trialDate ?? '').slice(0, 10), trialId: idOf(t), trialNumber: t.trialNumber ?? '', client: t.clientName ?? '', time: t.startTime ?? '' })),
    shoots: shoots.map((s) => ({ day: s.shootDate, shootId: idOf(s), title: [s.code, s.title].filter(Boolean).join(' · ') || s.title || '', shootType: s.shootType ?? '' })),
  };
};
