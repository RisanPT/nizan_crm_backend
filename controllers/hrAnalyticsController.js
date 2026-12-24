import asyncHandler from 'express-async-handler';
import Employee from '../models/Employee.js';
import Onboarding from '../models/Onboarding.js';
import Offboarding from '../models/Offboarding.js';
import ApprovalRequest from '../models/ApprovalRequest.js';
import Grievance from '../models/Grievance.js';
import LeaveRequest from '../models/LeaveRequest.js';
import HiringPlan from '../models/HiringPlan.js';
import JobPost from '../models/JobPost.js';
import Candidate from '../models/Candidate.js';
import Offer from '../models/Offer.js';
import { getHrScope, deptNameFilter } from '../utils/hrDeptScope.js';
import { computeMetrics } from '../services/hrMetrics.js';
import { loadMetricData } from '../services/hrMetricData.js';
import { takeSnapshot, listSnapshots } from '../services/hrMetricSnapshots.js';
import mongoose from 'mongoose';

const canView = (user) => {
  const role = String(user?.role || '').toLowerCase();
  if (role === 'admin' || role === 'manager' || role === 'hr') return true;
  if (user?.isDepartmentHead) return true;
  const perms = user?.permissions || [];
  return perms.includes('hr_analytics') || perms.includes('staff');
};

// @route GET /api/hr-analytics/summary
// HR-wide users see the whole company; a department head sees their own
// department's numbers only (and never confidential grievances).
const getSummary = asyncHandler(async (req, res) => {
  if (!canView(req.user)) { res.status(403); throw new Error('Not allowed'); }

  const scope = await getHrScope(req, ['hr_analytics']);
  const ids = scope.wide ? null : (scope.employeeIds || []);
  const objIds = ids ? ids.filter((i) => mongoose.isValidObjectId(i)).map((i) => new mongoose.Types.ObjectId(i)) : null;
  const byEmp = (field = 'employeeId') => (ids ? { [field]: { $in: ids } } : {});
  const empSelf = ids ? { _id: { $in: objIds } } : {};

  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const nextMonthStart = new Date(now.getFullYear(), now.getMonth() + 1, 1);

  const [
    active,
    inactive,
    byDepartmentRaw,
    newHires,
    onboardingInProgress,
    exitsInProgress,
    pendingApprovals,
    openGrievances,
    pendingLeave,
  ] = await Promise.all([
    Employee.countDocuments({ ...empSelf, status: 'active' }),
    Employee.countDocuments({ ...empSelf, status: 'inactive' }),
    Employee.aggregate([
      { $match: { ...empSelf, status: 'active' } },
      { $group: { _id: { $ifNull: ['$department', 'Unassigned'] }, count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]),
    // New hires = joined this month (createdAt also counted Timebox imports and
    // back-dated records entered this month).
    Employee.countDocuments({ ...empSelf, dateOfJoining: { $gte: monthStart, $lt: nextMonthStart } }),
    Onboarding.countDocuments({ ...byEmp(), status: 'in_progress' }),
    Offboarding.countDocuments({ ...byEmp(), status: 'in_progress' }),
    ApprovalRequest.countDocuments({ ...byEmp('subjectEmployeeId'), status: 'pending' }),
    Grievance.countDocuments({
      ...byEmp(),
      ...(ids ? { confidential: { $ne: true } } : {}),
      status: { $in: ['open', 'in_review'] },
    }),
    LeaveRequest.countDocuments({ ...byEmp(), status: 'pending' }),
  ]);

  const byDepartment = byDepartmentRaw.map((d) => ({ department: d._id || 'Unassigned', count: d.count }));

  res.json({
    headcount: { active, inactive, total: active + inactive },
    byDepartment,
    newHiresThisMonth: newHires,
    onboardingInProgress,
    exitsInProgress,
    pendingApprovals,
    pendingLeave,
    openGrievances,
  });
});

// Period for the metrics: week | month (default, month-to-date) | ytd | custom from/to (YYYY-MM-DD).
export const metricsRange = (q = {}, now = new Date()) => {
  const endOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
  let from;
  let to = endOfDay(now);
  if (q.from && q.to && !Number.isNaN(Date.parse(q.from)) && !Number.isNaN(Date.parse(q.to))) {
    from = new Date(q.from);
    to = endOfDay(new Date(q.to));
  } else if (q.period === 'week') {
    const dow = (now.getDay() + 6) % 7; // Monday = 0
    from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dow);
  } else if (q.period === 'ytd') {
    from = new Date(now.getFullYear(), 0, 1);
  } else {
    from = new Date(now.getFullYear(), now.getMonth(), 1);
  }
  return { from: from.getTime(), to: to.getTime() };
};

const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// @route GET /api/hr-analytics/metrics?period=week|month|ytd&from=&to=&department=
// Read-only. HR-wide callers see the whole company; a department head sees their own department.
const getMetrics = asyncHandler(async (req, res) => {
  if (!canView(req.user)) { res.status(403); throw new Error('Not allowed'); }
  const range = metricsRange(req.query);
  const scopeDept = await deptNameFilter(req, ['hr_analytics']);
  const dept = String(req.query.department || '').trim();
  const deptFilter = dept ? { department: new RegExp(`^${escRe(dept)}$`, 'i') } : {};
  const f = { $and: [scopeDept, deptFilter] };

  const data = await loadMetricData(f);
  const metrics = computeMetrics(data, range);
  res.json({ from: new Date(range.from), to: new Date(range.to), department: dept, metrics });
});

// @route GET /api/hr-analytics/metrics/snapshots?kind=month|week&limit=12
// Saved snapshots (company-wide) with the metrics that missed target two periods in a row. HR-wide callers only.
const getSnapshots = asyncHandler(async (req, res) => {
  if (!canView(req.user)) { res.status(403); throw new Error('Not allowed'); }
  const scope = await getHrScope(req, ['hr_analytics']);
  if (!scope.wide) { res.status(403); throw new Error('Saved metrics are company-wide: HR only'); }
  const kind = req.query.kind === 'week' ? 'week' : 'month';
  const snapshots = await listSnapshots(kind, req.query.limit);
  res.json({ kind, snapshots, flags: snapshots[0]?.flags || [] });
});

// @route POST /api/hr-analytics/metrics/snapshots   body { kind: 'week'|'month' }
// Saves (or recalculates) the snapshot of the last complete week / month. Admin and HR logins only.
const saveSnapshot = asyncHandler(async (req, res) => {
  const role = String(req.user?.role || '').toLowerCase();
  if (!['admin', 'hr'].includes(role)) { res.status(403); throw new Error('Only HR or an administrator can save metrics'); }
  const kind = req.body?.kind === 'week' ? 'week' : 'month';
  const { snapshot, created } = await takeSnapshot(kind, { replace: true, takenBy: String(req.user?.name || 'HR') });
  res.status(created ? 201 : 200).json({ snapshot, created });
});

export { getSummary, getMetrics, getSnapshots, saveSnapshot };
