// The HR Head dashboard's rules (pure — tests/hrHead.test.js). The records are loaded in services/hrHead.js.
// Built 2026-12-24 (the user: "Hr head need dashboard"; layout and readers chosen by the user the same day).
//
// One period is chosen (a month, or days of the user's own up to a year): it drives "joined / left", the hiring funnel and the
// HR metrics that missed their target. Everything else is read as of today: who is on staff, what is waiting, what is due soon.
// Staff = employees who are not associate artists (associates are outsource artists paid per work: counted apart).
import { DAY_MS, addDays, istDayKey } from './istDate.js';
import { lastDayKey, prevMonthKey, resolveMonth } from './financeHead.js';

export const HR_HEAD_MAX_SPAN = 366; // a custom range: at most a year
export const HR_HEAD_SOON_DAYS = 30; // probation ends, documents expire
export const HR_HEAD_WEEK_DAYS = 7; // birthdays, work anniversaries, joinings
export const HR_HEAD_TREND_MONTHS = 6;
export const HR_HEAD_LIST = 8; // names shown in a list (the count is always whole)

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayNum = (day) => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS);
const dayKey = (d) => {
  if (!d) return null;
  const t = new Date(d).getTime();
  return Number.isFinite(t) ? istDayKey(t) : null;
};
const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const nameOf = (e) => String(e?.name ?? e?.employeeName ?? '').trim() || 'Unnamed';

/** An employee counted as staff: not an associate (outsource) artist. */
export const isStaff = (e) => e?.isAssociate !== true;

/**
 * The period asked: ?from&to (IST days, at most a year, not starting after today; a last day after today is cut to today), else
 * ?month=YYYY-MM (anything else = this month). → { from, to, month, current, custom } or { error: 'days' | 'future' | 'long' }.
 */
export const resolveHrPeriod = ({ month, from, to } = {}, todayKey) => {
  if (from != null || to != null) {
    if (!DAY_RE.test(String(from ?? '')) || !DAY_RE.test(String(to ?? '')) || from > to) return { error: 'days' };
    if (from > todayKey) return { error: 'future' };
    const end = to > todayKey ? todayKey : to;
    if (dayNum(end) - dayNum(from) > HR_HEAD_MAX_SPAN) return { error: 'long' };
    return { from, to: end, month: end.slice(0, 7), current: end === todayKey, custom: true };
  }
  const m = resolveMonth(month, todayKey);
  if (m.error) return m;
  // this month runs to today: a joining dated later this month has not happened yet
  return { from: m.from, to: m.current ? todayKey : m.to, month: m.month, current: m.current, custom: false };
};

/** The day a yearly date (a birthday, a joining day) falls on in `year`: 29 Feb is kept on 28 Feb in other years. */
const onYear = (mmdd, year) => {
  if (mmdd === '02-29') {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return `${year}-${leap ? '02-29' : '02-28'}`;
  }
  return `${year}-${mmdd}`;
};

/**
 * People whose yearly date ([field]: 'dateOfBirth' | 'dateOfJoining') comes in the next [days] days, today included, soonest first.
 * Work anniversaries ([years] true) count only full years (a joining today is not an anniversary). → [{ id, name, department, day,
 * inDays, years? }]
 */
export const comingUp = (people, field, todayKey, { days = HR_HEAD_WEEK_DAYS, years = false } = {}) => {
  const year = Number(todayKey.slice(0, 4));
  const last = addDays(todayKey, days - 1);
  const out = [];
  for (const p of people) {
    const d = dayKey(p?.[field]);
    if (!d) continue;
    const mmdd = d.slice(5);
    // this year's date, or next year's when this year's has gone (late December → early January)
    let day = onYear(mmdd, year);
    if (day < todayKey) day = onYear(mmdd, year + 1);
    if (day > last) continue;
    const row = { id: idOf(p._id), name: nameOf(p), department: p.department || '', day, inDays: dayNum(day) - dayNum(todayKey) };
    if (years) {
      const n = Number(day.slice(0, 4)) - Number(d.slice(0, 4));
      if (n < 1) continue;
      row.years = n;
    }
    out.push(row);
  }
  return out.sort((a, b) => a.inDays - b.inDays || a.name.localeCompare(b.name));
};

