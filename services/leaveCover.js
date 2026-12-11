import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import CoverCase from '../models/CoverCase.js';
import Employee from '../models/Employee.js';
import Vehicle from '../models/Vehicle.js';
import LeaveRequest from '../models/LeaveRequest.js';
import { AllocationRefusal, loadAllocationState, placedUnitsOf, syncAllocationsForBooking } from './artistAllocation.js';
import { getAllocationSettings } from './allocationSettings.js';
import { leavesOf } from './fleetAvailability.js';
import * as A from '../utils/artistAllocation.js';
import * as C from '../utils/leaveCover.js';
import { normalizeAssignedStaff, packageStaffOf, staffByUnit, summarizeAssignedStaff } from '../utils/bookingStaff.js';
import { mayAllocate, mayApproveExtra, mayViewAllocation } from '../utils/allocationAccess.js';
import { isLeaveDeskUser } from '../utils/leaveDesk.js';
import { addDays, istDayKey, istEnd, istStart, todayIst } from '../utils/istDate.js';
import { getUserIdsByEmployeeIds, getUserIdsByRoles, notify, NOTIFICATION_TYPES } from '../utils/notify.js';

// LEAVE COVER — the database half (rules: utils/leaveCover.js; the case: models/CoverCase.js).
//
// An artist's leave that falls on her works (an EMERGENCY leave at once, a planned one when it is approved) opens one cover case per work
// package she is on. The Artist Head / CRM pick who covers it: the teams ranked as the allocation ranks them (main artist only), and
// every active artist / assistant with how free she is that day. The pick swaps HER for the new person on that package — nothing else on
// the booking moves — with the booking's updatedAt as the lock, then the allocation rows follow (syncAllocationsForBooking) and the people
// are told. It works for EVERY booking (before the allocation went live too, and with the allocation off): an emergency doesn't wait.
// A case closes by itself when its reason goes (the leave is cancelled, the work moves, the booking is cancelled, or someone changes the
// artist on Manage Booking) — checked each time the cases are read (no timers here: reminders are sweep-on-read).

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const FIELDS =
  'bookingNumber customerName phone status selectedDates bookingDate serviceStart serviceEnd eventSlot service pincode address district region districtId mapUrl dateMaps bookingItems assignedStaff driverId driverName vehicleId salesPersonId createdBy updatedAt createdAt';
/** Who is told a work needs cover (admins get a copy of every notification anyway). */
const HEAD_ROLES = ['artist_head', 'crm_manager', 'crm'];
/** Fleet: told when the artist on a work with a driver / vehicle changes; re-checks the trip (as fleetController's FLEET_MANAGER_ROLES). */
const FLEET_ROLES = ['fleet_manager', 'admin', 'manager'];
export const mayFleet = (user) => FLEET_ROLES.includes(String(user?.role ?? '').trim().toLowerCase());
const MAX_WINDOW_DAYS = 120;

/** A leave's days and half: { fromDay, toDay, halfDay } (India time; leave dates are stored at midday UTC). */
export const leaveWindowOf = (lr) => ({ fromDay: istDayKey(lr.fromDate), toDay: istDayKey(lr.toDate), halfDay: lr.halfDay || 'none' });
/** The same for the whole leave — a leave HR split for pay (its paid part kept here) runs to payReview.originalToDate. */
export const wholeWindowOf = (lr) => ({ ...leaveWindowOf(lr), ...(lr.payReview?.originalToDate ? { toDay: istDayKey(lr.payReview.originalToDate) } : {}) });

const daysFrom = (fromDay, toDay) => {
  const out = [];
  for (let d = fromDay; d <= toDay && out.length < MAX_WINDOW_DAYS; d = addDays(d, 1)) out.push(d);
  return out;
};

/** Happening bookings she is on (on the booking or on a package) that run on any day from [fromDay] to [toDay]. */
const bookingsOfPerson = async (employeeId, fromDay, toDay) => {
  if (!mongoose.isValidObjectId(employeeId) || toDay < fromDay) return [];
  const days = daysFrom(fromDay, toDay);
  const id = new mongoose.Types.ObjectId(String(employeeId));
  const rows = await Booking.find({
    $and: [
      { $or: [{ 'assignedStaff.employeeId': id }, { 'bookingItems.assignedStaff.employeeId': id }] },
      { $or: [{ selectedDates: { $in: days } }, { 'bookingItems.selectedDates': { $in: days } }, { serviceStart: { $gte: istStart(fromDay), $lte: istEnd(days[days.length - 1]) } }] },
    ],
  })
    .select(FIELDS)
    .lean();
  return rows.filter(A.isAllocatable);
};

const dayView = (d) => ({ day: d.day, start: d.start, end: d.end, half: d.half, timeSet: d.timeSet !== false, place: d.place?.label ?? (typeof d.place === 'string' ? d.place : '') });

