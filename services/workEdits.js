// The EDIT JOBS of brides' work days (models/WorkEdit.js; rules: utils/workEdits.js): reads and writes them, keeps each editor's task on
// their Team Dashboard, the day's footage state (models/WorkFootage.js status) and the notices. The person is checked by the caller
// (controllers/workEditController.js). Putting an approved edit in the gallery is the controller's (it reuses the gallery's own code).
import mongoose from 'mongoose';
import WorkEdit from '../models/WorkEdit.js';
import WorkFootage from '../models/WorkFootage.js';
import Booking from '../models/Booking.js';
import MarketingTask from '../models/MarketingTask.js';
import MarketingAsset from '../models/MarketingAsset.js';
import PortfolioItem from '../models/PortfolioItem.js';
import User from '../models/User.js';
import { MarketingTeamMember, MarketingMemberRole } from '../models/MarketingEod.js';
import { ADMIN_ROLES, getUserIdsByRoles, notify, NOTIFICATION_TYPES } from '../utils/notify.js';
import * as W from '../utils/workEdits.js';
import { dropJobTask, todayIst } from './shootEdits.js';
import { cancelReelTasks } from './reelReview.js';
import { untieOnLeave } from './readyToPost.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const oid = (v) => new mongoose.Types.ObjectId(idOf(v));

/** The work a job is of, for its names: { client, bookingNumber, service }. */
export const workNames = async (bookingId) => {
  const b = await Booking.findById(bookingId).select('customerName bookingNumber service').lean();
  return { client: b?.customerName ?? '', bookingNumber: b?.bookingNumber ?? '', service: b?.service ?? '' };
};

/**
 * The Marketing HEAD's logins (who splits and reviews — user, 2026-12-23: "Admin + Manager"): Marketing Admin / Manager logins, and the
 * team members whose role this month is "Marketing Manager"; admins when there is nobody. (Admins get a copy of every notice anyway.)
 */
export const headIds = async () => {
  const month = todayIst().slice(0, 7);
  const [managers, roleRows] = await Promise.all([
    User.find({ role: { $in: ['marketing_admin', 'marketing_manager'] }, active: { $ne: false } }).select('_id').lean(),
    MarketingMemberRole.find({ fromMonth: { $lte: month } }).sort({ fromMonth: -1 }).populate('roleId').lean(),
  ]);
  const current = new Map();
  for (const r of roleRows) if (!current.has(idOf(r.memberId))) current.set(idOf(r.memberId), r.roleId?.name ?? '');
  const mgrMembers = [...current].filter(([, name]) => /^marketing manager$/i.test(name)).map(([id]) => id);
  const linked = mgrMembers.length ? await MarketingTeamMember.find({ _id: { $in: mgrMembers }, isActive: true, userId: { $ne: null } }).select('userId').lean() : [];
  const live = linked.length ? await User.find({ _id: { $in: linked.map((m) => m.userId) }, active: { $ne: false } }).select('_id').lean() : [];
  const ids = [...new Set([...managers, ...live].map(idOf))];
  return ids.length ? ids : (await getUserIdsByRoles(ADMIN_ROLES)).map(idOf);
};

const memberUserIds = async (memberIds) => {
  const ids = [...new Set(memberIds.map(idOf).filter(Boolean))];
  if (!ids.length) return new Map();
  const rows = await MarketingTeamMember.find({ _id: { $in: ids } }).select('userId').lean();
  return new Map(rows.filter((m) => m.userId).map((m) => [idOf(m), idOf(m.userId)]));
};

/** [editId]: the notice opens that job (none: the editors' page). */
const send = (recipients, type, notice, actor, editId = null) =>
  notify({ recipients: recipients.filter(Boolean), type, title: notice.title, body: notice.body, link: W.editLink(editId ? idOf(editId) : null), createdBy: actor?._id ?? null, excludeUserId: actor?._id ?? null });

