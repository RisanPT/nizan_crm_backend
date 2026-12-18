import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import ShootEdit from '../models/ShootEdit.js';
import MarketingShoot from '../models/MarketingShoot.js';
import { canManageCreative, findOwnMember } from './marketingEodController.js';
import * as E from '../utils/shootEdits.js';
import { editView, moveEdit, reassignEdit, syncShootEdits, teamWithRoles, todayIst } from '../services/shootEdits.js';

// A shoot's EDIT JOBS (Portfolio Management → a shoot → Edits, and the Editing board). Routes in routes/marketingPortfolioRoutes.js
// (/api/marketing/portfolio/edits…), behind the Portfolio guard (Marketing / the Creative Director). Anyone there reads; an edit's
// editor starts it and sends versions; a REVIEWER (a Marketing Manager, the Creative Director, admin) approves or sends back — never an
// edit they made. Rules: utils/shootEdits.js; database: services/shootEdits.js.

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const bad = (res, message, status = 400) => {
  res.status(status);
  throw new Error(message);
};

const whoIs = async (user) => {
  const own = await findOwnMember(user);
  return { memberId: own ? idOf(own._id) : null, userId: user?._id ? idOf(user._id) : null, reviewer: canManageCreative(user) };
};

const loadEdit = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) bad(res, 'That edit was not found.', 404);
  const e = await ShootEdit.findById(req.params.id).lean();
  if (!e) bad(res, 'That edit was not found.', 404);
  return e;
};

const refuse = (res, r) => bad(res, r.message, r.code ?? 409);

// @route GET /edits/setup — the send-back reasons and the team (editors first) for the pickers
export const getEditSetup = asyncHandler(async (req, res) => {
  const team = await teamWithRoles();
  const who = await whoIs(req.user);
  res.json({
    reasons: E.EDIT_REASONS,
    statuses: E.EDIT_STATUSES.filter((s) => s !== 'cancelled').map((s) => ({ key: s, label: E.STATUS_LABEL[s] })),
    editors: team
      .map((m) => ({ id: m.id, name: m.name, role: m.roleName, editor: E.isEditorRole(m.roleName) }))
      .sort((a, b) => Number(b.editor) - Number(a.editor) || a.name.localeCompare(b.name)),
    me: who.memberId,
    isReviewer: who.reviewer,
  });
});

// @route GET /edits?state=&editor=me|none|<memberId>&brand=&late=1&shootId=&page=&limit= — the Editing board
export const listEdits = asyncHandler(async (req, res) => {
  const today = todayIst();
  const who = await whoIs(req.user);
  const base = { status: { $ne: 'cancelled' } };
  const editor = String(req.query.editor ?? '');
  if (editor === 'me') base.editorMemberId = who.memberId ?? new mongoose.Types.ObjectId();
  else if (editor === 'none') base.editorMemberId = null;
  else if (mongoose.isValidObjectId(editor)) base.editorMemberId = new mongoose.Types.ObjectId(editor);
  if (mongoose.isValidObjectId(req.query.shootId)) base.shootId = new mongoose.Types.ObjectId(String(req.query.shootId));
  const brand = String(req.query.brand ?? 'all');
  if (!['all', 'main', 'kerala'].includes(brand)) bad(res, 'Choose All, Main or Kerala.');
  if (brand !== 'all') {
    const ids = (await MarketingShoot.find({ brand }).select('_id').lean()).map((s) => s._id);
    base.shootId = base.shootId ? (ids.some((i) => idOf(i) === idOf(base.shootId)) ? base.shootId : new mongoose.Types.ObjectId()) : { $in: ids };
  }
  // approved ones stay on the board for 30 days
  const since = new Date(Date.now() - 30 * 864e5);
  const shown = { $or: [{ status: { $in: E.OPEN_STATUSES } }, { status: 'approved', approvedAt: { $gte: since } }] };
  const all = await ShootEdit.find({ ...base, ...shown }).select('status dueDate').lean();
  const counts = Object.fromEntries(['to_edit', 'editing', 'in_review', 'changes', 'approved'].map((s) => [s, all.filter((e) => e.status === s).length]));
  counts.late = all.filter((e) => E.isLate(e, today)).length;

  const state = String(req.query.state ?? 'open');
  const q = { ...base };
  if (state === 'open') q.status = { $in: E.OPEN_STATUSES };
  else if (state === 'approved') Object.assign(q, { status: 'approved', approvedAt: { $gte: since } });
  else if (E.OPEN_STATUSES.includes(state)) q.status = state;
  else if (state !== 'all') bad(res, 'Unknown list.');
  else Object.assign(q, shown);
  if (req.query.late === '1') Object.assign(q, { status: { $in: E.OPEN_STATUSES }, dueDate: { $lt: today } });

  const pageSize = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 100);
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const total = await ShootEdit.countDocuments(q);
  // open work by its due day (none last), then the newest
  const rows = await ShootEdit.find(q).sort({ dueDate: 1, statusAt: -1, _id: 1 }).skip((page - 1) * pageSize).limit(pageSize).lean();
  const shoots = await MarketingShoot.find({ _id: { $in: [...new Set(rows.map((r) => idOf(r.shootId)))] } }).select('title shootDate brand status').lean();
  const byShoot = new Map(shoots.map((s) => [idOf(s), s]));
  res.json({
    counts,
    total,
    page,
    pageSize,
    isReviewer: who.reviewer,
    me: who.memberId,
    items: rows.map((r) => editView(r, { today, me: who.memberId, shoot: byShoot.get(idOf(r.shootId)) ?? null })),
  });
});

