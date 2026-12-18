// A shoot's edit jobs against the database (the rules are pure, in utils/shootEdits.js):
//   • syncShootEdits — after a shoot is made or changed: its planned outputs become edit rows, each given an editor and a due day and
//     put on that editor's Team Dashboard as a task; rows the plan no longer wants are cancelled while untouched.
//   • the moves of one edit — start, a version, approve, send back, reopen — each saved only if nobody moved it meanwhile, then the
//     task, the gallery asset and the notices follow.
// Notices are best-effort: one that fails never undoes the move.
import mongoose from 'mongoose';
import ShootEdit from '../models/ShootEdit.js';
import MarketingShoot from '../models/MarketingShoot.js';
import MarketingAsset from '../models/MarketingAsset.js';
import MarketingTask from '../models/MarketingTask.js';
import MarketingActivity from '../models/MarketingActivity.js';
import ContentItem from '../models/ContentItem.js';
import User from '../models/User.js';
import { MarketingTeamMember, MarketingMemberRole } from '../models/MarketingEod.js';
import { ADMIN_ROLES, getUserIdsByRoles, notify, NOTIFICATION_TYPES } from '../utils/notify.js';
import * as E from '../utils/shootEdits.js';
import { deliveredOf, mergeOutputs } from '../utils/marketingPortfolioStats.js';
import { loadPortfolioSettings } from './portfolioSettings.js';
import { syncShootProgress } from './shootProgress.js';
import { copyToFinal, shareWithEditors } from './shootDropbox.js';
import { applyRights, noticeFinalsReady } from './talent.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const nowIst = () => new Date(Date.now() + 5.5 * 3600 * 1000);
export const todayIst = () => nowIst().toISOString().slice(0, 10);

/** The team as it is today, with each member's current role name. */
export const teamWithRoles = async () => {
  const members = await MarketingTeamMember.find({ isActive: true }).select('name userId').lean();
  if (!members.length) return [];
  const month = todayIst().slice(0, 7);
  const rows = await MarketingMemberRole.find({ memberId: { $in: members.map((m) => m._id) }, fromMonth: { $lte: month } }).sort({ fromMonth: -1 }).populate('roleId').lean();
  const role = new Map();
  for (const r of rows) if (!role.has(idOf(r.memberId))) role.set(idOf(r.memberId), r.roleId?.name ?? '');
  return members.map((m) => ({ id: idOf(m), name: m.name, userId: m.userId ? idOf(m.userId) : null, roleName: role.get(idOf(m)) ?? '' }));
};

const openCounts = async () => {
  const rows = await ShootEdit.aggregate([{ $match: { status: { $in: E.OPEN_STATUSES }, editorMemberId: { $ne: null } } }, { $group: { _id: '$editorMemberId', n: { $sum: 1 } } }]);
  return new Map(rows.map((r) => [idOf(r._id), r.n]));
};

/**
 * Who reviews edits: the Creative Directors, the Marketing admins / managers by login role, and the team members whose role this month
 * is "Marketing Manager" (audit CP-11: they may approve, so they are told too) — active logins; admins when nobody.
 */
export const reviewerIds = async () => {
  const month = todayIst().slice(0, 7);
  const [cds, managers, roleRows] = await Promise.all([
    User.find({ creativeDirector: true, active: { $ne: false } }).select('_id').lean(),
    User.find({ role: { $in: ['marketing_admin', 'marketing_manager'] }, active: { $ne: false } }).select('_id').lean(),
    MarketingMemberRole.find({ fromMonth: { $lte: month } }).sort({ fromMonth: -1 }).populate('roleId').lean(),
  ]);
  // each member's role now (the latest from this month or before) → the Marketing Managers' logins
  const current = new Map();
  for (const r of roleRows) if (!current.has(idOf(r.memberId))) current.set(idOf(r.memberId), r.roleId?.name ?? '');
  const mgrMembers = [...current].filter(([, name]) => /^marketing manager$/i.test(name)).map(([id]) => id);
  const linked = mgrMembers.length ? await MarketingTeamMember.find({ _id: { $in: mgrMembers }, isActive: true, userId: { $ne: null } }).select('userId').lean() : [];
  const live = linked.length ? await User.find({ _id: { $in: linked.map((m) => m.userId) }, active: { $ne: false } }).select('_id').lean() : [];
  const ids = [...new Set([...cds, ...managers, ...live].map(idOf))];
  return ids.length ? ids : (await getUserIdsByRoles(ADMIN_ROLES)).map(idOf);
};

