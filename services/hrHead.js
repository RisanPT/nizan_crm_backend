// The HR Head dashboard's figures (GET /api/hr-head/*). Read only: every query is a find / count with .lean(). The rules are in
// utils/hrHead.js; who may read it is in controllers/hrHeadController.js.
import ApprovalRequest from '../models/ApprovalRequest.js';
import Candidate from '../models/Candidate.js';
import Employee from '../models/Employee.js';
import EmployeeDocument from '../models/EmployeeDocument.js';
import Grievance from '../models/Grievance.js';
import JobPost from '../models/JobPost.js';
import LeaveRequest from '../models/LeaveRequest.js';
import Offboarding from '../models/Offboarding.js';
import Offer from '../models/Offer.js';
import Onboarding from '../models/Onboarding.js';
import PerformanceEvaluation from '../models/PerformanceEvaluation.js';
import Salary from '../models/Salary.js';
import { computeMetrics } from './hrMetrics.js';
import { loadMetricData } from './hrMetricData.js';
import { timeboxFetch, timeboxMode } from './timeboxClient.js';
import { DAY_MS, addDays, istDayKey, istEnd, istStart } from '../utils/istDate.js';
import {
  HR_HEAD_LIST,
  HR_HEAD_SOON_DAYS,
  attendanceToday,
  byDepartment,
  comingUp,
  documentsDue,
  hiringFunnel,
  isStaff,
  joinedLeft,
  joinersLeaversTrend,
  joiningSoon,
  lastMonthOf,
  lateOnboardings,
  needsAction,
  onLeaveOn,
  pendingRequests,
  probationDue,
  resolveHrPeriod,
} from '../utils/hrHead.js';

export class HrHeadError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const PERIOD_ERRORS = {
  days: 'Choose a first and a last day (YYYY-MM-DD), the first not after the last.',
  future: 'Those days have not come yet.',
  long: 'Choose a year or less.',
};

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const PIPELINE = ['applied', 'screening', 'interview', 'offer'];

/**
 * The dashboard, except today's attendance (/today, which waits on Timebox). [now] is a test hook. [seeConfidential]: confidential
 * grievances are counted only for the logins that may read them (admin / manager / hr — controllers/grievanceController.js).
 */
export const hrHeadSummary = async ({ month, from, to, now = new Date(), seeConfidential = false } = {}) => {
  const today = istDayKey(now);
  const period = resolveHrPeriod({ month, from, to }, today);
  if (period.error) throw new HrHeadError(400, PERIOD_ERRORS[period.error]);
  const payMonth = lastMonthOf(today);
  const [payYear, payMon] = payMonth.split('-').map(Number);
  const soonEnd = istEnd(addDays(today, HR_HEAD_SOON_DAYS));

  const [employees, approvals, leavePending, leavePayReview, docs, offersWaiting, onboardings, offboardings, posts, pipeline, candidates, salaries, evaluated, grievancesOpen, metricData] =
    await Promise.all([
      Employee.find({})
        .select('name department status isAssociate dateOfJoining exitDate dateOfBirth employmentStatus probationEndDate timeboxEmployeeId')
        .lean(),
      ApprovalRequest.find({ status: 'pending' }).select('module createdAt slaHours currentLevel chain.decidedAt').lean(),
      LeaveRequest.countDocuments({ status: 'pending' }),
      LeaveRequest.countDocuments({ 'payReview.status': 'pending' }),
      EmployeeDocument.find({ expiresOn: { $ne: null, $lte: soonEnd } }).select('employeeId expiresOn').lean(),
      Offer.countDocuments({ status: 'sent' }),
      Onboarding.find({ status: 'in_progress' }).select('employeeId employeeName department role joiningDate tasks.done tasks.dueDate').lean(),
      Offboarding.find({ status: 'in_progress' }).select('lastWorkingDay').lean(),
      JobPost.find({ status: 'open' }).select('openings').lean(),
      Candidate.countDocuments({ stage: { $in: PIPELINE } }),
      Candidate.find({ appliedOn: { $gte: istStart(period.from), $lte: istEnd(period.to) } }).select('stage stageHistory.stage appliedOn').lean(),
      Salary.find({ month: payMon, year: payYear, status: { $ne: 'cancelled' } }).select('status').lean(),
      PerformanceEvaluation.distinct('employeeId', { month: payMon, year: payYear }),
      Grievance.countDocuments({ status: { $in: ['open', 'in_review'] }, ...(seeConfidential ? {} : { confidential: { $ne: true } }) }),
      loadMetricData({}),
    ]);

  const active = employees.filter((e) => e.status === 'active');
  const activeStaff = active.filter(isStaff);
  const activeIds = new Set(active.map((e) => idOf(e._id)));
  const { joined, left } = joinedLeft(employees, period.from, period.to);
  const requests = pendingRequests(approvals, now.getTime());
  const probation = probationDue(employees, today);
  const documents = documentsDue(docs.filter((d) => activeIds.has(idOf(d.employeeId))), today);
  const joinings = joiningSoon(onboardings, today);
  const evaluatedIds = new Set(evaluated.map(String));

  const metrics = computeMetrics(metricData, { from: istStart(period.from).getTime(), to: istEnd(period.to).getTime() });
  const measured = metrics.filter((m) => m.status === 'met' || m.status === 'missed');

  return {
    period,
    asOf: today,
    staff: {
      active: activeStaff.length,
      associates: active.length - activeStaff.length,
      joined: joined.length,
      left: left.length,
      joinedList: joined.slice(0, HR_HEAD_LIST),
      leftList: left.slice(0, HR_HEAD_LIST),
    },
    requests,
    hiring: {
      openPosts: posts.length,
      openings: posts.reduce((s, p) => s + Math.max(Number(p.openings) || 0, 0), 0),
      inPipeline: pipeline,
      offersWaiting,
      funnel: hiringFunnel(candidates, period.from, period.to),
    },
    actions: needsAction({
      requestsOverdue: requests.overdue,
      leavePending,
      leavePayReview,
      probationOverdue: probation.overdue,
      probationSoon: probation.soon,
      docsExpired: documents.expired,
      docsSoon: documents.soon,
      offersWaiting,
      onboardingLate: lateOnboardings(onboardings, today).length,
      joiningSoon: joinings.length,
      exitsPast: offboardings.filter((o) => o.lastWorkingDay && istDayKey(o.lastWorkingDay) < today).length,
      exitsOpen: offboardings.filter((o) => !o.lastWorkingDay || istDayKey(o.lastWorkingDay) >= today).length,
      payrollMonth: payMonth,
      payrollMade: salaries.length,
      payrollDrafts: salaries.filter((s) => s.status === 'draft').length,
      evaluationMonth: payMonth,
      evaluationsMissing: activeStaff.filter((e) => !evaluatedIds.has(idOf(e._id))).length,
      grievancesOpen,
    }),
    upcoming: {
      birthdays: comingUp(activeStaff, 'dateOfBirth', today),
      anniversaries: comingUp(activeStaff, 'dateOfJoining', today, { years: true }),
      joinings,
      probation: probation.rows.slice(0, HR_HEAD_LIST),
    },
    trend: joinersLeaversTrend(employees, period.month),
    departments: byDepartment(employees),
    metrics: {
      measured: measured.length,
      met: measured.filter((m) => m.status === 'met').length,
      missed: metrics
        .filter((m) => m.status === 'missed')
        .map((m) => ({ key: m.key, label: m.label, unit: m.unit, value: m.value, target: m.target, better: m.better })),
    },
  };
};