/** Staff who joined / left in [from, to] (IST days), by dateOfJoining and exitDate. */
export const joinedLeft = (employees, from, to) => {
  const within = (d) => d !== null && d >= from && d <= to;
  const joined = employees.filter((e) => isStaff(e) && within(dayKey(e.dateOfJoining)));
  const left = employees.filter((e) => isStaff(e) && within(dayKey(e.exitDate)));
  const row = (e, field) => ({ id: idOf(e._id), name: nameOf(e), department: e.department || '', day: dayKey(e[field]) });
  return {
    joined: joined.map((e) => row(e, 'dateOfJoining')).sort((a, b) => a.day.localeCompare(b.day)),
    left: left.map((e) => row(e, 'exitDate')).sort((a, b) => a.day.localeCompare(b.day)),
  };
};

/** Joiners and leavers for the [n] months that end with `endMonth` ('YYYY-MM'), oldest first. */
export const joinersLeaversTrend = (employees, endMonth, n = HR_HEAD_TREND_MONTHS) => {
  const months = [];
  let m = endMonth;
  for (let i = 0; i < n; i += 1) {
    months.unshift(m);
    m = prevMonthKey(m);
  }
  return months.map((month) => {
    const { joined, left } = joinedLeft(employees, `${month}-01`, lastDayKey(month));
    return { month, label: `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(2, 4)}`, joined: joined.length, left: left.length };
  });
};

/** Active staff by department, the biggest first ('Unassigned' when none is set). */
export const byDepartment = (employees) => {
  const counts = new Map();
  for (const e of employees) {
    if (!isStaff(e) || e.status !== 'active') continue;
    const d = String(e.department || '').trim() || 'Unassigned';
    counts.set(d, (counts.get(d) || 0) + 1);
  }
  return [...counts.entries()].map(([department, count]) => ({ department, count })).sort((a, b) => b.count - a.count || a.department.localeCompare(b.department));
};

export const FUNNEL_STAGES = [
  ['applied', 'Applied'],
  ['screening', 'Screening'],
  ['interview', 'Interview'],
  ['offer', 'Offer'],
  ['hired', 'Hired'],
];
const STAGE_RANK = new Map(FUNNEL_STAGES.map(([k], i) => [k, i]));

/**
 * The hiring funnel of candidates who applied in [from, to]: how many reached each stage (the furthest stage a candidate ever
 * reached counts, so a candidate rejected after the interview still counts at Screening and Interview), and how many were rejected.
 */
export const hiringFunnel = (candidates, from, to) => {
  const reached = FUNNEL_STAGES.map(() => 0);
  let rejected = 0;
  for (const c of candidates) {
    const applied = dayKey(c.appliedOn ?? c.createdAt);
    if (applied === null || applied < from || applied > to) continue;
    let best = 0;
    for (const s of [c.stage, ...(c.stageHistory || []).map((h) => h?.stage)]) {
      const r = STAGE_RANK.get(String(s ?? ''));
      if (r !== undefined && r > best) best = r;
    }
    for (let i = 0; i <= best; i += 1) reached[i] += 1;
    if (c.stage === 'rejected') rejected += 1;
  }
  return { stages: FUNNEL_STAGES.map(([stage, label], i) => ({ stage, label, count: reached[i] })), rejected };
};

export const MODULE_LABELS = {
  leave: 'Leave',
  regularization: 'Attendance fixes',
  timesheet: 'Timesheets',
  reimbursement: 'Expense claims',
  travel: 'Travel',
  comp_revision: 'Pay revisions',
  probation: 'Probation',
  other: 'Other',
};

/**
 * Requests waiting in the approval inbox: the total, how many days the oldest has waited, how many are past their time limit (the
 * live step's slaHours, counted from when that step began: the step before it was decided, else the request was made), and the count
 * per kind, the biggest first.
 */