const memberUserId = async (memberId) => {
  if (!memberId) return null;
  const m = await MarketingTeamMember.findById(memberId).select('userId').lean();
  return m?.userId ? idOf(m.userId) : null;
};

const send = (recipients, type, notice, actor) =>
  notify({ recipients: recipients.filter(Boolean), type, title: notice.title, body: notice.body, link: E.EDITS_LINK, createdBy: actor?._id ?? null, excludeUserId: actor?._id ?? null });

const taskFor = (edit, shoot) => ({
  title: `Edit ${edit.title} — ${shoot.title}`.slice(0, 300),
  description: [`${edit.title} of the shoot "${shoot.title}" (${shoot.shootDate}).`, 'Open Portfolio Management → Editing to send each version for review.'].join('\n'),
  assigneeId: edit.editorMemberId,
  brand: shoot.brand ?? 'main',
  projectLabel: `Shoot: ${shoot.title}`.slice(0, 200),
  isDeliverable: true,
  dueDate: edit.dueDate ?? null,
  priority: 'medium',
});

/** Puts the edit on its editor's Team Dashboard (a task) — or moves the task to the new editor. Quiet on failure. */
const ensureTask = async (edit, shoot, actor) => {
  try {
    if (!edit.editorMemberId) return;
    if (edit.taskId) {
      const r = await MarketingTask.updateOne({ _id: edit.taskId }, { $set: { assigneeId: edit.editorMemberId, dueDate: edit.dueDate ?? null } });
      if (r.matchedCount) return;
      // its task is gone (deleted before job tasks were protected) — the editor gets a new one
    }
    const task = await MarketingTask.create({ ...taskFor(edit, shoot), createdBy: actor?._id ?? null });
    const set = await ShootEdit.updateOne({ _id: edit._id, taskId: edit.taskId ?? null }, { $set: { taskId: task._id } });
    if (!set.modifiedCount) await MarketingTask.deleteOne({ _id: task._id }); // another change linked one first
  } catch (err) {
    console.error('shoot edit task failed:', err.message);
  }
};

/**
 * A cancelled edit's task leaves the editor's list. It is removed — never closed as "completed", which counted cancelled work as done
 * in the completed numbers, the on-time rate and the editor's score. Hours logged on it keep their log (only the link to the task
 * goes, as when a task is deleted by hand); the edit itself keeps who cancelled it and when. Quiet on failure.
 */
export const dropJobTask = async (taskId) => {
  if (!taskId) return;
  await MarketingActivity.updateMany({ taskId }, { $set: { taskId: null } });
  await MarketingTask.deleteOne({ _id: taskId });
};

const closeTask = async (edit) => {
  if (!edit?.taskId) return;
  try {
    await dropJobTask(edit.taskId);
    await ShootEdit.updateOne({ _id: edit._id }, { $set: { taskId: null } });
  } catch (err) {
    console.error('shoot edit task close failed:', err.message);
  }
};

/**
 * The shoot is cancelled, or marked completed by hand: its edits still open (started or not) are cancelled and their tasks leave the
 * editors' lists (audit CP-5). Approved edits stay. → how many were cancelled. Never throws.
 */
export const closeOpenEdits = async (shootId, actor = null) => {
  try {
    const open = await ShootEdit.find({ shootId, status: { $in: E.OPEN_STATUSES } }).select('taskId status').lean();
    let n = 0;
    for (const e of open) {
      const r = await ShootEdit.updateOne({ _id: e._id, status: e.status }, { $set: { status: 'cancelled', statusAt: new Date(), cancelledByName: actor?.name ?? '' } });
      if (r.modifiedCount) {
        n += 1;
        await closeTask(e);
      }
    }
    return n;
  } catch (err) {
    console.error('closeOpenEdits failed:', err.message);
    return 0;
  }
};

