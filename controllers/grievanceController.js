import asyncHandler from 'express-async-handler';
import Grievance from '../models/Grievance.js';
import Employee from '../models/Employee.js';
import { getHrScope, assertEmployeeInScope, isHrWide } from '../utils/hrDeptScope.js';
import { notify, getHrTeamIds, NOTIFICATION_TYPES } from '../utils/notify.js';

// Dept heads only see/handle grievances of their own department's staff.
const KEYS = ['grievance'];

// Confidential grievances: admin, manager and HR (role `hr`, added 2026-11-16).
const isFull = (user) => ['admin', 'manager', 'hr'].includes(String(user?.role || '').trim().toLowerCase());

// Full access sees confidential cases; others with the perm see non-confidential.
const canManage = (user) => {
  if (isFull(user)) return true;
  if (user?.isDepartmentHead) return true;
  const perms = user?.permissions || [];
  return perms.includes('grievance') || perms.includes('staff');
};

// Tells HR a concern is waiting. The pop-up can be seen by anyone near the screen, so it never carries the subject or the
// category, and a confidential case does not carry the name either. Never throws: the concern is already saved.
const tellHr = async (row, user) => {
  try {
    await notify({
      recipients: await getHrTeamIds({ confidential: row.confidential }),
      type: NOTIFICATION_TYPES.GRIEVANCE_RAISED,
      title: row.confidential ? 'New confidential concern' : 'New concern raised',
      body: row.confidential || !row.employeeName
        ? 'An employee raised a concern. Open Grievances to read it.'
        : `${row.employeeName} raised a concern. Open Grievances to read it.`,
      link: '/hr/grievance?tab=queue',
      createdBy: user?._id || null,
      excludeUserId: user?._id || null,
    });
  } catch (err) {
    console.error('concern notify failed:', err.message);
  }
};

const getMine = asyncHandler(async (req, res) => {
  const employeeId = req.user.employeeId;
  if (!employeeId) return res.json([]);
  const rows = await Grievance.find({ employeeId }).sort({ createdAt: -1 }).limit(100).lean();
  res.json(rows);
});

// @route GET /api/grievances  (HR queue)
const getAll = asyncHandler(async (req, res) => {
  if (!canManage(req.user)) { res.status(403); throw new Error('Not allowed'); }
  const filter = {};
  if (req.query.status && req.query.status !== 'all') filter.status = req.query.status;
  // Only full-access HR sees confidential cases.
  if (!isFull(req.user)) filter.confidential = { $ne: true };
  // Dept head: only their department's staff, and never their own cases
  // here (they still see those via /mine) — a head shouldn't triage a
  // grievance they raised themselves.
  const scope = await getHrScope(req, KEYS);
  if (!scope.wide) {
    const me = req.user.employeeId ? String(req.user.employeeId) : null;
    filter.employeeId = { $in: scope.employeeIds.filter((id) => id !== me) };
  }
  const rows = await Grievance.find(filter)
    .populate('employeeId', 'name department')
    .populate('assignedTo', 'name')
    .sort({ createdAt: -1 })
    .limit(300);
  res.json(rows);
});

// @route POST /api/grievances  (employee raises)
const raiseGrievance = asyncHandler(async (req, res) => {
  const employeeId = req.user.employeeId;
  if (!employeeId) { res.status(400); throw new Error('No employee record is linked to your account.'); }
  const subject = String(req.body.subject || '').trim();
  if (!subject) { res.status(400); throw new Error('Please add a subject'); }
  const employee = await Employee.findById(employeeId).select('name department');

  const row = await Grievance.create({
    employeeId,
    employeeName: employee?.name || '',
    department: employee?.department || '',
    category: req.body.category || 'other',
    subject,
    description: String(req.body.description || '').trim(),
    confidential: Boolean(req.body.confidential),
    status: 'open',
    createdBy: req.user?._id || null,
  });
  await tellHr(row, req.user);
  res.status(201).json(row);
});

// @route PUT /api/grievances/:id  (HR: status / assign / resolution)
const updateGrievance = asyncHandler(async (req, res) => {
  if (!canManage(req.user)) { res.status(403); throw new Error('Not allowed'); }
  const row = await Grievance.findById(req.params.id);
  if (!row) { res.status(404); throw new Error('Grievance not found'); }
  if (row.confidential && !isFull(req.user)) { res.status(403); throw new Error('This case is confidential'); }
  await assertEmployeeInScope(req, res, row.employeeId, KEYS);
  // Consistent with the list: a dept head can't act on their own grievance.
  if (!(await isHrWide(req, KEYS)) && String(row.employeeId) === String(req.user.employeeId || '')) {
    res.status(403);
    throw new Error('You cannot handle your own grievance');
  }

  const b = req.body;
  // Withdrawing is the employee's own action (POST /:id/withdraw).
  if (b.status === 'withdrawn' || (row.status === 'withdrawn' && b.status !== undefined)) {
    res.status(400);
    throw new Error('A withdrawn case is changed only by the employee who raised it');
  }
  if (b.status !== undefined) {
    row.status = b.status;
    if (['resolved', 'closed'].includes(b.status)) row.resolvedOn = row.resolvedOn || new Date();
    else row.resolvedOn = null;
  }
  if (b.assignedTo !== undefined) row.assignedTo = b.assignedTo || null;
  if (b.resolutionNote !== undefined) row.resolutionNote = String(b.resolutionNote).trim();
  await row.save();
  await row.populate('employeeId', 'name department');
  await row.populate('assignedTo', 'name');
  res.json(row);
});

// @route POST /api/grievances/:id/withdraw  (own open only)
const withdrawGrievance = asyncHandler(async (req, res) => {
  const row = await Grievance.findById(req.params.id);
  if (!row) { res.status(404); throw new Error('Grievance not found'); }
  const owns = String(row.employeeId) === String(req.user.employeeId || '');
  if (!owns) { res.status(403); throw new Error('Not allowed'); }
  if (row.status !== 'open') { res.status(409); throw new Error('Only an open case can be withdrawn'); }
  // Kept on record (HR keeps the trail); only marked withdrawn.
  row.status = 'withdrawn';
  await row.save();
  res.json(row);
});

// @route DELETE /api/grievances/:id (admin/manager cleanup)
const deleteGrievance = asyncHandler(async (req, res) => {
  if (!canManage(req.user)) { res.status(403); throw new Error('Not allowed'); }
  // Hard delete wipes the record entirely, so it's HR-wide only.
  if (!(await isHrWide(req, KEYS))) { res.status(403); throw new Error('Only HR can delete grievances'); }
  const row = await Grievance.findById(req.params.id);
  if (!row) { res.status(404); throw new Error('Grievance not found'); }
  await row.deleteOne();
  res.json({ message: 'Grievance deleted', id: req.params.id });
});

export { getMine, getAll, raiseGrievance, updateGrievance, withdrawGrievance, deleteGrievance };