/** One affected work for the screens: { bookingId, bookingNumber, customerName, unitKey, label, role, days, otherDays }. */
export const workView = (w) => ({
  bookingId: idOf(w.booking._id),
  bookingNumber: String(w.booking.bookingNumber ?? ''),
  customerName: String(w.booking.customerName ?? ''),
  unitKey: w.unit.unitKey,
  label: w.unit.label,
  role: w.role,
  days: w.days.map(dayView),
  otherDays: w.otherDays,
});

/** Her works that [leave] takes her off, from today on. → [{ booking, unit, role, days, otherDays }] */
export const worksDuringLeave = async (employeeId, leave) => {
  const today = todayIst();
  const fromDay = leave.fromDay < today ? today : leave.fromDay;
  if (!leave.toDay || leave.toDay < fromDay) return [];
  const bookings = await bookingsOfPerson(employeeId, fromDay, leave.toDay);
  const placed = await placedUnitsOf(bookings);
  const works = placed.flatMap(({ booking, units }) => C.affectedWorks(units, employeeId, leave, { fromToday: today }).map((w) => ({ booking, ...w })));
  return works.sort((a, b) => a.days[0].day.localeCompare(b.days[0].day) || a.days[0].start.localeCompare(b.days[0].start));
};

/** A case for the screens (urgent: today or tomorrow; missed: still open after its last day). */
export const caseView = (c, today = todayIst()) => ({
  id: idOf(c),
  leaveId: idOf(c.leaveId),
  employeeId: idOf(c.employeeId),
  employeeName: c.employeeName ?? '',
  emergency: !!c.emergency,
  leaveReason: c.leaveReason ?? '',
  leaveFrom: c.leaveFrom,
  leaveTo: c.leaveTo,
  halfDay: c.halfDay ?? 'none',
  bookingId: idOf(c.bookingId),
  bookingNumber: c.bookingNumber ?? '',
  customerName: c.customerName ?? '',
  unitKey: c.unitKey,
  label: c.label ?? '',
  role: c.role,
  days: (c.days ?? []).map(dayView),
  otherDays: c.otherDays ?? [],
  firstDay: c.firstDay,
  lastDay: c.lastDay,
  status: c.status,
  outcome: c.outcome ?? '',
  coverEmployeeId: idOf(c.coverEmployeeId) || null,
  coverName: c.coverName ?? '',
  closeNote: c.closeNote ?? '',
  closedAt: c.closedAt ?? null,
  decidedByName: c.decidedByName ?? '',
  openedByName: c.openedByName ?? '',
  createdAt: c.createdAt ?? null,
  urgent: c.status === 'open' && C.isUrgent(c, today),
  missed: c.status === 'open' && String(c.lastDay) < today,
  clientPhone: c.clientPhone ?? '',
  clientToldAt: c.clientToldAt ?? null,
  clientToldByName: c.clientToldByName ?? '',
  fleet: {
    involved: !!c.fleet?.involved,
    driverName: c.fleet?.driverName ?? '',
    vehicle: c.fleet?.vehicle ?? '',
    changedAt: c.fleet?.changedAt ?? null,
    checkedAt: c.fleet?.checkedAt ?? null,
    checkedByName: c.fleet?.checkedByName ?? '',
  },
});

// ── opening and closing ──────────────────────────────────────────────────────

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The vehicles' labels by id ("KL 11 AB 1234 · Innova"). */
const vehicleLabels = async (ids) => {
  const ok = [...new Set(ids.filter((x) => mongoose.isValidObjectId(x)))];
  if (!ok.length) return new Map();
  const rows = await Vehicle.find({ _id: { $in: ok } }).select('name registrationNumber').lean();
  return new Map(rows.map((v) => [idOf(v), [v.registrationNumber, v.name].filter(Boolean).join(' · ')]));
};

/** Fleet hears of it: an artist on leave on works with a driver / vehicle (the trip may change), or one covered (re-check who is picked up). */
const tellFleet = async ({ title, body, bookingId = null, driverEmployeeIds = [], actor = null }) => {
  try {
    const recipients = [...(await getUserIdsByRoles(['fleet_manager'])), ...(driverEmployeeIds.length ? await getUserIdsByEmployeeIds(driverEmployeeIds) : [])];
    await notify({ recipients, type: NOTIFICATION_TYPES.FLEET_RECHECK, title, body, bookingId, link: '/fleet/assignments', createdBy: actor?._id ?? null, excludeUserId: actor?._id ?? null });
  } catch (e) {
    console.error('[leave cover] fleet notification failed:', e?.message ?? e);
  }
};

/** A work with a driver / vehicle got a new artist: fleet re-checks who is picked up and where. */
const tellFleetChanged = async ({ kase, coverName, actor }) => {
  const when = (kase.days ?? []).map((d) => `${A.fmtDay(d.day)}${d.timeSet !== false && d.start ? ` ${A.fmtTime(d.start)}` : ''}`).join(', ');
  const trip = [kase.fleet?.driverName, kase.fleet?.vehicle].filter(Boolean).join(' · ');
  await tellFleet({
    title: `Pickup changed: #${kase.bookingNumber || '—'} ${kase.customerName ?? ''}`.trim(),
    body: `${coverName} replaces ${kase.employeeName || 'the artist on leave'} on ${when}${trip ? ` (${trip})` : ''}. Re-check the trip and mark it checked on Fleet → Assignments.`,
    bookingId: kase.bookingId,
    actor,
  });
};