/**
 * Deleting a shoot planned by mistake: its edits go with it while none was started; a started one refuses the delete (audit CP-15).
 * → { ok } or { ok:false, message }.
 */
export const dropShootEdits = async (shootId) => {
  const edits = await ShootEdit.find({ shootId }).select('status versions taskId').lean();
  const started = edits.filter((e) => e.status !== 'cancelled' && (e.status !== 'to_edit' || (e.versions ?? []).length));
  if (started.length) return { ok: false, message: `${started.length} of its edits ${started.length === 1 ? 'was' : 'were'} started. Cancel the shoot instead, so the work stays.` };
  const taskIds = edits.map((e) => e.taskId).filter(Boolean);
  // none was started, so their tasks go with them (a task left behind would lose its edit and turn into an ordinary task)
  for (const id of taskIds) await dropJobTask(id);
  await ShootEdit.deleteMany({ shootId });
  return { ok: true };
};

/** Per output, what the shoot already delivered WITHOUT an edit: assets added by hand and posts linked to it with no asset. */
const deliveredWithoutEdits = async (shoot) => {
  const fromEdits = new Set((await ShootEdit.distinct('assetId', { shootId: shoot._id, assetId: { $ne: null } })).map(idOf));
  const [assets, posts] = await Promise.all([
    MarketingAsset.find({ shootId: shoot._id }).select('kind tags stage isFinal approvedAt createdAt').lean(),
    ContentItem.find({ shootId: shoot._id, status: 'published', assetId: null }).select('title status contentType platform publishedDate scheduledDate shootId assetId').lean(),
  ]);
  const own = assets.filter((a) => !fromEdits.has(idOf(a)));
  return deliveredOf(mergeOutputs(own, posts));
};

/** The task follows the edit: editing → in progress, waiting for review → pending, approved → completed. */
const TASK_OF = { to_edit: 'not_started', editing: 'in_progress', changes: 'in_progress', in_review: 'pending', approved: 'completed' };
const syncTask = async (edit) => {
  if (!edit?.taskId) return;
  try {
    const status = TASK_OF[edit.status];
    if (!status) return;
    await MarketingTask.updateOne(
      { _id: edit.taskId },
      { $set: { status, progress: status === 'completed' ? 100 : status === 'pending' ? 80 : status === 'in_progress' ? 40 : 0, completedAt: status === 'completed' ? new Date() : null } },
    );
  } catch (err) {
    console.error('shoot edit task sync failed:', err.message);
  }
};

/**
 * After a shoot is made or changed: its planned outputs → edit rows. New rows get an editor (pickEditor) and a due day (dueFor) and
 * a task; the editor is told. Cancelled shoots cancel their untouched rows. Never throws.
 * Only shoots whose edits are run here (editsManaged — every shoot planned from now on, or an older one a manager asked for) get new
 * rows; a completed shoot gets none; outputs it already delivered without an edit need none (audit CP-1).
 * [manage] = a manager asked for an older shoot ("Make edit jobs"): it is marked editsManaged first.
 * → { created, cancelled, revived }
 */
