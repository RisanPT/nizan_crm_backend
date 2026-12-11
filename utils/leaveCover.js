// LEAVE COVER — the rules (pure; tests/leaveCover.test.js). The database half: services/leaveCover.js.
//
// When an artist is on leave on a day she has a work (as its main artist or an assistant), that work needs someone else: a "cover case".
// An EMERGENCY leave (2026-12-07, the user's go-ahead on the recommended design) is raised on the day or the day before — by the artist
// from My Works, or for her by the Artist Head / CRM after her call — and counts as approved at once, so she is blocked for new works
// straight away and her works open cover cases. A planned leave opens them when it is approved. HR settles the pay later (Phase 2).

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The longest an emergency leave runs (a longer absence is an ordinary leave). */
export const EMERGENCY_MAX_DAYS = 7;

const dayMs = (day) => Date.parse(`${day}T00:00:00Z`);
const plusDays = (day, n) => new Date(dayMs(day) + n * 86400000).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((dayMs(b) - dayMs(a)) / 86400000);

/** A leave's half as a work half: 'first' → morning, 'second' → evening, else null (the whole day). */
export const leaveHalf = (halfDay) => (halfDay === 'first' ? 'morning' : halfDay === 'second' ? 'evening' : null);

/** Does leave [leave] ({ fromDay, toDay, halfDay }) take her off a work on [day] in [half]? */
export const leaveHits = (leave, day, half) => {
  if (!leave || !DAY.test(String(day ?? ''))) return false;
  if (day < leave.fromDay || day > leave.toDay) return false;
  const h = leaveHalf(leave.halfDay);
  return !h || h === half;
};

/**
 * The dates of an emergency leave, checked: it starts today or tomorrow (India time), ends on or after its start, runs at most
 * EMERGENCY_MAX_DAYS days, and a half day is one day. → { ok: true, fromDay, toDay, halfDay } | { ok: false, message }.
 */
export const checkEmergencyDates = ({ fromDay, toDay, halfDay = 'none', today }) => {
  const from = String(fromDay ?? '').slice(0, 10);
  const to = String(toDay || fromDay || '').slice(0, 10);
  if (!DAY.test(from) || !DAY.test(to)) return { ok: false, message: 'Choose the leave dates.' };
  if (from < today) return { ok: false, message: 'An emergency leave starts today or tomorrow — for a past day, apply leave in HR → Leave.' };
  if (from > plusDays(today, 1)) return { ok: false, message: 'An emergency leave starts today or tomorrow — for a later day, apply leave in HR → Leave.' };
  if (to < from) return { ok: false, message: 'The last day cannot be before the first.' };
  if (daysBetween(from, to) + 1 > EMERGENCY_MAX_DAYS) return { ok: false, message: `An emergency leave runs at most ${EMERGENCY_MAX_DAYS} days — for a longer one, apply leave in HR → Leave.` };
  const HALF = { first_half: 'first', second_half: 'second', morning: 'first', evening: 'second' };
  const half = HALF[halfDay] ?? (['first', 'second'].includes(halfDay) ? halfDay : 'none');
  if (half !== 'none' && from !== to) return { ok: false, message: 'A half-day leave is for one day.' };
  return { ok: true, fromDay: from, toDay: to, halfDay: half };
};

/**
 * Her works that [leave] takes her off, from a booking's work units (utils/artistAllocation.js workUnits). → [{ unit, role, days,
 * otherDays }] — [days] the unit's days the leave hits, [otherDays] its days outside the leave (the person who covers takes those too:
 * a package keeps one team). A driver is the fleet's business, not a cover case. [fromToday] — days before it are left out.
 */
export const affectedWorks = (units, employeeId, leave, { fromToday = '' } = {}) => {
  const me = idOf(employeeId);
  const out = [];
  for (const unit of units ?? []) {
    const mine = (unit.staff ?? []).find((s) => idOf(s?.employeeId) === me && s?.roleType !== 'driver');
    if (!mine) continue;
    const days = (unit.days ?? []).filter((d) => (!fromToday || d.day >= fromToday) && leaveHits(leave, d.day, d.half));
    if (!days.length) continue;
    const hit = new Set(days.map((d) => d.day));
    out.push({ unit, role: mine.roleType === 'lead' ? 'lead' : 'assistant', days, otherDays: (unit.days ?? []).map((d) => d.day).filter((d) => !hit.has(d)) });
  }
  return out;
};