const tellHeadsOpened = async ({ lr, cases, actor }) => {
  try {
    const n = cases.length;
    const name = lr.employeeName || 'An artist';
    const lines = C.sortCases(cases).slice(0, 3).map(C.workLine);
    await notify({
      recipients: await getUserIdsByRoles(HEAD_ROLES),
      type: NOTIFICATION_TYPES.COVER_NEEDED,
      title: `${lr.emergency ? 'Emergency leave' : 'Leave'} — ${name}: ${plural(n, 'work')} need${n === 1 ? 's' : ''} another artist`,
      body: `${lines.join(' | ')}${n > 3 ? ` … and ${n - 3} more` : ''}. Emergency cover → Find cover.`,
      link: '/booking/cover',
      createdBy: actor?._id ?? null,
      excludeUserId: actor?._id ?? null,
    });
  } catch (e) {
    console.error('[leave cover] notification failed:', e?.message ?? e);
  }
};

/**
 * Opens a cover case for each work of [leaveDoc] (an approved leave) from today on — once: a case already there is kept as it is.
 * Never throws (a leave is saved whatever happens here). → the cases opened now (plain objects).
 */
export const openCasesForLeave = async (leaveDoc, { actor = null } = {}) => {
  try {
    const lr = typeof leaveDoc?.toObject === 'function' ? leaveDoc.toObject() : leaveDoc;
    if (!lr || lr.status !== 'approved') return [];
    const leave = leaveWindowOf(lr);
    const works = await worksDuringLeave(lr.employeeId, leave);
    const fleetOf = new Map(works.map((w) => [w, C.fleetOfWork({ booking: w.booking, unitStaff: w.unit.staff })]));
    const vehicles = await vehicleLabels([...fleetOf.values()].map((f) => f.vehicleId));
    const created = [];
    for (const w of works) {
      const v = workView(w);
      const f = fleetOf.get(w);
      try {
        const doc = await CoverCase.create({
          leaveId: lr._id,
          employeeId: lr.employeeId,
          employeeName: lr.employeeName || '',
          emergency: !!lr.emergency,
          leaveReason: String(lr.reason ?? '').slice(0, 300),
          leaveFrom: leave.fromDay,
          leaveTo: leave.toDay,
          halfDay: leave.halfDay,
          bookingId: w.booking._id,
          bookingNumber: v.bookingNumber,
          customerName: v.customerName,
          unitKey: v.unitKey,
          label: v.label,
          role: v.role,
          days: v.days,
          otherDays: v.otherDays,
          firstDay: v.days[0].day,
          lastDay: v.days[v.days.length - 1].day,
          openedBy: actor?._id ?? null,
          openedByName: actor?.name ?? '',
          clientPhone: String(w.booking.phone ?? ''),
          fleet: { involved: f.involved, driverName: f.driverName, vehicle: vehicles.get(f.vehicleId) ?? '' },
        });
        created.push(doc.toObject());
      } catch (e) {
        if (e?.code !== 11000) throw e;
      }
    }
    if (created.length) await tellHeadsOpened({ lr, cases: created, actor });
    const withFleet = created.filter((c) => c.fleet?.involved);
    if (withFleet.length) {
      await tellFleet({
        title: `${lr.employeeName || 'An artist'} is on leave — ${plural(withFleet.length, 'trip')} may change`,
        body: `${C.sortCases(withFleet).slice(0, 3).map(C.workLine).join(' | ')}${withFleet.length > 3 ? ` … and ${withFleet.length - 3} more` : ''}. Don't pick her up; the Artist Head is finding another artist — you'll hear who.`,
        bookingId: withFleet.length === 1 ? withFleet[0].bookingId : null,
        actor,
      });
    }
    return created;
  } catch (e) {
    console.error('[leave cover] opening the cases failed:', e?.message ?? e);
    return [];
  }
};

/** Closes the still-open cases of a leave (cancelled / rejected). Never throws. */
export const closeCasesForLeave = async (leaveId, { outcome = 'leave_cancelled', note = 'The leave was cancelled', user = null } = {}) => {
  try {
    if (!mongoose.isValidObjectId(leaveId)) return 0;
    const r = await CoverCase.updateMany({ leaveId, status: 'open' }, { $set: { status: 'closed', outcome, closeNote: note, closedAt: new Date(), decidedBy: user?._id ?? null, decidedByName: user?.name ?? '' } });
    return r.modifiedCount ?? 0;
  } catch (e) {
    console.error('[leave cover] closing the cases failed:', e?.message ?? e);
    return 0;
  }
};