export const syncShootEdits = async (shootOrId, actor = null, { manage = false } = {}) => {
  try {
    const settings = await loadPortfolioSettings();
    const days = settings.editDays;
    let shoot = shootOrId?._id && shootOrId.shootDate ? shootOrId : await MarketingShoot.findById(idOf(shootOrId)).lean();
    if (!shoot) return { created: 0, cancelled: 0, revived: 0 };
    if (manage && !shoot.editsManaged) {
      await MarketingShoot.updateOne({ _id: shoot._id }, { $set: { editsManaged: true } });
      shoot = { ...shoot, editsManaged: true };
    }
    const edits = await ShootEdit.find({ shootId: shoot._id }).select('output n status versions').lean();
    if (!shoot.editsManaged && !edits.length) return { created: 0, cancelled: 0, revived: 0 };
    const planned = shoot.status === 'cancelled' ? {} : shoot.planned ?? {};
    const makeNew = !!shoot.editsManaged && !['completed', 'cancelled'].includes(shoot.status);
    const delivered = makeNew || edits.length ? await deliveredWithoutEdits(shoot) : {};
    const plan = E.planEdits(planned, edits, { delivered, makeNew });
    if (!plan.create.length && !plan.cancel.length && !plan.revive.length) return { created: 0, cancelled: 0, revived: 0 };

    if (plan.cancel.length) {
      const untouched = { status: 'to_edit', 'versions.0': { $exists: false } };
      const gone = await ShootEdit.find({ _id: { $in: plan.cancel }, ...untouched }).select('taskId').lean();
      await ShootEdit.updateMany({ _id: { $in: gone.map((g) => g._id) }, ...untouched }, { $set: { status: 'cancelled', statusAt: new Date() } });
      // the edits were untouched: their tasks leave the editor's list (every one — a task left behind would lose its edit)
      for (const g of gone) if (g.taskId) await dropJobTask(g.taskId);
      await ShootEdit.updateMany({ _id: { $in: plan.cancel }, status: 'cancelled' }, { $set: { taskId: null } });
    }

    const team = await teamWithRoles();
    const counts = await openCounts();
    const due = E.dueFor(shoot, days);
    const touched = [];
    for (const id of plan.revive) {
      const e = await ShootEdit.findOneAndUpdate({ _id: id, status: 'cancelled' }, { $set: { status: 'to_edit', statusAt: new Date(), dueDate: due } }, { new: true }).lean();
      if (e) touched.push(e);
    }
    for (const c of plan.create) {
      try {
        touched.push((await ShootEdit.create({ shootId: shoot._id, ...c, dueDate: due })).toObject());
      } catch (err) {
        if (err?.code !== 11000) throw err; // made by a call that ran at the same time
      }
    }
    // an editor for each row that has none
    let unassigned = 0;
    const toldEditors = new Map();
    for (const e of touched) {
      if (!e.editorMemberId) {
        const pick = settings.switches.autoAssignEditors ? E.pickEditor({ crew: shoot.crew ?? [], members: team, openCounts: counts }) : null;
        if (!pick) {
          unassigned += 1;
          continue;
        }
        counts.set(pick.memberId, (counts.get(pick.memberId) ?? 0) + 1);
        await ShootEdit.updateOne({ _id: e._id, editorMemberId: null }, { $set: { editorMemberId: pick.memberId, editorName: pick.name, autoAssigned: true } });
        e.editorMemberId = pick.memberId;
        e.editorName = pick.name;
      }
      await ensureTask(e, shoot, actor);
      const list = toldEditors.get(idOf(e.editorMemberId)) ?? [];
      list.push(e);
      toldEditors.set(idOf(e.editorMemberId), list);
    }
    // one notice per editor (several reels of one shoot are one message)
    for (const [memberId, list] of toldEditors) {
      const userId = team.find((m) => m.id === memberId)?.userId ?? (await memberUserId(memberId));
      if (!userId) continue;
      const first = list[0];
      const notice = list.length === 1 ? E.assignedNotice({ edit: first, shoot }) : { title: `${list.length} new edits · ${shoot.title}`.slice(0, 140), body: `You are editing ${list.map((x) => x.title).join(', ')} of "${shoot.title}"${first.dueDate ? `, due ${first.dueDate}` : ''}.` };
      await send([userId], NOTIFICATION_TYPES.SHOOT_EDIT_ASSIGNED, notice, actor);
    }
    if (unassigned) await send(await reviewerIds(), NOTIFICATION_TYPES.SHOOT_EDIT_ASSIGNED, E.unassignedNotice({ shoot, count: unassigned }), actor);
    // editors with a Dropbox email get the shoot's folder on their computer
    await shareWithEditors(shoot);
    return { created: plan.create.length, cancelled: plan.cancel.length, revived: plan.revive.length };
  } catch (err) {
    console.error('syncShootEdits failed:', err.message);
    return { created: 0, cancelled: 0, revived: 0, error: err.message };
  }
};