// ── the editor's task (Team Dashboard) ──────────────────────────────────────
const label = (w) => [w.client, w.bookingNumber ? `#${w.bookingNumber}` : ''].filter(Boolean).join(' ');
const taskFor = (edit, w) => ({
  title: `Edit ${edit.title} — ${label(w)}`.slice(0, 300),
  description: [
    `${edit.title} of ${label(w)} (${edit.day}).`,
    edit.note ? `Note: ${edit.note}` : '',
    'Portfolio Management → Footage → the work → Edits: download the raw files, then upload the edited file.',
  ].filter(Boolean).join('\n').slice(0, 2000),
  assigneeId: edit.editorMemberId,
  brand: 'main',
  projectLabel: `Work: ${label(w)}`.slice(0, 200),
  isDeliverable: true,
  dueDate: edit.dueDate || null,
  priority: 'medium',
});

/** The job on its editor's Team Dashboard (a task) — or the task moved to the new editor. Quiet on failure. */
const ensureTask = async (edit, w, actor) => {
  try {
    if (!edit.editorMemberId) return;
    if (edit.taskId) {
      const r = await MarketingTask.updateOne({ _id: edit.taskId }, { $set: { assigneeId: edit.editorMemberId, dueDate: edit.dueDate || null } });
      if (r.matchedCount) return;
    }
    const task = await MarketingTask.create({ ...taskFor(edit, w), createdBy: actor?._id ?? null });
    const set = await WorkEdit.updateOne({ _id: edit._id, taskId: edit.taskId ?? null }, { $set: { taskId: task._id } });
    if (!set.modifiedCount) await MarketingTask.deleteOne({ _id: task._id });
  } catch (err) {
    console.error('work edit task failed:', err.message);
  }
};

/** The task follows the job: editing → in progress, waiting for review → pending, approved → completed; cancelled → it goes. */
const TASK_OF = { to_edit: 'not_started', editing: 'in_progress', changes: 'in_progress', in_review: 'pending', approved: 'completed' };
const syncTask = async (edit) => {
  if (!edit?.taskId) return;
  try {
    if (edit.status === 'cancelled') {
      await dropJobTask(edit.taskId);
      await WorkEdit.updateOne({ _id: edit._id }, { $set: { taskId: null } });
      return;
    }
    const status = TASK_OF[edit.status];
    if (!status) return;
    await MarketingTask.updateOne(
      { _id: edit.taskId },
      { $set: { status, progress: status === 'completed' ? 100 : status === 'pending' ? 80 : status === 'in_progress' ? 40 : 0, completedAt: status === 'completed' ? new Date() : null } },
    );
  } catch (err) {
    console.error('work edit task sync failed:', err.message);
  }
};

/**
 * The day's footage state follows its jobs (utils/workEdits.js footageStatusOf): any open → Being edited; all approved → Edited; every
 * job cancelled → New again. The editors' names show on the Footage card. A day never split keeps what it had (the one-editor hand-off).
 */
export const syncFootage = async (footageId) => {
  const jobs = await WorkEdit.find({ footageId }).sort({ _id: 1 }).select('status editorName').lean(); // the editors in the order split
  if (!jobs.length) return;
  const status = W.footageStatusOf(jobs) ?? 'new';
  const editors = W.jobsSummary(jobs).editors;
  await WorkFootage.updateOne({ _id: footageId }, { $set: { status, editorName: editors.join(', ').slice(0, 200) } });
};

/**
 * The head's split ([plan] from utils/workEdits.js planJobs) → the jobs, each on its editor's Team Dashboard; each editor told once.
 * The day's one-editor hand-off (made before jobs) gives way: its task leaves that editor's list. → { ok, jobs } or { ok:false, … 409 }.
 */
