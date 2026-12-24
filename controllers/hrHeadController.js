// The HR Head dashboard (lib/features/hr/head/presentation/screens/hr_head_dashboard_screen.dart). Read only.
// Readers (the user's choice, 2026-12-24): admin / manager, the `hr` login role, and the head of the HR department. Not other
// department heads (they keep their team views), and not the CEO / Executive Director (also refused by middleware/ceoGuard.js).
import asyncHandler from 'express-async-handler';
import { headedDepartments } from '../utils/hrDeptScope.js';
import { isLeadership } from '../utils/leadership.js';
import { parseDayParam } from '../utils/istDate.js';
import { HrHeadError, hrHeadSummary, hrHeadToday } from '../services/hrHead.js';

const roleOf = (u) => String(u?.role ?? '').trim().toLowerCase();
const HR_ROLES = ['admin', 'manager', 'hr'];

/** May open the HR Head dashboard: admin / manager / hr, or whoever heads the HR department. */
export const mayReadHrHead = async (user) => {
  if (!user || isLeadership(user)) return false;
  if (HR_ROLES.includes(roleOf(user))) return true;
  const depts = await headedDepartments(user);
  return depts.some((d) => d.key === 'hr' || /^(hr|human resources)$/i.test(String(d.name ?? '').trim()));
};

const refuse = (res) => res.status(403).json({ message: 'The HR Dashboard is for the HR head.' });

const send = async (res, work) => {
  try {
    res.json(await work());
  } catch (e) {
    if (e instanceof HrHeadError) return res.status(e.status).json({ message: e.message });
    throw e;
  }
};

// @route GET /api/hr-head/summary?month=YYYY-MM | ?from=YYYY-MM-DD&to=YYYY-MM-DD — everything but today's attendance
export const getHrHeadSummary = asyncHandler(async (req, res) => {
  if (!(await mayReadHrHead(req.user))) return refuse(res);
  const q = req.query;
  const range = q.from != null || q.to != null ? { from: parseDayParam(q.from) ?? '', to: parseDayParam(q.to) ?? '' } : {};
  await send(res, () => hrHeadSummary({ month: q.month, ...range, seeConfidential: HR_ROLES.includes(roleOf(req.user)) }));
});

// @route GET /api/hr-head/today — today's check-ins (Timebox) and who is on leave
export const getHrHeadToday = asyncHandler(async (req, res) => {
  if (!(await mayReadHrHead(req.user))) return refuse(res);
  await send(res, () => hrHeadToday());
});