/** A manager gives an edit to another editor (or changes its day): the task follows; the new editor is told. */
export const reassignEdit = async (edit, patch, actor) => {
  const set = { ...patch };
  if (patch.editorMemberId !== undefined) {
    if (patch.editorMemberId && !mongoose.isValidObjectId(patch.editorMemberId)) return { ok: false, message: 'Choose an editor from the team.', code: 400 };
    const m = patch.editorMemberId ? await MarketingTeamMember.findOne({ _id: patch.editorMemberId, isActive: true }).select('name userId').lean() : null;
    if (patch.editorMemberId && !m) return { ok: false, message: 'That editor is not on the team.', code: 404 };
    set.editorMemberId = m?._id ?? null;
    set.editorName = m?.name ?? '';
    set.autoAssigned = false;
  }
  const next = await ShootEdit.findOneAndUpdate({ _id: edit._id, updatedAt: edit.updatedAt }, { $set: set }, { new: true }).lean();
  if (!next) return { ok: false, message: 'Someone changed this edit just now — open it again.', code: 409 };
  const shoot = await MarketingShoot.findById(next.shootId).lean();
  if (next.editorMemberId) await ensureTask(next, shoot, actor);
  if (next.editorMemberId) await shareWithEditors(shoot);
  // who is in it changed on an approved edit → its rights again
  if (patch.talentKeys !== undefined && next.status === 'approved' && next.assetId) await applyRights(next.assetId, next, shoot);
  if (patch.editorMemberId !== undefined && next.editorMemberId && idOf(next.editorMemberId) !== idOf(edit.editorMemberId)) {
    const userId = await memberUserId(next.editorMemberId);
    if (userId) await send([userId], NOTIFICATION_TYPES.SHOOT_EDIT_ASSIGNED, E.assignedNotice({ edit: next, shoot }), actor);
  }
  return { ok: true, edit: next };
};

/**
 * One move of an edit (the person was already checked against utils/shootEdits.js nextStatus by the caller, who passes [to]).
 * Saved only if the edit is still as it was read (status and number of versions) → { ok, edit } or { ok:false, message, code:409 }.
 */
export const moveEdit = async (edit, { action, to, version = null, review = null }, actor) => {
  const now = new Date();
  const cond = { _id: edit._id, status: edit.status, versions: { $size: (edit.versions ?? []).length } };
  const update = { $set: { status: to, statusAt: now } };
  if (action === 'start') update.$set.startedAt = edit.startedAt ?? now;
  if (action === 'version') {
    update.$push = { versions: { $each: [version], $slice: -E.MAX_VERSIONS } };
    if (!edit.startedAt) update.$set.startedAt = now;
  }
  if (review) update.$push = { ...(update.$push ?? {}), reviews: review };
  if (action === 'approve') Object.assign(update.$set, { approvedAt: now, approvedByName: actor?.name ?? '' });
  if (action === 'reopen') Object.assign(update.$set, { approvedAt: null, approvedByName: '' });
  if (action === 'cancel') update.$set.cancelledByName = actor?.name ?? '';
  const next = await ShootEdit.findOneAndUpdate(cond, update, { new: true }).lean();
  if (!next) return { ok: false, message: 'Someone changed this edit just now — open it again.', code: 409 };
  const shoot = await MarketingShoot.findById(next.shootId).lean();

  // the gallery asset: an approved edit IS the shoot's delivered output; reopened, it no longer counts
  if (action === 'approve') {
    const assetId = await keepAsset(next, shoot, actor);
    // the rights of the people in it (Phase 4) — and a "see it first" link when someone asked for one
    await applyRights(assetId, next, shoot);
    // a bride's shoot with every output approved → "send her the finals"
    await noticeFinalsReady(next.shootId, await reviewerIds());
    // a clean copy in the shoot's "03 Final" folder (when Dropbox is on)
    await copyToFinal((await ShootEdit.findById(next._id).lean()) ?? next);
  }
  // reopened: its "see it first" answer was for the old version — the next one approved asks again (audit TL-9); a "changes" answer
  // stays to read until then
  if (action === 'reopen' && next.assetId) {
    await MarketingAsset.updateOne({ _id: next.assetId }, { $set: { stage: 'in_review', isFinal: false, approvedAt: null } });
    await MarketingAsset.updateOne({ _id: next.assetId, 'talentApproval.state': { $in: ['waiting', 'approved'] } }, { $unset: { talentApproval: 1 } });
  }
  if (action === 'cancel') await closeTask(next);
  else await syncTask(next);
  // the shoot moves on its own: editing started → Post-production; every edit approved → its milestone done
  await syncShootProgress(next.shootId);

  // the notices
  const editorUser = await memberUserId(next.editorMemberId);
  if (action === 'version') await send(await reviewerIds(), NOTIFICATION_TYPES.SHOOT_EDIT_REVIEW, E.reviewNotice({ edit: next, shoot, who: actor?.name }), actor);
  if (action === 'send_back' || action === 'reopen') await send([editorUser], NOTIFICATION_TYPES.SHOOT_EDIT_CHANGES, E.changesNotice({ edit: next, shoot, who: actor?.name, note: review?.note ?? '' }), actor);
  if (action === 'approve') await send([editorUser], NOTIFICATION_TYPES.SHOOT_EDIT_APPROVED, E.approvedEditNotice({ edit: next, shoot, who: actor?.name }), actor);
  return { ok: true, edit: await ShootEdit.findById(next._id).lean(), shoot };
};