/**
 * Today's attendance from Timebox: staff linked to Timebox who checked in, are on approved leave, or have not checked in yet. With
 * no Timebox on this server (demo data), or when Timebox cannot be reached, only the leave is given (connected: false). [fetch] /
 * [mode] are test hooks.
 */
export const hrHeadToday = async ({ now = new Date(), fetch = timeboxFetch, mode = timeboxMode } = {}) => {
  const today = istDayKey(now);
  const [employees, leaves] = await Promise.all([
    Employee.find({ status: 'active' }).select('name department isAssociate timeboxEmployeeId').lean(),
    LeaveRequest.find({
      status: 'approved',
      fromDate: { $lte: new Date(istEnd(today).getTime() + DAY_MS) },
      toDate: { $gte: new Date(istStart(today).getTime() - DAY_MS) },
    })
      .select('employeeId employeeName department leaveTypeName halfDay fromDate toDate')
      .lean(),
  ]);
  const staff = employees.filter(isStaff);
  const staffIds = new Set(staff.map((e) => idOf(e._id)));
  const leave = onLeaveOn(leaves, today)
    .filter((l) => staffIds.has(idOf(l.employeeId)))
    .map((l) => ({ id: idOf(l.employeeId), name: l.employeeName || 'Unnamed', department: l.department || '', type: l.leaveTypeName || 'Leave', halfDay: l.halfDay && l.halfDay !== 'none' ? l.halfDay : '' }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const base = { day: today, onLeave: leave.length, leave };

  if (mode() !== 'live') {
    return { ...base, connected: false, note: 'Timebox is not connected on this server, so check-ins are not shown.' };
  }
  let rows;
  try {
    const result = await fetch('attendance', { from: today, to: today });
    rows = Array.isArray(result?.data) ? result.data.filter((r) => String(r?.date ?? r?.login_time ?? '').slice(0, 10) === today) : [];
  } catch {
    return { ...base, connected: false, note: 'Timebox could not be reached just now. Try again in a minute.' };
  }
  const linked = staff.filter((e) => e.timeboxEmployeeId != null);
  const a = attendanceToday(linked, rows, leave.map((l) => l.id));
  return {
    ...base,
    connected: true,
    expected: a.expected,
    checkedIn: a.checkedIn,
    onLeaveLinked: a.onLeave,
    notCheckedIn: a.notCheckedIn,
    notIn: a.notIn.slice(0, 40),
    unlinked: staff.length - linked.length,
  };
};