/** Brings open [cases] up to date with their bookings and leaves (closing the ones whose reason went; new days for a moved work). */
const reconcile = async (cases) => {
  const open = cases.filter((c) => c.status === 'open');
  if (!open.length) return cases;
  const today = todayIst();
  const settings = await getAllocationSettings();
  const bookingIds = [...new Set(open.map((c) => idOf(c.bookingId)))];
  const leaveIds = [...new Set(open.map((c) => idOf(c.leaveId)))];
  const [bookings, leaves] = await Promise.all([Booking.find({ _id: { $in: bookingIds } }).select(FIELDS).lean(), LeaveRequest.find({ _id: { $in: leaveIds } }).select('status').lean()]);
  const bookingBy = new Map(bookings.map((b) => [idOf(b), b]));
  const leaveBy = new Map(leaves.map((l) => [idOf(l), l.status]));
  const out = [];
  for (const c of cases) {
    // a case whose days have all passed stays as it is (missed) — there is nothing left to cover
    if (c.status !== 'open' || String(c.lastDay) < today) {
      out.push(c);
      continue;
    }
    const booking = bookingBy.get(idOf(c.bookingId)) ?? null;
    const units = booking ? A.workUnits(booking, {}, settings) : [];
    const r = C.caseOutcome({ kase: c, booking, units, leaveStatus: leaveBy.get(idOf(c.leaveId)) ?? 'deleted', isAllocatable: A.isAllocatable, today });
    if (r) {
      const status = r.outcome === 'changed_on_booking' && r.coverEmployeeId ? 'covered' : 'closed';
      const set = { status, outcome: r.outcome, closeNote: r.note, closedAt: new Date(), ...(r.coverEmployeeId ? { coverEmployeeId: r.coverEmployeeId, coverName: r.coverName } : {}) };
      if (status === 'covered' && c.fleet?.involved) Object.assign(set, { 'fleet.changedAt': new Date(), 'fleet.checkedAt': null, 'fleet.checkedByName': '' });
      const res = await CoverCase.updateOne({ _id: c._id, status: 'open' }, { $set: set });
      const merged = { ...c, ...set, fleet: c.fleet ? { ...c.fleet, ...(set['fleet.changedAt'] ? { changedAt: set['fleet.changedAt'], checkedAt: null, checkedByName: '' } : {}) } : c.fleet };
      for (const k of Object.keys(merged)) if (k.startsWith('fleet.')) delete merged[k];
      if (res.modifiedCount && status === 'covered' && c.fleet?.involved) await tellFleetChanged({ kase: merged, coverName: r.coverName ?? 'another artist', actor: null });
      out.push(merged);
      continue;
    }
    // still needs someone: the days it needs her on may have moved (a reschedule within the leave)
    const unit = C.unitOfCase(c, units);
    const [w] = C.affectedWorks([unit], c.employeeId, { fromDay: c.leaveFrom, toDay: c.leaveTo, halfDay: c.halfDay }, { fromToday: today });
    const days = (w?.days ?? []).map((d) => ({ day: d.day, start: d.start, end: d.end, half: d.half, timeSet: d.timeSet !== false, place: (c.days ?? []).find((x) => x.day === d.day)?.place ?? '' }));
    const same = days.length === (c.days ?? []).length && days.every((d, i) => d.day === c.days[i].day && d.start === c.days[i].start && d.end === c.days[i].end);
    if (w && !same) {
      const set = { days, otherDays: w.otherDays, firstDay: days[0].day, lastDay: days[days.length - 1].day, unitKey: unit.unitKey };
      await CoverCase.updateOne({ _id: c._id, status: 'open' }, { $set: set });
      out.push({ ...c, ...set });
    } else out.push(c);
  }
  return out;
};

// ── reading ──────────────────────────────────────────────────────────────────

/**
 * The cases: [status] 'open' (still needed, from today on — the soonest first) or 'done' (covered / closed in the last 30 days, and open
 * ones whose day passed). → { cases, counts: { open, urgent }, canAssign }
 */
export const listCases = async ({ user, status = 'open' }) => {
  if (!mayViewAllocation(user)) throw new AllocationRefusal('Only the Artist Head, CRM and managers see the cover list.', { status: 403 });
  const today = todayIst();
  const openNow = C.sortCases((await reconcile(await CoverCase.find({ status: 'open', lastDay: { $gte: today } }).lean())).filter((c) => c.status === 'open'));
  const counts = { open: openNow.length, urgent: openNow.filter((c) => C.isUrgent(c, today)).length };
  if (status === 'done') {
    const since = new Date(Date.now() - 30 * 86400000);
    const rows = await CoverCase.find({ $or: [{ status: { $in: ['covered', 'closed'] }, updatedAt: { $gte: since } }, { status: 'open', lastDay: { $lt: today } }] })
      .sort({ firstDay: -1, updatedAt: -1 })
      .limit(300)
      .lean();
    return { cases: rows.map((c) => caseView(c, today)), counts, canAssign: mayAllocate(user) };
  }
  return { cases: openNow.map((c) => caseView(c, today)), counts, canAssign: mayAllocate(user) };
};