const fmt12 = (hhmm) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm ?? ''));
  if (!m) return '';
  const h = Number(m[1]);
  return `${h % 12 === 0 ? 12 : h % 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
};
const overlaps = (a, b) => a.startMin < b.endMin && b.startMin < a.endMin;

/**
 * How free one person is for [unit] (every day of it — the package keeps one team): [jobs] = Map(day → [job]) of her OTHER bookings
 * (jobsByEmployee), [leaves] = [{ fromDay, toDay, halfDay }]. → { status: 'free' | 'busy_day' | 'clash' | 'on_leave', reason }.
 * 'busy_day' — another work that day, not at the same time (the coordinator weighs the drive).
 */
export const personStatus = ({ unit, jobs, leaves = [] }) => {
  let busy = null;
  for (const d of unit?.days ?? []) {
    const leave = (leaves ?? []).find((l) => leaveHits(l, d.day, d.half));
    if (leave) return { status: 'on_leave', reason: `On leave on ${d.day}` };
    const others = (jobs?.get?.(d.day) ?? []).filter((j) => j.bookingId !== unit.bookingId);
    const clash = others.find((j) => overlaps(j, d));
    if (clash) return { status: 'clash', reason: `Already on #${clash.bookingNumber || '—'} ${fmt12(clash.start)}–${fmt12(clash.end)}` };
    if (!busy && others.length) {
      const j = others[0];
      busy = { status: 'busy_day', reason: `Has #${j.bookingNumber || '—'} at ${fmt12(j.start)}${j.place?.label ? ` (${j.place.label})` : ''} that day` };
    }
  }
  return busy ?? { status: 'free', reason: 'Free that day' };
};

const STATUS_ORDER = ['free', 'busy_day', 'clash', 'on_leave'];
/** People for a cover, best first: free, then busy that day, then clashing, then on leave; in-house before associates; by name. */
export const sortPeople = (people) =>
  [...people].sort(
    (a, b) =>
      STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) ||
      Number(!!a.associate) - Number(!!b.associate) ||
      String(a.name ?? '').localeCompare(String(b.name ?? '')),
  );

/** A staff entry for [employee] as [roleType] — the same shape as a booking save writes (utils/bookingStaff.js). */
export const coverEntry = (employee, roleType) => {
  const works = Array.isArray(employee?.works) ? [...new Set(employee.works.map((w) => String(w ?? '').trim()).filter(Boolean))] : [];
  const spec = String(employee?.specialization ?? '').trim();
  return {
    employeeId: employee?._id ?? employee?.id,
    artistName: employee?.name ?? '',
    role: roleType === 'lead' ? 'Lead Artist' : 'Assistant',
    specialization: spec || works[0] || (roleType === 'lead' ? 'Lead Artist' : 'Assistant'),
    works: works.length ? works : spec ? [spec] : [],
    phone: employee?.phone ?? '',
    type: employee?.type ?? '',
    roleType,
  };
};

/** [staff] with [fromId]'s entry replaced by [entry] in its place (same role); nothing else on it moves. */
export const replaceInStaff = (staff, fromId, entry) => {
  const from = idOf(fromId);
  const to = idOf(entry?.employeeId);
  const out = [];
  for (const s of staff ?? []) {
    const id = idOf(s?.employeeId);
    if (id === to) continue; // never twice on one package
    out.push(id === from ? { ...entry, roleType: s.roleType === 'lead' ? 'lead' : entry.roleType } : s);
  }
  return out;
};