export const pendingRequests = (approvals, nowMs) => {
  const byModule = new Map();
  let oldest = null;
  let overdue = 0;
  for (const a of approvals) {
    byModule.set(a.module, (byModule.get(a.module) || 0) + 1);
    const made = new Date(a.createdAt).getTime();
    if (Number.isFinite(made) && (oldest === null || made < oldest)) oldest = made;
    const prev = (a.chain || [])[Number(a.currentLevel) - 1];
    const began = new Date(prev?.decidedAt ?? a.createdAt).getTime();
    const sla = Number(a.slaHours) > 0 ? Number(a.slaHours) : 24;
    if (Number.isFinite(began) && nowMs - began > sla * 3600000) overdue += 1;
  }
  return {
    total: approvals.length,
    oldestDays: oldest === null ? null : Math.max(0, Math.floor((nowMs - oldest) / DAY_MS)),
    overdue,
    byModule: [...byModule.entries()]
      .map(([module, count]) => ({ module, label: MODULE_LABELS[module] || 'Other', count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
  };
};

/** Approved leave that covers `todayKey` (IST days of fromDate…toDate). */
export const onLeaveOn = (leaves, todayKey) =>
  leaves.filter((l) => {
    const a = dayKey(l.fromDate);
    const b = dayKey(l.toDate) ?? a;
    return a !== null && a <= todayKey && b >= todayKey;
  });

/**
 * Today's attendance: of the staff linked to Timebox ([staff]: active, with timeboxEmployeeId), who checked in ([rows]: Timebox
 * attendance rows for today, employee.id = the Timebox id), who is on approved leave ([leaveIds]: employee ids), and who has not
 * checked in yet. Timebox keeps no late rule, so lateness is not judged.
 */
export const attendanceToday = (staff, rows, leaveIds) => {
  const inIds = new Set(rows.map((r) => String(r?.employee?.id ?? r?.employee_id ?? '')).filter(Boolean));
  const onLeave = new Set([...leaveIds].map(String));
  const checkedIn = [];
  const notIn = [];
  let leave = 0;
  for (const e of staff) {
    if (inIds.has(String(e.timeboxEmployeeId))) checkedIn.push(e);
    else if (onLeave.has(idOf(e._id))) leave += 1;
    else notIn.push({ id: idOf(e._id), name: nameOf(e), department: e.department || '' });
  }
  notIn.sort((a, b) => a.department.localeCompare(b.department) || a.name.localeCompare(b.name));
  return { expected: staff.length, checkedIn: checkedIn.length, onLeave: leave, notCheckedIn: notIn.length, notIn };
};

/** "November 2026" for 'YYYY-MM'. */
export const monthName = (month) => {
  const full = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return `${full[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
};

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The "Needs action" list from the counts the service gathers ([f]). Only what has something to do is listed, the most pressing
 * first (high, then medium, then low; each keeps the order below). Each row opens the screen where it is done ([link]).
 */
export const needsAction = (f) => {
  const rows = [];
  const add = (key, count, severity, label, detail, link) => {
    if (count > 0) rows.push({ key, count, severity, label, detail, link });
  };
  add('requests_overdue', f.requestsOverdue, 'high', `${plural(f.requestsOverdue, 'request')} past the time limit`, 'Waiting longer than their approval time', '/hr/approvals');
  add('leave_pending', f.leavePending, 'medium', `${plural(f.leavePending, 'leave request')} waiting`, 'Approve or reject', '/hr/leave');
  add('leave_pay', f.leavePayReview, 'medium', `${plural(f.leavePayReview, 'leave')} need a pay decision`, 'Paid from the balance, or loss of pay', '/hr/leave');
  add('probation_overdue', f.probationOverdue, 'high', `${plural(f.probationOverdue, 'probation')} past the end date`, 'Confirm or extend', '/staff');
  add('probation_soon', f.probationSoon, 'medium', `${plural(f.probationSoon, 'probation')} ${f.probationSoon === 1 ? 'ends' : 'end'} in ${HR_HEAD_SOON_DAYS} days`, 'Plan the review', '/staff');
  add('docs_expired', f.docsExpired, 'high', `${plural(f.docsExpired, 'document')} expired`, 'Ask for a new copy', '/hr/files');
  add('docs_soon', f.docsSoon, 'medium', `${plural(f.docsSoon, 'document')} ${f.docsSoon === 1 ? 'expires' : 'expire'} in ${HR_HEAD_SOON_DAYS} days`, 'Ask for a new copy', '/hr/files');
  add('offers_waiting', f.offersWaiting, 'medium', `${plural(f.offersWaiting, 'offer')} not answered`, 'Sent and waiting for the candidate', '/hr/recruitment');
  add('onboarding_late', f.onboardingLate, 'high', `${plural(f.onboardingLate, 'onboarding')} with late tasks`, 'Tasks past their due date', '/hr/onboarding');
  add('joining_soon', f.joiningSoon, 'low', `${plural(f.joiningSoon, 'joining')} in the next ${HR_HEAD_WEEK_DAYS} days`, 'Get the desk, login and kit ready', '/hr/onboarding');
  add('exits_past', f.exitsPast, 'high', `${plural(f.exitsPast, 'exit')} past the last working day`, 'Finish the clearance and settlement', '/hr/offboarding');
  add('exits_open', f.exitsOpen, 'low', `${plural(f.exitsOpen, 'exit')} in progress`, 'Clearance not finished', '/hr/offboarding');
  if (f.payrollMonth) {
    if (f.payrollMade === 0) {
      add('payroll_missing', 1, 'high', `${monthName(f.payrollMonth)} salaries not made yet`, 'Make the payroll', '/hr/salaries');
    } else {
      add('payroll_drafts', f.payrollDrafts, 'high', `${plural(f.payrollDrafts, `${monthName(f.payrollMonth)} salary`, `${monthName(f.payrollMonth)} salaries`)} not approved`, 'Still in draft', '/hr/salaries');
    }
  }
  if (f.evaluationMonth) {
    add('evaluations', f.evaluationsMissing, 'low', `${plural(f.evaluationsMissing, 'evaluation')} not done for ${monthName(f.evaluationMonth)}`, '5-Pillar scorecard', '/hr/evaluation');
  }
  add('grievances', f.grievancesOpen, 'medium', `${plural(f.grievancesOpen, 'open grievance')}`, 'Open or in review', '/hr/grievance');
  const rank = { high: 0, medium: 1, low: 2 };
  return rows.map((r, i) => ({ ...r, i })).sort((a, b) => rank[a.severity] - rank[b.severity] || a.i - b.i).map(({ i, ...r }) => r);
};

/** The probation counts: confirmed-or-not is read from employmentStatus 'probation'. → { overdue, soon, rows } */
export const probationDue = (employees, todayKey, days = HR_HEAD_SOON_DAYS) => {
  const last = addDays(todayKey, days);
  const rows = [];
  for (const e of employees) {
    if (!isStaff(e) || e.status !== 'active' || e.employmentStatus !== 'probation') continue;
    const end = dayKey(e.probationEndDate);
    if (end === null || end > last) continue;
    rows.push({ id: idOf(e._id), name: nameOf(e), department: e.department || '', day: end, overdue: end < todayKey });
  }
  rows.sort((a, b) => a.day.localeCompare(b.day));
  return { overdue: rows.filter((r) => r.overdue).length, soon: rows.filter((r) => !r.overdue).length, rows };
};

/** Documents of active people that expired, or expire within [days]. → { expired, soon } */
export const documentsDue = (docs, todayKey, days = HR_HEAD_SOON_DAYS) => {
  const last = addDays(todayKey, days);
  let expired = 0;
  let soon = 0;
  for (const d of docs) {
    const day = dayKey(d.expiresOn);
    if (day === null || day > last) continue;
    if (day < todayKey) expired += 1;
    else soon += 1;
  }
  return { expired, soon };
};

/** Onboardings still running that have a task past its due date (not ticked). */
export const lateOnboardings = (onboardings, todayKey) =>
  onboardings.filter((o) => (o.tasks || []).some((t) => !t.done && dayKey(t.dueDate) !== null && dayKey(t.dueDate) < todayKey));

/** Joinings in the next [days] days, today included: running onboardings by joiningDate. */
export const joiningSoon = (onboardings, todayKey, days = HR_HEAD_WEEK_DAYS) => {
  const last = addDays(todayKey, days - 1);
  return onboardings
    .map((o) => ({ id: idOf(o.employeeId), name: nameOf(o), department: o.department || '', role: o.role || '', day: dayKey(o.joiningDate) }))
    .filter((o) => o.day !== null && o.day >= todayKey && o.day <= last)
    .sort((a, b) => a.day.localeCompare(b.day) || a.name.localeCompare(b.name));
};

/** The month whose payroll and evaluations are due now: the month before today's. */
export const lastMonthOf = (todayKey) => prevMonthKey(todayKey.slice(0, 7));