/** The banner's numbers: { open, urgent, firstDay }. */
export const coverSummary = async (user) => {
  const { cases, counts } = await listCases({ user, status: 'open' });
  return { ...counts, firstDay: cases[0]?.firstDay ?? null };
};

/** The signed-in artist's emergency leaves still running, with how her works stand. → { leaves: [{ id, fromDay, toDay, halfDay, reason, open, covered }] } */
export const myCover = async (user) => {
  const emp = idOf(user?.employeeId);
  if (!mongoose.isValidObjectId(emp)) return { leaves: [] };
  const today = todayIst();
  // (a leave HR split for pay keeps its whole days in payReview.originalToDate)
  const since = istStart(today);
  const leaves = await LeaveRequest.find({ employeeId: emp, status: 'approved', emergency: true, splitOf: null, $or: [{ toDate: { $gte: since } }, { 'payReview.originalToDate': { $gte: since } }] })
    .select('fromDate toDate halfDay reason payReview.originalToDate')
    .sort({ fromDate: 1 })
    .lean();
  if (!leaves.length) return { leaves: [] };
  const cases = await reconcile(await CoverCase.find({ leaveId: { $in: leaves.map((l) => l._id) } }).lean());
  return {
    leaves: leaves.map((l) => {
      const mine = cases.filter((c) => idOf(c.leaveId) === idOf(l));
      return { id: idOf(l), ...wholeWindowOf(l), reason: l.reason ?? '', open: mine.filter((c) => c.status === 'open').length, covered: mine.filter((c) => c.status === 'covered').length };
    }),
  };
};

const openCaseOrRefuse = async (caseId) => {
  if (!mongoose.isValidObjectId(caseId)) throw new AllocationRefusal('That work was not found.', { status: 404 });
  const kase0 = await CoverCase.findById(caseId).lean();
  if (!kase0) throw new AllocationRefusal('That work was not found.', { status: 404 });
  const [kase] = await reconcile([kase0]);
  if (kase.status !== 'open') {
    const why = kase.outcome === 'covered' ? `${kase.coverName || 'Someone'} already covers it` : kase.closeNote || 'it was closed';
    throw new AllocationRefusal(`This work no longer needs cover — ${why}.`, { code: 'COVER_CLOSED' });
  }
  return kase;
};

/** The booking and the case's package in it, with the allocation state of its days (the booking itself left out of the busy time). */
const caseContext = async (kase) => {
  const booking = await Booking.findById(kase.bookingId).select(FIELDS).lean();
  if (!booking) throw new AllocationRefusal('That booking was not found.', { status: 404 });
  const settings0 = await getAllocationSettings();
  const unit0 = C.unitOfCase(kase, A.workUnits(booking, {}, settings0));
  if (!unit0) throw new AllocationRefusal('That package is no longer on the booking — refresh.', { code: 'COVER_CLOSED' });
  const loaded = await loadAllocationState({ days: unit0.days.map((d) => d.day), targets: [booking], hot: true });
  const unit = A.workUnits(booking, loaded.ctx, loaded.settings).find((u) => u.unitKey === unit0.unitKey) ?? unit0;
  return { booking, unit, ...loaded };
};

/**
 * Who could cover a case: { case, work, teams, people, canAssign }.
 * teams (a main artist's work only): every team ranked as the allocation ranks them (the artist on leave and anyone already on the work
 * left out) — { employeeId (her main artist), name, teamName, tier, reason, warnings, recommended, needsApproval }.
 * people: every other active artist (an assistant's work: artists and assistants), associates included — { employeeId, name,
 * artistRole, associate, phone, status: free | busy_day | clash | on_leave, reason }, the free first.
 */
export const coverCandidates = async (caseId, user) => {
  if (!mayViewAllocation(user)) throw new AllocationRefusal('Only the Artist Head, CRM and managers see the cover list.', { status: 403 });
  const kase = await openCaseOrRefuse(caseId);
  const { unit, state, settings } = await caseContext(kase);
  const me = idOf(kase.employeeId);
  const onWork = new Set((unit.staff ?? []).map((s) => idOf(s.employeeId)));
  let teams = [];
  if (kase.role === 'lead') {
    teams = A.rankCandidates({ unit, state, settings })
      .filter((c) => c.lead?.id && c.lead.id !== me && !onWork.has(c.lead.id))
      .map((c) => ({ employeeId: c.lead.id, name: c.lead.name, teamName: c.teamName, tier: c.tier, reason: c.reason, warnings: c.warnings.filter((w) => !/change assistant$/.test(w)), recommended: false, needsApproval: !!c.needsApproval }));
    const first = teams.findIndex((t) => t.tier !== 'blocked');
    if (first >= 0) teams[first].recommended = true;
  }
  const inTeams = new Set(teams.map((t) => t.employeeId));
  const exclude = [...new Set([me, ...onWork, ...inTeams])].filter((x) => mongoose.isValidObjectId(x));
  const roles = kase.role === 'lead' ? ['artist'] : ['artist', 'assistant'];
  const emps = await Employee.find({ status: 'active', artistRole: { $in: roles }, _id: { $nin: exclude } }).select('name phone artistRole isAssociate').lean();
  const days = unit.days.map((d) => d.day);
  const leaves = await leavesOf(emps.map(idOf), days);
  const people = C.sortPeople(
    emps.map((e) => {
      const s = C.personStatus({ unit, jobs: state.jobs.get(idOf(e)), leaves: leaves.get(idOf(e)) ?? [] });
      return { employeeId: idOf(e), name: e.name ?? '', artistRole: e.artistRole ?? '', associate: !!e.isAssociate, phone: e.phone ?? '', status: s.status, reason: s.reason };
    }),
  ).slice(0, 100);
  return {
    case: caseView(kase),
    work: { unitKey: unit.unitKey, label: unit.label, days: unit.days.map(dayView), staff: (unit.staff ?? []).filter((s) => s.roleType !== 'driver').map((s) => ({ employeeId: idOf(s.employeeId), name: s.artistName ?? '', roleType: s.roleType })) },
    teams,
    people,
    canAssign: mayAllocate(user),
  };
};