/** A case's package among a booking's units: its key, else one with the same name she is on (a package moved up or down the list). */
export const unitOfCase = (kase, units) => {
  const me = idOf(kase?.employeeId);
  return (units ?? []).find((u) => u.unitKey === kase?.unitKey && u.label === kase?.label) ?? (units ?? []).find((u) => u.label === kase?.label && (u.staff ?? []).some((s) => idOf(s?.employeeId) === me)) ?? null;
};

/**
 * What became of an open case since it was opened — null while it still needs someone. [booking] (null when gone), [units] its work
 * units, [leaveStatus] the leave's status now, [today] India-time day. → null | { outcome, note, coverEmployeeId?, coverName? }
 */
export const caseOutcome = ({ kase, booking, units, leaveStatus, isAllocatable, today = '' }) => {
  if (leaveStatus && leaveStatus !== 'approved') return { outcome: 'leave_cancelled', note: `The leave was ${leaveStatus}` };
  if (!booking) return { outcome: 'booking_cancelled', note: 'The booking was deleted' };
  if (isAllocatable && !isAllocatable(booking)) return { outcome: 'booking_cancelled', note: `The booking is ${booking.status}` };
  const me = idOf(kase.employeeId);
  const leave = { fromDay: kase.leaveFrom, toDay: kase.leaveTo, halfDay: kase.halfDay };
  const unit = unitOfCase(kase, units);
  if (!unit) return { outcome: 'work_moved', note: 'The package is no longer on the booking' };
  const mine = (unit.staff ?? []).find((s) => idOf(s?.employeeId) === me && s?.roleType !== 'driver');
  if (!mine) {
    const now = (unit.staff ?? []).find((s) => s?.roleType === (kase.role === 'lead' ? 'lead' : 'assistant') && idOf(s?.employeeId) !== me);
    return { outcome: 'changed_on_booking', note: now ? `${now.artistName || 'Someone else'} was put on it on the booking` : 'She was taken off it on the booking', coverEmployeeId: now ? idOf(now.employeeId) : null, coverName: now?.artistName ?? '' };
  }
  if (!(unit.days ?? []).some((d) => d.day >= (today || kase.firstDay) && leaveHits(leave, d.day, d.half))) return { outcome: 'work_moved', note: 'The work moved off her leave days' };
  return null;
};

/** Needs someone soon: its first day is today or tomorrow. */
export const isUrgent = (kase, today) => !!kase?.firstDay && kase.firstDay <= plusDays(today, 1);

/** Open cases in the order to work them: soonest day, then the earliest start. */
export const sortCases = (cases) =>
  [...cases].sort((a, b) => String(a.firstDay).localeCompare(String(b.firstDay)) || String(a.days?.[0]?.start ?? '').localeCompare(String(b.days?.[0]?.start ?? '')) || String(a.bookingNumber ?? '').localeCompare(String(b.bookingNumber ?? '')));