export const makeJobs = async ({ rec, plan, credits, toPortfolio, actor }) => {
  let docs;
  try {
    docs = await WorkEdit.insertMany(
      plan.map((j) => ({
        footageId: rec._id,
        bookingId: rec.bookingId,
        day: rec.day,
        output: j.output,
        n: j.n,
        title: j.title,
        note: j.note,
        dueDate: j.dueDate,
        editorMemberId: oid(j.editorMemberId),
        editorName: j.editorName,
        credits: credits.map((c) => ({ employeeId: oid(c.id), name: c.name ?? '' })),
        toPortfolio,
        createdBy: actor?._id ?? null,
        createdByName: actor?.name ?? '',
      })),
      { ordered: true },
    );
  } catch (err) {
    if (err?.code === 11000) return { ok: false, message: 'Someone split this work just now — open it again.', code: 409 };
    throw err;
  }
  const w = await workNames(rec.bookingId);
  for (const d of docs) await ensureTask(d.toObject(), w, actor);
  if (rec.taskId) {
    await dropJobTask(rec.taskId);
    await WorkFootage.updateOne({ _id: rec._id }, { $set: { taskId: null, editorMemberId: null } });
  }
  await syncFootage(rec._id);
  // each editor told once, with all of theirs
  const users = await memberUserIds(docs.map((d) => d.editorMemberId));
  const byEditor = new Map();
  for (const d of docs) byEditor.set(idOf(d.editorMemberId), [...(byEditor.get(idOf(d.editorMemberId)) ?? []), d]);
  for (const [memberId, list] of byEditor) {
    const first = list[0];
    const edit = list.length === 1 ? first : { ...first.toObject(), title: list.map((d) => d.title).join(', ') };
    await send([users.get(memberId)], NOTIFICATION_TYPES.WORK_EDIT_ASSIGNED, W.assignedNotice({ edit, w }), actor, list.length === 1 ? first._id : null);
  }
  return { ok: true, jobs: docs.map((d) => d.toObject()) };
};

/** The head changes a job: its editor, due day, note, whose portfolio, or whether it goes in one. Saved only if unchanged since read. */
export const changeJob = async (edit, set, actor) => {
  const next = await WorkEdit.findOneAndUpdate({ _id: edit._id, updatedAt: edit.updatedAt }, { $set: set }, { new: true }).lean();
  if (!next) return { ok: false, message: 'Someone changed this edit just now — open it again.', code: 409 };
  const w = await workNames(next.bookingId);
  await ensureTask(next, w, actor);
  if (set.editorMemberId && idOf(set.editorMemberId) !== idOf(edit.editorMemberId)) {
    const users = await memberUserIds([next.editorMemberId]);
    await send([users.get(idOf(next.editorMemberId))], NOTIFICATION_TYPES.WORK_EDIT_ASSIGNED, W.assignedNotice({ edit: next, w }), actor, next._id);
  }
  await syncFootage(next.footageId);
  return { ok: true, edit: next };
};

/**
 * One move of a job (the person was checked against utils/workEdits.js editStep by the caller, who passes [to]). Saved only if the job
 * is still as it was read (status and number of versions) → { ok, edit } or { ok:false, message, code:409 }. Nothing else happens here:
 * the caller then calls afterMove (for an approval, once the file is in the gallery — or puts it back with undoApprove).
 */
export const moveJob = async (edit, { action, to, version = null, review = null }, actor) => {
  const now = new Date();
  const cond = { _id: edit._id, status: edit.status, versions: { $size: (edit.versions ?? []).length } };
  const update = { $set: { status: to, statusAt: now } };
  if (action === 'start') update.$set.startedAt = edit.startedAt ?? now;
  if (action === 'version') {
    update.$push = { versions: { $each: [version], $slice: -W.MAX_VERSIONS } };
    if (!edit.startedAt) update.$set.startedAt = now;
  }
  if (review) update.$push = { ...(update.$push ?? {}), reviews: review };
  if (action === 'approve') Object.assign(update.$set, { approvedAt: now, approvedByName: actor?.name ?? '' });
  if (action === 'reopen') Object.assign(update.$set, { approvedAt: null, approvedByName: '', itemId: null, itemFromEdit: false });
  if (action === 'cancel') update.$set.cancelledByName = actor?.name ?? '';
  const next = await WorkEdit.findOneAndUpdate(cond, update, { new: true }).lean();
  if (!next) return { ok: false, message: 'Someone changed this edit just now — open it again.', code: 409 };
  return { ok: true, edit: next };
};

/** The approval could not be finished (the file would not go in the gallery): the job is back where it was, waiting for review. */
export const undoApprove = (edit) =>
  WorkEdit.updateOne({ _id: edit._id, status: 'approved' }, { $set: { status: 'in_review', approvedAt: null, approvedByName: '' }, $pop: { reviews: 1 } });