// ── covering ─────────────────────────────────────────────────────────────────

/** The booking update that puts [entry] in place of [fromId] on package [unitKey] — nothing else moves. */
export const coverStaffSet = (booking, unitKey, fromId, entry) => {
  const items = Array.isArray(booking.bookingItems) ? booking.bookingItems : [];
  if (unitKey === 'b' || items.length === 0) return { assignedStaff: C.replaceInStaff(normalizeAssignedStaff(booking.assignedStaff ?? []), fromId, entry) };
  const idx = Number(String(unitKey).slice(2));
  // a booking from before per-package staff keeps its team on the booking: every package then takes its own copy (so the other
  // packages keep her — only this one changes)
  const legacy = !items.some((i) => (i?.assignedStaff ?? []).length);
  const newItems = items.map((it, i) => {
    const own = normalizeAssignedStaff(packageStaffOf(booking, it));
    return { ...it, assignedStaff: i === idx ? C.replaceInStaff(own, fromId, entry) : own };
  });
  const set = {};
  newItems.forEach((it, i) => {
    if (i === idx || legacy) set[`bookingItems.${i}.assignedStaff`] = it.assignedStaff;
  });
  set.assignedStaff = summarizeAssignedStaff(newItems, booking.assignedStaff ?? []);
  return set;
};

const tellCovered = async ({ kase, emp, actor }) => {
  try {
    const brief = `#${kase.bookingNumber || '—'} ${kase.customerName ?? ''}`.trim();
    const when = (kase.days ?? []).map((d) => `${A.fmtDay(d.day)}${d.timeSet !== false && d.start ? ` ${A.fmtTime(d.start)}` : ''}`).join(', ');
    const also = (kase.otherDays ?? []).length ? ` (also ${kase.otherDays.map(A.fmtDay).join(', ')})` : '';
    const as = kase.role === 'lead' ? 'main artist' : 'assistant';
    await notify({ recipients: await getUserIdsByEmployeeIds([idOf(emp)]), type: NOTIFICATION_TYPES.ARTIST_ASSIGNED, title: 'A new work for you — cover', body: `${brief} · ${when}${also} — as ${as}, covering for ${kase.employeeName || 'an artist'} (on leave). Open My Works for the time and place.`, bookingId: kase.bookingId, link: '/works', excludeUserId: actor?._id });
    await notify({ recipients: await getUserIdsByEmployeeIds([idOf(kase.employeeId)]), type: NOTIFICATION_TYPES.ARTIST_UNASSIGNED, title: 'Your work is covered', body: `${brief} (${when}) — ${emp.name} covers it while you are on leave.`, bookingId: kase.bookingId, link: '/works', excludeUserId: actor?._id, copyAdmins: false });
    await notify({ recipients: await getUserIdsByRoles(HEAD_ROLES), type: NOTIFICATION_TYPES.COVER_DONE, title: `Covered: ${brief}`, body: `${emp.name} replaces ${kase.employeeName || 'the artist on leave'} (${as}) on ${when}.`, bookingId: kase.bookingId, link: '/booking/cover', excludeUserId: actor?._id });
  } catch (e) {
    console.error('[leave cover] notification failed:', e?.message ?? e);
  }
};

/**
 * Puts [employeeId] on the case's work in place of the artist on leave. A clash, a leave, or a slot past the plan (an EXTRA, from
 * someone who can't OK it) is answered 409 ARTIST_CONFLICT unless [confirmConflicts]. → { case, warnings }
 */
