import ShootEdit from '../models/ShootEdit.js';
import WorkFootage from '../models/WorkFootage.js';
import WorkEdit from '../models/WorkEdit.js';
import { editLink } from '../utils/workEdits.js';

// Team Dashboard tasks the system made for a piece of work, and where that work is run (utils/marketingTaskRules.js says what follows
// from it). Looked up from the work's own record, so tasks made before this rule are recognised too.
export const JOB_KINDS = {
  edit: {
    kind: 'edit',
    label: 'an edit job',
    link: '/marketing/portfolio',
    how: 'It moves with the edit in Portfolio Management and closes when the edit is approved.',
    lockDue: true,
  },
  footage: {
    kind: 'footage',
    label: 'a footage edit',
    link: '/marketing/portfolio?tab=footage',
    how: 'It moves with the footage in Portfolio Management → Footage, and closes when the footage is marked edited.',
    lockDue: false,
  },
  // a bride's work split among the editors (services/workEdits.js): its link opens that job on My Edits
  workEdit: {
    kind: 'work_edit',
    label: 'an edit job',
    link: '/marketing/edits',
    how: 'It moves with the edit job on My Edits and closes when the Marketing head approves it.',
    lockDue: true,
  },
};

/** taskId → its job ({ kind, label, link, how, lockDue }) for the [ids] that belong to one. */
export const jobsOfTasks = async (ids = []) => {
  const list = ids.filter(Boolean);
  const out = new Map();
  if (!list.length) return out;
  const [edits, footage, workEdits] = await Promise.all([
    ShootEdit.find({ taskId: { $in: list } }).select('taskId').lean(),
    WorkFootage.find({ taskId: { $in: list } }).select('taskId').lean(),
    WorkEdit.find({ taskId: { $in: list } }).select('taskId').lean(),
  ]);
  for (const e of edits) out.set(String(e.taskId), JOB_KINDS.edit);
  for (const f of footage) out.set(String(f.taskId), JOB_KINDS.footage);
  for (const e of workEdits) out.set(String(e.taskId), { ...JOB_KINDS.workEdit, link: editLink(String(e._id)) });
  return out;
};

export const jobOfTask = async (id) => (id ? (await jobsOfTasks([id])).get(String(id)) ?? null : null);

/** The answer the app shows: what the task belongs to and where to open it. */
export const jobView = (job) => (job ? { kind: job.kind, label: job.label, link: job.link, how: job.how } : null);