/** After a move: the task, the footage state and the notices. [before] = the job as it was before the move (a reopen's gallery item). */
export const afterMove = async (next, action, { review = null, before = null } = {}, actor) => {
  // reopened: the approved file leaves the gallery (its artists' portfolios) — as "take it out" there does — when the job put it there;
  // a company-only file goes back to "in review" in Marketing's library
  if (action === 'reopen' && before?.assetId) await MarketingAsset.updateOne({ _id: before.assetId }, { $set: { stage: 'in_review', isFinal: false, approvedAt: null } });
  if (action === 'reopen' && before?.itemId && before.itemFromEdit) {
    const it = await PortfolioItem.findOneAndUpdate({ _id: before.itemId, status: 'published' }, { $set: { status: 'removed', removedAt: new Date(), removedByName: actor?.name ?? '' } }, { new: true }).lean();
    if (it) {
      await cancelReelTasks(it._id, 'its edit was reopened').catch(() => {});
      await untieOnLeave(it).catch(() => {});
    }
  }
  await syncTask(next);
  await syncFootage(next.footageId);
  const w = await workNames(next.bookingId);
  const editorUser = (await memberUserIds([next.editorMemberId])).get(idOf(next.editorMemberId));
  if (action === 'version') await send(await headIds(), NOTIFICATION_TYPES.WORK_EDIT_REVIEW, W.reviewNotice({ edit: next, w, who: actor?.name }), actor, next._id);
  if (action === 'send_back' || action === 'reopen') await send([editorUser], NOTIFICATION_TYPES.WORK_EDIT_CHANGES, W.changesNotice({ edit: next, w, who: actor?.name, note: review?.note ?? '' }), actor, next._id);
  if (action === 'approve') await send([editorUser], NOTIFICATION_TYPES.WORK_EDIT_APPROVED, W.approvedNotice({ edit: next, w, who: actor?.name, toPortfolio: next.toPortfolio }), actor, next._id);
};

/** A job as the app reads it. [me] = the viewer's team member id. */
export const editView = (e, { today = todayIst(), me = null, work = null } = {}) => {
  const versions = (e.versions ?? []).map((v, i) => ({ n: i + 1, url: v.url, fileName: v.fileName ?? '', mediaType: v.mediaType ?? '', note: v.note ?? '', at: v.at ?? null, byName: v.byName ?? '', uploaded: !!v.dropboxPath }));
  const last = (e.reviews ?? [])[(e.reviews ?? []).length - 1] ?? null;
  return {
    id: idOf(e),
    footageId: idOf(e.footageId),
    bookingId: idOf(e.bookingId),
    day: e.day,
    output: e.output,
    outputLabel: W.WORK_OUTPUTS[e.output]?.one ?? e.output,
    media: W.WORK_OUTPUTS[e.output]?.media ?? 'video',
    n: e.n,
    title: e.title,
    note: e.note ?? '',
    dueDate: e.dueDate ?? '',
    late: W.OPEN_STATUSES.includes(e.status) && !!e.dueDate && e.dueDate < today,
    editorMemberId: e.editorMemberId ? idOf(e.editorMemberId) : null,
    editorName: e.editorName ?? '',
    mine: !!me && idOf(e.editorMemberId) === idOf(me),
    status: e.status,
    statusLabel: W.STATUS_LABEL[e.status] ?? e.status,
    versions,
    lastReview: last ? { action: last.action, reasons: last.reasons ?? [], note: last.note ?? '', version: last.version ?? 0, at: last.at ?? null, byName: last.byName ?? '' } : null,
    credits: (e.credits ?? []).map((c) => ({ id: idOf(c.employeeId), name: c.name ?? '' })),
    toPortfolio: e.toPortfolio !== false,
    itemId: e.itemId ? idOf(e.itemId) : null,
    assetId: e.assetId ? idOf(e.assetId) : null,
    approvedAt: e.approvedAt ?? null,
    approvedByName: e.approvedByName ?? '',
    ...(work ? { client: work.client ?? '', bookingNumber: work.bookingNumber ?? '', service: work.service ?? '' } : {}),
  };
};