export const assignCover = async ({ caseId, employeeId, user, confirmConflicts = false }) => {
  if (!mayAllocate(user)) throw new AllocationRefusal('Only the CRM team, the Artist Head or a manager can change who works a booking.', { status: 403 });
  const kase = await openCaseOrRefuse(caseId);
  if (!mongoose.isValidObjectId(employeeId)) throw new AllocationRefusal('Choose who covers it.', { status: 400 });
  const emp = await Employee.findById(employeeId).select('name phone specialization works type status artistRole isAssociate').lean();
  if (!emp || emp.status !== 'active') throw new AllocationRefusal('That artist was not found (or is not active).', { status: 400 });
  if (idOf(emp) === idOf(kase.employeeId)) throw new AllocationRefusal(`${emp.name} is the one on leave.`, { status: 400 });
  if (kase.role === 'lead' && emp.artistRole !== 'artist') throw new AllocationRefusal(`${emp.name} is not an artist — a main artist's work needs an artist.`, { status: 400 });
  const { booking, unit, state, teams, settings } = await caseContext(kase);
  if ((staffByUnit(booking).get(unit.unitKey) ?? []).some((s) => idOf(s.employeeId) === idOf(emp))) throw new AllocationRefusal(`${emp.name} is already on this work.`, { status: 400 });

  // the check — the same rules as the allocation (a team's main artist) or a plain clash / leave check (anyone else)
  const problems = [];
  const warnings = [];
  const team = kase.role === 'lead' ? teams.find((t) => t.lead.id === idOf(emp)) : null;
  if (team) {
    for (const nj of unit.days) {
      const v = A.evaluateTeamDay({ team, unit, nj, state, settings });
      if (v.tier === 'blocked') problems.push(`${emp.name}: ${v.reason}`);
      else if (v.tier === 'extra') (mayApproveExtra(user) ? warnings : problems).push(`${emp.name}: ${v.fullReason} on ${A.fmtDay(nj.day)} — this takes an EXTRA slot${mayApproveExtra(user) ? '' : " (it waits for the Artist Head's OK)"}`);
      else if (v.tier === 'far') warnings.push(`${emp.name}: ${v.reason}`);
    }
  } else {
    const leaves = await leavesOf([idOf(emp)], unit.days.map((d) => d.day));
    const s = C.personStatus({ unit, jobs: state.jobs.get(idOf(emp)), leaves: leaves.get(idOf(emp)) ?? [] });
    if (s.status === 'clash' || s.status === 'on_leave') problems.push(`${emp.name}: ${s.reason}`);
    else if (s.status === 'busy_day') warnings.push(`${emp.name}: ${s.reason}`);
  }
  if (problems.length && !confirmConflicts) {
    throw new AllocationRefusal(`${problems.join(' · ')}. Confirm to assign anyway.`, { code: 'ARTIST_CONFLICT', extra: { problems, warnings } });
  }

  // the swap — only if nobody changed the booking since it was read
  const set = coverStaffSet(booking, unit.unitKey, kase.employeeId, C.coverEntry(emp, kase.role));
  const res = await Booking.updateOne({ _id: booking._id, updatedAt: booking.updatedAt }, { $set: set });
  if (!res.matchedCount) throw new AllocationRefusal('Someone changed this booking a moment ago — open it again.', { code: 'BOOKING_CHANGED' });
  const after = await Booking.findById(booking._id).select(FIELDS).lean();
  try {
    await syncAllocationsForBooking(after, { user, source: 'cover' });
  } catch (e) {
    console.error('[leave cover] allocation rows not updated:', e?.message ?? e);
  }
  const fleetSet = kase.fleet?.involved ? { 'fleet.changedAt': new Date(), 'fleet.checkedAt': null, 'fleet.checkedByName': '' } : {};
  await CoverCase.updateOne(
    { _id: kase._id, status: 'open' },
    { $set: { status: 'covered', outcome: 'covered', coverEmployeeId: emp._id, coverName: emp.name ?? '', closedAt: new Date(), closeNote: '', decidedBy: user?._id ?? null, decidedByName: user?.name ?? '', ...fleetSet } },
  );
  await tellCovered({ kase, emp, actor: user });
  if (kase.fleet?.involved) await tellFleetChanged({ kase, coverName: emp.name ?? 'Another artist', actor: user });
  return { case: caseView(await CoverCase.findById(kase._id).lean()), warnings };
};

/** Marks a case handled without a swap here (the client moved the work, a stand-in was arranged outside the ERP…). [note] says how. */
export const closeCase = async ({ caseId, note, user }) => {
  if (!mayAllocate(user)) throw new AllocationRefusal('Only the CRM team, the Artist Head or a manager can close it.', { status: 403 });
  const n = String(note ?? '').trim();
  if (n.length < 3) throw new AllocationRefusal('Say how it was handled.', { status: 400 });
  if (!mongoose.isValidObjectId(caseId)) throw new AllocationRefusal('That work was not found.', { status: 404 });
  const r = await CoverCase.findOneAndUpdate({ _id: caseId, status: 'open' }, { $set: { status: 'closed', outcome: 'handled', closeNote: n.slice(0, 300), closedAt: new Date(), decidedBy: user?._id ?? null, decidedByName: user?.name ?? '' } }, { new: true }).lean();
  if (!r) throw new AllocationRefusal('This work no longer needs cover — refresh.', { code: 'COVER_CLOSED' });
  return caseView(r);
};

// ── telling the client ───────────────────────────────────────────────────────