// @route GET /shoots/:id/edits — one shoot's edits. Reading never makes any (audit CP-1): a shoot planned before edit jobs existed
// shows `managed: false` and a manager may ask for them (POST /shoots/:id/edits/make)
export const listShootEdits = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) bad(res, 'That shoot was not found.', 404);
  const shoot = await MarketingShoot.findById(req.params.id).lean();
  if (!shoot) bad(res, 'That shoot was not found.', 404);
  const today = todayIst();
  const who = await whoIs(req.user);
  const rows = await ShootEdit.find({ shootId: shoot._id, status: { $ne: 'cancelled' } }).lean();
  rows.sort((a, b) => E.OUTPUT_ORDER.indexOf(a.output) - E.OUTPUT_ORDER.indexOf(b.output) || a.n - b.n);
  res.json({ summary: E.editsSummary(rows, today), managed: !!shoot.editsManaged, isReviewer: who.reviewer, me: who.memberId, items: rows.map((r) => editView(r, { today, me: who.memberId })) });
});

// @route POST /shoots/:id/edits/make — a manager runs an older shoot's planned outputs as edit jobs (outputs it already delivered need
// none). Not for a cancelled or completed shoot.
export const makeShootEdits = asyncHandler(async (req, res) => {
  if (!canManageCreative(req.user)) bad(res, 'Only a Marketing Manager or the Creative Director can make edit jobs.', 403);
  if (!mongoose.isValidObjectId(req.params.id)) bad(res, 'That shoot was not found.', 404);
  const shoot = await MarketingShoot.findById(req.params.id).lean();
  if (!shoot) bad(res, 'That shoot was not found.', 404);
  if (['cancelled', 'completed'].includes(shoot.status)) bad(res, `This shoot is ${shoot.status} — it needs no edit jobs.`, 409);
  const r = await syncShootEdits(shoot, req.user, { manage: true });
  if (r.error) bad(res, 'The edit jobs could not be made just now — try again.', 500);
  res.json(r);
});