/** One line per work for a notification: "#BK-12 Asha · 12 Dec 9:00 AM · main artist". */
export const workLine = (w) => {
  const d = w.days?.[0];
  const day = d?.day ? new Date(`${d.day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '';
  return [`#${w.bookingNumber || '—'} ${w.customerName ?? ''}`.trim(), [day, fmt12(d?.start)].filter(Boolean).join(' '), w.role === 'lead' ? 'main artist' : 'assistant'].filter(Boolean).join(' · ');
};

// ── PHASE 2 (2026-12-07): HR's pay review, the fleet flag, the report ───────────────────────────────────────────────────────────────

/**
 * HR's pay review of an emergency leave: which of its working days are paid from a leave type's balance — the FIRST ones, as many as
 * the balance covers (each year its own balance) — and which are loss of pay (the rest). [available]: { 'YYYY': days left } or null (a
 * type without a quota: every day paid). [per]: 1, or 0.5 for a half-day leave. → { paid: [days], lop: [days], paidDays, lopDays }
 */
export const splitPay = ({ workingDays = [], per = 1, available = null }) => {
  const left = available ? { ...available } : null;
  let i = 0;
  for (; i < workingDays.length; i += 1) {
    if (!left) continue;
    const y = String(workingDays[i]).slice(0, 4);
    if (!((Number(left[y]) || 0) >= per)) break;
    left[y] -= per;
  }
  const paid = workingDays.slice(0, i);
  const lop = workingDays.slice(i);
  return { paid, lop, paidDays: paid.length * per, lopDays: lop.length * per };
};

/** A driver or a vehicle on the work: the package's driver, else the booking's own. → { involved, driverName, vehicleId } */
export const fleetOfWork = ({ booking, unitStaff = [] }) => {
  const driver = (unitStaff ?? []).find((s) => s?.roleType === 'driver') ?? (booking?.assignedStaff ?? []).find((s) => s?.roleType === 'driver') ?? null;
  const vehicleId = booking?.vehicleId ? idOf(booking.vehicleId) : '';
  return { involved: !!driver || !!booking?.driverId || !!vehicleId, driverName: driver?.artistName || booking?.driverName || '', vehicleId };
};

/** Minutes from a case opening to its cover (a covered case), else null. */
export const minutesToCover = (c) => {
  if (c?.status !== 'covered' || !c.createdAt || !c.closedAt) return null;
  return Math.max(0, Math.round((new Date(c.closedAt).getTime() - new Date(c.createdAt).getTime()) / 60000));
};

/** How a case stands for the report: covered | handled | missed | open | dropped (its reason went: leave cancelled, work moved…). */
export const caseResult = (c, today) => {
  if (c?.status === 'covered') return 'covered';
  if (c?.status === 'open') return String(c.lastDay) < today ? 'missed' : 'open';
  return c?.outcome === 'handled' ? 'handled' : 'dropped';
};

const mean = (xs) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

/**
 * The emergency-leave report. [leaves]: the emergency leaves (the whole leave — not a split's loss-of-pay part), [cases]: their cover
 * cases. → { totals, artists: [{ employeeId, name, leaves, days, lopDays, payPending, works, covered, handled, missed, open, dropped,
 * clientTold, avgCoverMinutes, lastDay }] } — the most leaves first.
 */
export const coverReport = ({ leaves = [], cases = [], today = '' }) => {
  const blank = (employeeId, name) => ({ employeeId, name, leaves: 0, days: 0, lopDays: 0, payPending: 0, works: 0, covered: 0, handled: 0, missed: 0, open: 0, dropped: 0, clientTold: 0, minutes: [], lastDay: '' });
  const by = new Map();
  const row = (id, name) => {
    if (!by.has(id)) by.set(id, blank(id, name));
    const r = by.get(id);
    if (!r.name && name) r.name = name;
    return r;
  };
  for (const l of leaves) {
    const r = row(idOf(l.employeeId), l.employeeName ?? '');
    r.leaves += 1;
    r.days += Number(l.payReview?.originalDays ?? l.days) || 0;
    if (l.payReview?.status === 'done') r.lopDays += Number(l.payReview.lopDays) || 0;
    else r.payPending += 1;
    const day = l.fromDay ?? '';
    if (day > r.lastDay) r.lastDay = day;
  }
  for (const c of cases) {
    const r = row(idOf(c.employeeId), c.employeeName ?? '');
    r.works += 1;
    r[caseResult(c, today)] += 1;
    if (c.clientToldAt) r.clientTold += 1;
    const m = minutesToCover(c);
    if (m != null) r.minutes.push(m);
  }
  const artists = [...by.values()]
    .map(({ minutes, ...r }) => ({ ...r, avgCoverMinutes: mean(minutes) }))
    .sort((a, b) => b.leaves - a.leaves || b.days - a.days || b.works - a.works || a.name.localeCompare(b.name));
  const sum = (k) => artists.reduce((a, r) => a + (Number(r[k]) || 0), 0);
  const allMinutes = cases.map(minutesToCover).filter((m) => m != null);
  const totals = { artists: artists.length, ...Object.fromEntries(['leaves', 'days', 'lopDays', 'payPending', 'works', 'covered', 'handled', 'missed', 'open', 'dropped', 'clientTold'].map((k) => [k, sum(k)])), avgCoverMinutes: mean(allMinutes) };
  return { totals, artists };
};
