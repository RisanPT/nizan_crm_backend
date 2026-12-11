import OnboardingTemplate from '../models/OnboardingTemplate.js';
import { DEFAULT_ONBOARDING_TASKS } from '../models/Onboarding.js';

// Built-in template (used until HR saves their own default). The orientation
// step assigns the department's orientation plan when ticked.
export const BUILT_IN_DOCUMENTS = [
  { name: 'Signed offer letter', required: true },
  { name: 'Aadhaar & PAN', required: true },
  { name: 'Bank account proof', required: true },
  { name: 'Previous experience letter', required: false },
  { name: 'Education certificates', required: true },
];
export const BUILT_IN_TASKS = DEFAULT_ONBOARDING_TASKS.map((title) => ({
  title,
  assignsOrientation: /orientation/i.test(title),
}));

export const deptKeyOf = (department) => String(department || '').trim().toLowerCase();

/// Cleans a template body from the app. Throws a message string on bad input.
export const cleanTemplateBody = (body) => {
  const tasks = (Array.isArray(body?.tasks) ? body.tasks : [])
    .map((t) => ({ title: String(t?.title || '').trim().slice(0, 200), assignsOrientation: t?.assignsOrientation === true }))
    .filter((t) => t.title);
  const documents = (Array.isArray(body?.documents) ? body.documents : [])
    .map((d) => ({ name: String(d?.name || '').trim().slice(0, 200), required: d?.required !== false }))
    .filter((d) => d.name);
  if (!tasks.length) throw 'Add at least one checklist step';
  if (tasks.length > 50 || documents.length > 50) throw 'A template can have at most 50 steps and 50 documents';
  if (tasks.filter((t) => t.assignsOrientation).length > 1) throw 'Only one step can assign the orientation';
  return { tasks, documents };
};

/// The template a new onboarding in `department` starts from:
/// that department's template → HR's default → the built-in list.
export const resolveOnboardingTemplate = async (department) => {
  const key = deptKeyOf(department);
  const keys = key ? [key, ''] : [''];
  const rows = await OnboardingTemplate.find({ deptKey: { $in: keys } }).lean();
  const own = key ? rows.find((r) => r.deptKey === key) : null;
  const def = rows.find((r) => r.deptKey === '');
  const t = own || def;
  if (t && Array.isArray(t.tasks) && t.tasks.length) {
    return { source: own ? 'department' : 'default', tasks: t.tasks, documents: t.documents || [] };
  }
  return { source: 'built-in', tasks: BUILT_IN_TASKS, documents: BUILT_IN_DOCUMENTS };
};

/// The tasks + documents a new onboarding row is seeded with.
export const onboardingSeed = async (department, { employeeName = '', taskOwner = '' } = {}) => {
  const t = await resolveOnboardingTemplate(department);
  return {
    tasks: t.tasks.map((x) => ({
      title: x.title,
      done: false,
      owner: taskOwner,
      note: '',
      assignsOrientation: x.assignsOrientation === true,
    })),
    documents: t.documents.map((d) => ({ name: d.name, owner: employeeName, required: d.required !== false, status: 'Pending' })),
  };
};

/// Which step assigns the orientation (-1 = none). Onboardings seeded from a
/// template (fromTemplate) use the step's flag only; older ones have no flag,
/// so there the step whose title mentions "orientation" counts.
export const orientationTaskIndex = (tasks, fromTemplate) => {
  const list = Array.isArray(tasks) ? tasks : [];
  if (fromTemplate) return list.findIndex((t) => t?.assignsOrientation === true);
  return list.findIndex((t) => /orientation/i.test(String(t?.title || '')));
};