// @route PUT /edits/:id { title?, brief?, editorMemberId?, dueDate? } — a reviewer sets the brief, the editor, the day
export const updateEdit = asyncHandler(async (req, res) => {
  const e = await loadEdit(req, res);
  const who = await whoIs(req.user);
  const mine = !!who.memberId && idOf(e.editorMemberId) === who.memberId;
  const v = E.cleanEditPatch(req.body);
  if (!v.ok) bad(res, v.message);
  // its editor may write the brief notes (what they plan), never the editor or the day
  const onlyBrief = Object.keys(v.value).every((k) => k === 'brief' || k === 'talentKeys'); // the editor may also tick who is in it
  if (!who.reviewer && !(mine && onlyBrief)) bad(res, 'Only a Marketing Manager or the Creative Director can change who edits it and by when.', 403);
  if (e.status === 'cancelled') bad(res, 'This edit was cancelled — the shoot no longer plans it.', 409);
  // who is in it decides what may be posted (audit TL-5): only the shoot's own people, and once approved only a reviewer changes it
  if (v.value.talentKeys !== undefined) {
    if (e.status === 'approved' && !who.reviewer) bad(res, 'It is approved — only a Marketing Manager or the Creative Director can change who is in it.', 403);
    const shoot = await MarketingShoot.findById(e.shootId).select('talent').lean();
    const known = new Set((shoot?.talent ?? []).map((l) => l.key));
    const unknown = v.value.talentKeys.filter((k) => !known.has(k));
    if (unknown.length) bad(res, 'Tick people from this shoot\'s talent list.', 400);
  }
  const r = await reassignEdit(e, v.value, req.user);
  if (!r.ok) refuse(res, r);
  res.json(editView(r.edit, { me: who.memberId }));
});

// @route POST /edits/:id/start — its editor starts it
export const startEdit = asyncHandler(async (req, res) => {
  const e = await loadEdit(req, res);
  const who = await whoIs(req.user);
  const step = E.nextStatus(e, 'start', who);
  if (!step.ok) refuse(res, step);
  const r = await moveEdit(e, { action: 'start', to: step.status }, req.user);
  if (!r.ok) refuse(res, r);
  res.json(editView(r.edit, { me: who.memberId }));
});

// @route POST /edits/:id/version { url, note } — a version for review (a Dropbox / Drive link)
export const addEditVersion = asyncHandler(async (req, res) => {
  const e = await loadEdit(req, res);
  const who = await whoIs(req.user);
  const step = E.nextStatus(e, 'version', who);
  if (!step.ok) refuse(res, step);
  const v = E.cleanVersionLink(req.body);
  if (!v.ok) bad(res, v.message);
  const version = { url: v.value.url, fileName: v.value.fileName, note: v.value.note, at: new Date(), byName: req.user?.name ?? '', by: req.user?._id ?? null };
  const r = await moveEdit(e, { action: 'version', to: step.status, version }, req.user);
  if (!r.ok) refuse(res, r);
  res.status(201).json(editView(r.edit, { me: who.memberId }));
});

// @route PUT /edits/:id/review { action: approve|send_back|reopen|cancel, reasons?, note?, version } — a reviewer decides
export const reviewEdit = asyncHandler(async (req, res) => {
  const e = await loadEdit(req, res);
  const who = await whoIs(req.user);
  const action = String(req.body?.action ?? '');
  if (!['approve', 'send_back', 'reopen', 'cancel'].includes(action)) bad(res, 'Choose approve, send back, reopen or cancel.');
  const step = E.nextStatus(e, action, who);
  if (!step.ok) refuse(res, step);
  const count = (e.versions ?? []).length;
  // the version the reviewer watched must still be the newest (a new one may have come in meanwhile)
  if (!['reopen', 'cancel'].includes(action) && Number(req.body?.version) !== count) bad(res, 'A new version just came in — watch it first.', 409);
  let reasons = [];
  let note = String(req.body?.note ?? '').trim().slice(0, E.MAX_EDIT_NOTE);
  if (action === 'send_back' || action === 'reopen') {
    const v = E.cleanSendBack(req.body);
    if (!v.ok) bad(res, v.message);
    ({ reasons, note } = v.value);
  }
  const review = { action, reasons, note, version: count, at: new Date(), byName: req.user?.name ?? '', by: req.user?._id ?? null };
  const r = await moveEdit(e, { action, to: step.status, review }, req.user);
  if (!r.ok) refuse(res, r);
  res.json(editView(r.edit, { me: who.memberId }));
});