/** Approved: the edit's last version becomes (or updates) its final gallery asset. */
const keepAsset = async (edit, shoot, actor) => {
  const last = (edit.versions ?? [])[edit.versions.length - 1];
  const fields = E.assetForEdit(edit, shoot, last);
  const set = { ...fields, approvedAt: new Date(), ownerName: edit.editorName ?? '' };
  if (edit.assetId && (await MarketingAsset.exists({ _id: edit.assetId }))) {
    await MarketingAsset.updateOne({ _id: edit.assetId }, { $set: set });
    return edit.assetId;
  }
  const asset = await MarketingAsset.create({ ...set, createdBy: actor?._id ?? null });
  await ShootEdit.updateOne({ _id: edit._id }, { $set: { assetId: asset._id } });
  return asset._id;
};

/** The edit as the app reads it. */
export const editView = (e, { today = todayIst(), me = null, shoot = null } = {}) => {
  const versions = (e.versions ?? []).map((v, i) => ({ n: i + 1, url: v.url, fileName: v.fileName ?? '', note: v.note ?? '', at: v.at, byName: v.byName ?? '', inCompanyDropbox: !!v.dropboxPath }));
  const last = (e.reviews ?? [])[(e.reviews ?? []).length - 1] ?? null;
  return {
    id: idOf(e),
    shootId: idOf(e.shootId),
    ...(shoot ? { shoot: { id: idOf(shoot), title: shoot.title, shootDate: shoot.shootDate, brand: shoot.brand ?? 'main', status: shoot.status } } : {}),
    output: e.output,
    n: e.n,
    title: e.title,
    brief: { notes: e.brief?.notes ?? '', length: e.brief?.length ?? '', format: e.brief?.format ?? '', musicRef: e.brief?.musicRef ?? '', frameKeys: e.brief?.frameKeys ?? [] },
    talentKeys: e.talentKeys ?? [],
    editor: e.editorMemberId ? { memberId: idOf(e.editorMemberId), name: e.editorName ?? '' } : null,
    autoAssigned: !!e.autoAssigned,
    mine: !!me && idOf(e.editorMemberId) === idOf(me),
    dueDate: e.dueDate ?? null,
    late: E.isLate(e, today),
    status: e.status,
    statusLabel: E.STATUS_LABEL[e.status] ?? e.status,
    statusAt: e.statusAt ?? null,
    versions,
    lastReview: last ? { action: last.action, reasons: last.reasons ?? [], reasonLabels: (last.reasons ?? []).map((k) => E.EDIT_REASONS.find((r) => r.key === k)?.label ?? k), note: last.note ?? '', version: last.version ?? 0, at: last.at, byName: last.byName ?? '' } : null,
    assetId: e.assetId ? idOf(e.assetId) : null,
    approvedAt: e.approvedAt ?? null,
    approvedByName: e.approvedByName ?? '',
  };
};
