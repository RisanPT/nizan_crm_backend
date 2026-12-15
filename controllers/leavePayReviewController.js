import mongoose from 'mongoose';
import CoverCase from '../models/CoverCase.js';
import Employee from '../models/Employee.js';
import LeaveRequest from '../models/LeaveRequest.js';
import LeaveType from '../models/LeaveType.js';
import { isLeaveDesk } from '../utils/leaveDesk.js';
import { getUserIdsByEmployeeIds, notify, NOTIFICATION_TYPES } from '../utils/notify.js';
import { splitPay } from '../utils/leaveCover.js';
import { countLeaveDays, daysInYear, toDayKey, yearOf } from '../utils/leaveMath.js';
import { computeBalances, leaveDayContext, parseDateMiddayUtc } from './leaveController.js';

// HR'S PAY REVIEW OF AN EMERGENCY LEAVE (Phase 2, 2026-12-07). An emergency leave is approved at once with no balance check (the
// artist is blocked straight away); HR settles the pay afterwards, one leave at a time:
//   • from her balance of a paid leave type — the first days, as many as the balance covers; the rest is loss of pay, or
//   • loss of pay — the unpaid (LWP) leave type.
// A leave paid only in part is SPLIT: it keeps the paid days, and a second approved leave of the unpaid type takes the rest
// (`splitOf` → it). Leave balances, the payroll feed and Timebox's absence offsets then read both as they read any leave. A later review
// starts again from the whole leave (the split part is removed first). Only the leave desk (admin, hr) reviews.

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDay = (key) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}` : '';
};
const daysText = (n) => `${n} day${n === 1 ? '' : 's'}`;

class Refusal extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const send = (res, err) => (err instanceof Refusal ? res.status(err.status).json({ message: err.message }) : res.status(500).json({ message: err.message }));

const deskOrRefuse = async (req) => {
  if (!(await isLeaveDesk(req))) throw new Refusal('Only HR reviews the pay of an emergency leave.', 403);
};

/** The whole leave (before any split): { from, to, fromDay, toDay, days, halfDay }. */
const wholeOf = (lr) => {
  const to = lr.payReview?.originalToDate ?? lr.toDate;
  return { from: lr.fromDate, to, fromDay: toDayKey(lr.fromDate), toDay: toDayKey(to), days: Number(lr.payReview?.originalDays ?? lr.days) || 0, halfDay: lr.halfDay || 'none' };
};

const loadReviewable = async (id) => {
  if (!mongoose.isValidObjectId(id)) throw new Refusal('Leave not found.', 404);
  const lr = await LeaveRequest.findById(id).lean();
  if (!lr) throw new Refusal('Leave not found.', 404);
  if (lr.splitOf) throw new Refusal('This is the loss-of-pay part of an emergency leave — review the emergency leave itself.');
  if (!lr.emergency) throw new Refusal('Only an emergency leave has a pay review — an ordinary leave is paid by its type.');
  if (lr.status !== 'approved') throw new Refusal(`This leave is ${lr.status} — there is no pay to review.`);
  const employee = await Employee.findById(lr.employeeId);
  if (!employee) throw new Refusal('Her employee record was not found.', 404);
  return { lr, employee };
};

const unpaidType = () => LeaveType.findOne({ active: { $ne: false }, paid: false }).sort({ order: 1, name: 1 }).lean();

/** Her working days in the whole leave and the day's worth of each (½ for a half-day leave). */
const workingDaysOf = async (employee, whole) => {
  const ctx = await leaveDayContext(employee, whole.from, whole.to);
  const { workingDays } = countLeaveDays({ from: whole.from, to: whole.to, ...ctx, halfDay: whole.halfDay });
  const per = whole.halfDay !== 'none' && whole.fromDay === whole.toDay ? 0.5 : 1;
  return { workingDays, per, ctx };
};

/**
 * What [type]'s balance pays of the leave → { paid, lop, paidDays, lopDays, available } (available: in the leave's first year; null = a
 * type without a quota). The leave's own days already charged to the type (it is approved under it now) are given back first.
 */
const planBalance = async ({ lr, employee, type, workingDays, per, ctx }) => {
  if (!(Number(type.annualQuota) > 0)) return { ...splitPay({ workingDays, per, available: null }), available: null };
  const years = [...new Set(workingDays.map((d) => Number(yearOf(d))))];
  if (!years.length) years.push(Number(yearOf(toDayKey(lr.fromDate))));
  const available = {};
  for (const y of years) {
    const [bal] = await computeBalances(employee, y, { types: [type] });
    const own = idOf(lr.leaveTypeId) === idOf(type._id) ? daysInYear(lr, y, ctx) : 0;
    available[String(y)] = (Number(bal?.available) || 0) + own;
  }
  return { ...splitPay({ workingDays, per, available }), available: available[String(years[0])] ?? 0 };
};

const reviewView = (lr, extra = {}) => {
  const whole = wholeOf(lr);
  return {
    id: idOf(lr),
    employeeId: idOf(lr.employeeId),
    employeeName: lr.employeeName ?? '',
    department: lr.department ?? '',
    fromDay: whole.fromDay,
    toDay: whole.toDay,
    days: whole.days,
    halfDay: whole.halfDay,
    reason: lr.reason ?? '',
    leaveTypeName: lr.leaveTypeName ?? '',
    reportedByName: lr.reportedByName ?? '',
    createdAt: lr.createdAt ?? null,
    payReview: {
      status: lr.payReview?.status || 'pending',
      mode: lr.payReview?.mode ?? '',
      paidDays: lr.payReview?.paidDays ?? 0,
      lopDays: lr.payReview?.lopDays ?? 0,
      paidTypeName: lr.payReview?.paidTypeName ?? '',
      note: lr.payReview?.note ?? '',
      reviewedByName: lr.payReview?.reviewedByName ?? '',
      reviewedAt: lr.payReview?.reviewedAt ?? null,
    },
    ...extra,
  };
};

// @desc  Emergency leaves for HR's pay review: status 'pending' (to review) or 'done' (the last 90 days).
//        → { leaves: [{ …, works, covered }], counts: { pending } }
// @route GET /api/leave/pay-reviews?status=
export const listPayReviews = async (req, res) => {
  try {
    await deskOrRefuse(req);
    const base = { emergency: true, splitOf: null, status: 'approved' };
    const pendingFilter = { ...base, 'payReview.status': { $ne: 'done' } };
    const done = req.query.status === 'done';
    const filter = done ? { ...base, 'payReview.status': 'done', 'payReview.reviewedAt': { $gte: new Date(Date.now() - 90 * 86400000) } } : pendingFilter;
    const [rows, pending] = await Promise.all([
      LeaveRequest.find(filter).sort(done ? { 'payReview.reviewedAt': -1 } : { fromDate: 1 }).limit(300).lean(),
      LeaveRequest.countDocuments(pendingFilter),
    ]);
    const cases = await CoverCase.find({ leaveId: { $in: rows.map((r) => r._id) } }).select('leaveId status').lean();
    const worksOf = (id) => cases.filter((c) => idOf(c.leaveId) === idOf(id));
    res.json({
      leaves: rows.map((r) => reviewView(r, { works: worksOf(r._id).length, covered: worksOf(r._id).filter((c) => c.status === 'covered').length })),
      counts: { pending },
    });
  } catch (err) {
    send(res, err);
  }
};

// @desc  The choices for one emergency leave: each paid type with what its balance pays, and the unpaid type.
//        → { leave, workingDays, unpaidType: { id, name } | null, types: [{ leaveTypeId, name, code, unlimited, available, paidDays, lopDays }] }
// @route GET /api/leave/:id/pay-options
export const payOptions = async (req, res) => {
  try {
    await deskOrRefuse(req);
    const { lr, employee } = await loadReviewable(req.params.id);
    const whole = wholeOf(lr);
    const { workingDays, per, ctx } = await workingDaysOf(employee, whole);
    const [types, lwp] = await Promise.all([LeaveType.find({ active: { $ne: false }, paid: { $ne: false } }).sort({ order: 1, name: 1 }).lean(), unpaidType()]);
    const out = [];
    for (const t of types) {
      const p = await planBalance({ lr, employee, type: t, workingDays, per, ctx });
      out.push({ leaveTypeId: idOf(t), name: t.name, code: t.code ?? '', unlimited: p.available == null, available: p.available, paidDays: p.paidDays, lopDays: p.lopDays });
    }
    res.json({ leave: reviewView(lr), workingDays, unpaidType: lwp ? { id: idOf(lwp), name: lwp.name } : null, types: out });
  } catch (err) {
    send(res, err);
  }
};

// @desc  HR settles the pay: { mode: 'balance', leaveTypeId } (paid from that type's balance, the rest loss of pay) or { mode: 'lop' }.
//        → { leave, split, message }
// @route POST /api/leave/:id/pay-review
export const reviewPay = async (req, res) => {
  try {
    await deskOrRefuse(req);
    const { lr, employee } = await loadReviewable(req.params.id);
    const mode = req.body?.mode === 'lop' ? 'lop' : req.body?.mode === 'balance' ? 'balance' : '';
    if (!mode) throw new Refusal('Choose how it is paid: from her leave balance, or loss of pay.');
    const note = String(req.body?.note ?? '').trim().slice(0, 500);
    const whole = wholeOf(lr);
    const { workingDays, per, ctx } = await workingDaysOf(employee, whole);

    let type = null;
    let plan;
    if (mode === 'balance') {
      type = mongoose.isValidObjectId(req.body?.leaveTypeId) ? await LeaveType.findById(req.body.leaveTypeId).lean() : null;
      if (!type || type.active === false || type.paid === false) throw new Refusal('Choose a paid leave type.');
      plan = await planBalance({ lr, employee, type, workingDays, per, ctx });
    } else {
      plan = { paid: [], lop: workingDays, paidDays: 0, lopDays: workingDays.length * per };
    }
    const lwp = plan.lopDays > 0 || mode === 'lop' ? await unpaidType() : null;
    if ((plan.lopDays > 0 || mode === 'lop') && !lwp) throw new Refusal('There is no unpaid (LWP) leave type — add one in Leave → Settings first.');

    const split = plan.paid.length > 0 && plan.lop.length > 0;
    const allLop = plan.paid.length === 0 && (mode === 'lop' || plan.lop.length > 0);
    const parentType = allLop ? lwp : type;
    const reviewer = { reviewedBy: req.user?._id ?? null, reviewedByName: req.user?.name ?? '', reviewedAt: new Date() };
    const payReview = {
      status: 'done',
      mode,
      paidDays: allLop ? 0 : plan.paidDays,
      lopDays: allLop ? whole.days : plan.lopDays,
      paidTypeName: allLop ? '' : (type?.name ?? ''),
      note,
      splitLeaveId: null,
      originalToDate: split ? whole.to : null,
      originalDays: split ? whole.days : null,
      ...reviewer,
    };

    // the leave keeps the paid days (all of it when nothing / everything is paid) — only if nobody changed it meanwhile
    const parentSet = {
      leaveTypeId: parentType._id,
      leaveTypeName: parentType.name,
      toDate: split ? parseDateMiddayUtc(plan.paid[plan.paid.length - 1]) : whole.to,
      days: split ? plan.paidDays : whole.days,
      payReview,
    };
    const upd = await LeaveRequest.updateOne({ _id: lr._id, updatedAt: lr.updatedAt, status: 'approved' }, { $set: parentSet });
    if (!upd.matchedCount) throw new Refusal('Someone changed this leave a moment ago — open it again.', 409);

    // an earlier split goes; a new one takes the loss-of-pay days
    if (lr.payReview?.splitLeaveId) await LeaveRequest.deleteOne({ _id: lr.payReview.splitLeaveId, splitOf: lr._id });
    let child = null;
    if (split) {
      const from = parseDateMiddayUtc(plan.lop[0]);
      child = await LeaveRequest.create({
        employeeId: lr.employeeId,
        employeeName: lr.employeeName,
        department: lr.department,
        leaveTypeId: lwp._id,
        leaveTypeName: lwp.name,
        fromDate: from,
        toDate: whole.to,
        days: plan.lopDays,
        halfDay: 'none',
        reason: lr.reason,
        status: 'approved',
        emergency: true,
        reportedBy: lr.reportedBy ?? null,
        reportedByName: lr.reportedByName ?? '',
        splitOf: lr._id,
        decidedBy: req.user?._id ?? null,
        decidedAt: new Date(),
        decisionNote: `Loss of pay — the part of the emergency leave past her ${type.name} balance`,
        month: from.getUTCMonth() + 1,
        year: from.getUTCFullYear(),
        createdBy: req.user?._id ?? null,
      });
      await LeaveRequest.updateOne({ _id: lr._id }, { $set: { 'payReview.splitLeaveId': child._id } });
    }

    const when = whole.fromDay === whole.toDay ? fmtDay(whole.fromDay) : `${fmtDay(whole.fromDay)} – ${fmtDay(whole.toDay)}`;
    const parts = [payReview.paidDays > 0 ? `${daysText(payReview.paidDays)} ${payReview.paidTypeName}` : '', payReview.lopDays > 0 ? `${daysText(payReview.lopDays)} loss of pay` : ''].filter(Boolean);
    const outcome = parts.length ? parts.join(', ') : 'no working days to pay';
    const short = mode === 'balance' && plan.lopDays > 0 ? ` (her ${type.name} balance covers ${daysText(plan.paidDays)})` : '';
    try {
      await notify({
        recipients: await getUserIdsByEmployeeIds([idOf(lr.employeeId)]),
        type: NOTIFICATION_TYPES.LEAVE_PAY_REVIEWED,
        title: 'Your emergency leave — pay',
        body: `${when}: ${outcome}.${note ? ` ${note}` : ''}`,
        link: '/hr/leave',
        createdBy: req.user?._id ?? null,
        excludeUserId: req.user?._id ?? null,
        copyAdmins: false,
      });
    } catch (e) {
      console.error('[Leave] pay review notification failed:', e?.message || e);
    }
    const fresh = await LeaveRequest.findById(lr._id).lean();
    res.json({ leave: reviewView(fresh), split: child ? reviewView(child.toObject()) : null, message: `${lr.employeeName ? `${lr.employeeName}'s` : 'Her'} emergency leave (${when}): ${outcome}${short}.` });
  } catch (err) {
    send(res, err);
  }
};
