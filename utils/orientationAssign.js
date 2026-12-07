import OrientationPlan from '../models/OrientationPlan.js';
import OrientationAssignment from '../models/OrientationAssignment.js';
import Employee from '../models/Employee.js';
import { escapeRegex } from './escapeRegex.js';

// Orientation plans with HR-edited days (2026-12-02) and the one place an
// orientation is created from a plan (Training & LMS "Assign" and the
// onboarding step that assigns it).

export const MAX_ORIENTATION_DAYS = 31;
const str = (v, max = 500) => String(v ?? '').trim().slice(0, max);

/// One line per session for `topics` (older screens + the printed plan).
export const sessionLine = (s) =>
  [s.time, s.activity].filter(Boolean).join(' · ') + (s.facilitator ? ` (${s.facilitator})` : '');

/// Cleans the days HR sends: numbered 1..n in order, sessions trimmed, topics
/// derived from the sessions when there are any. Throws a message string.
export const normalizePlanDays = (days) => {
  const list = (Array.isArray(days) ? days : []).filter((d) => d && typeof d === 'object');
  if (!list.length) throw 'Add at least one day';
  if (list.length > MAX_ORIENTATION_DAYS) throw `An orientation can have at most ${MAX_ORIENTATION_DAYS} days`;
  return list.map((d, i) => {
    const sessions = (Array.isArray(d.sessions) ? d.sessions : [])
      .map((s) => ({ time: str(s?.time, 40), activity: str(s?.activity, 300), facilitator: str(s?.facilitator, 120) }))
      .filter((s) => s.activity)
      .slice(0, 30);
    const ownTopics = (Array.isArray(d.topics) ? d.topics : []).map((t) => str(t, 300)).filter(Boolean).slice(0, 30);
    return {
      dayNumber: i + 1,
      title: str(d.title, 200) || `Day ${i + 1}`,
      objective: str(d.objective, 500),
      sessions,
      topics: sessions.length ? sessions.map(sessionLine) : ownTopics,
      mandatorySignOff: d.mandatorySignOff !== false,
      notes: str(d.notes, 1000),
    };
  });
};

export const normalizeChecklist = (items) =>
  (Array.isArray(items) ? items : []).map((t) => str(t, 300)).filter(Boolean).slice(0, 40);

export const normalizeFollowUps = (items) =>
  (Array.isArray(items) ? items : [])
    .map((f) => ({ day: Math.max(0, Math.min(365, Math.round(Number(f?.day) || 0))), note: str(f?.note, 300) }))
    .filter((f) => f.note)
    .slice(0, 20);

/// The trainee's own copy of the plan's days.
export const assignmentDaysFromPlan = (plan) =>
  (plan.days || []).map((d) => ({
    dayNumber: d.dayNumber,
    title: d.title,
    topics: d.topics || [],
    objective: d.objective || '',
    sessions: (d.sessions || []).map((s) => ({ time: s.time || '', activity: s.activity || '', facilitator: s.facilitator || '' })),
    signedOff: false,
    status: d.dayNumber === 1 ? 'In progress' : 'Upcoming',
  }));

export const createAssignmentFromPlan = async ({ employee, plan, trainerName = '', userId = null }) => {
  const days = assignmentDaysFromPlan(plan);
  return OrientationAssignment.create({
    employeeId: employee._id,
    employeeName: employee.name,
    roleTitle: plan?.roleTitle || employee.role || 'Staff',
    department: plan?.department || employee.department || 'General',
    trainerName: String(trainerName || '').trim() || plan?.trainerName || 'Department Lead',
    planId: plan?._id || null,
    currentDay: 1,
    totalDays: days.length,
    status: 'On track',
    days,
    createdBy: userId,
  });
};

/// The plan for this employee: the one plan of their department, or — when the
/// department has several — the one whose role matches theirs. null + reason otherwise.
export const pickPlanFor = async (employee, roleHint = '') => {
  const dept = String(employee?.department || '').trim();
  if (!dept) return { plan: null, reason: `${employee?.name || 'This employee'} has no department` };
  const plans = await OrientationPlan.find({ department: new RegExp(`^${escapeRegex(dept)}$`, 'i'), status: { $ne: 'Draft' } });
  const usable = plans.filter((p) => Array.isArray(p.days) && p.days.length);
  if (!usable.length) return { plan: null, reason: `There is no orientation plan for ${dept} yet` };
  if (usable.length === 1) return { plan: usable[0] };
  const roles = [roleHint, employee.role].map((r) => String(r || '').trim().toLowerCase()).filter(Boolean);
  const match = usable.filter((p) => roles.includes(String(p.roleTitle || '').trim().toLowerCase()));
  if (match.length === 1) return { plan: match[0] };
  return { plan: null, reason: `${dept} has several orientation plans` };
};

/// Onboarding step (C): give the employee their department's orientation unless
/// they already have one running. → { status, message }.
export const ensureOrientationForEmployee = async (employeeId, { roleHint = '', userId = null } = {}) => {
  if (!employeeId) return { status: 'skipped', message: 'No employee linked to this onboarding yet, so no orientation was assigned.' };
  const running = await OrientationAssignment.findOne({ employeeId, status: { $ne: 'Completed' } }).select('roleTitle').lean();
  if (running) return { status: 'exists', message: `Already in orientation (${running.roleTitle}).` };
  const employee = await Employee.findById(employeeId).select('name department role');
  if (!employee) return { status: 'skipped', message: 'Employee not found, so no orientation was assigned.' };
  const { plan, reason } = await pickPlanFor(employee, roleHint);
  if (!plan) return { status: 'no_plan', message: `${reason}. Assign it in Training & LMS → Orientation Plan.` };
  await createAssignmentFromPlan({ employee, plan, userId });
  return { status: 'assigned', message: `${plan.roleTitle} orientation (${plan.days.length} days) assigned to ${employee.name}.` };
};