/** Records that the client was told of the change (the message itself goes from the person's own WhatsApp — never sent from here). */
export const markClientTold = async ({ caseId, user }) => {
  if (!mayAllocate(user)) throw new AllocationRefusal('Only the CRM team, the Artist Head or a manager can do this.', { status: 403 });
  if (!mongoose.isValidObjectId(caseId)) throw new AllocationRefusal('That work was not found.', { status: 404 });
  const r = await CoverCase.findOneAndUpdate({ _id: caseId, status: 'covered' }, { $set: { clientToldAt: new Date(), clientToldByName: user?.name ?? '' } }, { new: true }).lean();
  if (!r) throw new AllocationRefusal('Only a covered work can be marked "client told".', { status: 400 });
  return caseView(r);
};

// ── fleet re-check ───────────────────────────────────────────────────────────

/**
 * Fleet's list: works with a driver / vehicle whose artist is on leave (still being covered) or changed, from today on, not yet re-checked.
 * → { cases, counts: { toCheck, waiting } } — toCheck: a new artist, re-check the pickup; waiting: still finding someone.
 */
export const fleetList = async (user) => {
  if (!mayFleet(user) && !mayViewAllocation(user)) throw new AllocationRefusal('Only fleet managers see this list.', { status: 403 });
  const today = todayIst();
  const raw = await CoverCase.find({ 'fleet.involved': true, lastDay: { $gte: today }, status: { $in: ['open', 'covered'] }, 'fleet.checkedAt': null }).lean();
  const rows = C.sortCases((await reconcile(raw)).filter((c) => (c.status === 'open' || c.status === 'covered') && !c.fleet?.checkedAt));
  const views = rows.map((c) => caseView(c, today));
  return { cases: views, counts: { toCheck: views.filter((c) => c.status === 'covered').length, waiting: views.filter((c) => c.status === 'open').length } };
};

/** Fleet re-checked the trip of a covered work. */
export const fleetChecked = async ({ caseId, user }) => {
  if (!mayFleet(user)) throw new AllocationRefusal('Only fleet managers can mark a trip checked.', { status: 403 });
  if (!mongoose.isValidObjectId(caseId)) throw new AllocationRefusal('That work was not found.', { status: 404 });
  const r = await CoverCase.findOneAndUpdate({ _id: caseId, 'fleet.involved': true, status: 'covered' }, { $set: { 'fleet.checkedAt': new Date(), 'fleet.checkedByName': user?.name ?? '' } }, { new: true }).lean();
  if (!r) throw new AllocationRefusal('Only a covered work with a driver or vehicle can be marked checked — the artist may not be chosen yet.', { status: 400 });
  return caseView(r);
};

// ── the report ───────────────────────────────────────────────────────────────

/** Who sees the emergency leave report: the allocation viewers (Artist Head, CRM, managers), the leave desk (HR, admin). */
export const mayViewCoverReport = (user) => mayViewAllocation(user) || isLeaveDeskUser(user);

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/**
 * Emergency leaves that start in [from..to] (India days) per artist, with how their works went — { from, to, totals, artists }.
 * [employeeId] narrows it to one person (the evaluation's hint).
 */
export const coverReport = async ({ from, to, employeeId = null, user }) => {
  if (!mayViewCoverReport(user)) throw new AllocationRefusal('Only the Artist Head, CRM, HR and managers see this report.', { status: 403 });
  return buildCoverReport({ from, to, employeeId });
};

/** The report without the access check — for a caller that checked it its own way (the evaluation's hint: whoever may evaluate her). */
export const buildCoverReport = async ({ from, to, employeeId = null }) => {
  if (!DAY_RE.test(String(from)) || !DAY_RE.test(String(to)) || from > to) throw new AllocationRefusal('Choose the dates (from – to).', { status: 400 });
  if ((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000 > 400) throw new AllocationRefusal('Choose at most about a year.', { status: 400 });
  const q = { emergency: true, splitOf: null, status: 'approved', fromDate: { $gte: istStart(from), $lte: istEnd(to) } };
  if (employeeId) {
    if (!mongoose.isValidObjectId(employeeId)) throw new AllocationRefusal('That person was not found.', { status: 400 });
    q.employeeId = employeeId;
  }
  const leaves = await LeaveRequest.find(q).select('employeeId employeeName fromDate toDate days payReview').lean();
  const cases = leaves.length ? await reconcile(await CoverCase.find({ leaveId: { $in: leaves.map((l) => l._id) } }).lean()) : [];
  const names = new Map();
  const ids = [...new Set(leaves.map((l) => idOf(l.employeeId)))].filter((x) => mongoose.isValidObjectId(x));
  if (ids.length) for (const e of await Employee.find({ _id: { $in: ids } }).select('name').lean()) names.set(idOf(e), e.name ?? '');
  const r = C.coverReport({
    leaves: leaves.map((l) => ({ ...l, employeeName: names.get(idOf(l.employeeId)) || l.employeeName || '', fromDay: istDayKey(l.fromDate) })),
    cases,
    today: todayIst(),
  });
  return { from, to, ...r };
};
