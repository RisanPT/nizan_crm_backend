import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import MarketingShoot from '../models/MarketingShoot.js';
import ShootEdit from '../models/ShootEdit.js';
import ShootTemplate from '../models/ShootTemplate.js';
import PortfolioAutomation from '../models/PortfolioAutomation.js';
import Booking from '../models/Booking.js';
import { canManageCreative } from './marketingEodController.js';
import * as D from '../services/dropbox.js';
import * as SD from '../services/shootDropbox.js';
import { moveEdit, todayIst } from '../services/shootEdits.js';
import { syncShootProgress } from '../services/shootProgress.js';
import { loadPortfolioSettings, _resetPortfolioSettings } from '../services/portfolioSettings.js';
import { SWITCHES, cleanSettings } from '../utils/portfolioAutomation.js';
import { cleanTemplate, templateFromShoot, STARTER_TEMPLATES } from '../utils/shootTemplates.js';
import { sizeLabel } from '../utils/workFootage.js';

// Portfolio automation (2026-12-17): a shoot's Dropbox folder (prepare, "I've uploaded — check", unsorted files), the Automation
// settings (switches, days, the gallery's company copies), shoot templates and suggested shoots. Routes in
// routes/marketingPortfolioRoutes.js behind the Portfolio guard; settings and templates' changes are a manager's or the Creative
// Director's.

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const bad = (res, message, status = 400) => {
  res.status(status);
  throw new Error(message);
};
const managerOnly = (req, res) => {
  if (!canManageCreative(req.user)) bad(res, 'Only a Marketing Manager or the Creative Director can change this.', 403);
};
const loadShoot = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) bad(res, 'That shoot was not found.', 404);
  const s = await MarketingShoot.findById(req.params.id).lean();
  if (!s) bad(res, 'That shoot was not found.', 404);
  return s;
};
const dropboxView = (s, user) => ({
  enabled: D.dropboxEnabled(),
  ready: !!s.dropbox?.path,
  path: canManageCreative(user) ? s.dropbox?.path ?? '' : '',
  rawRequestUrl: s.dropbox?.rawRequestUrl ?? '',
  rawFiles: s.dropbox?.rawFiles ?? 0,
  rawSize: sizeLabel(s.dropbox?.rawBytes ?? 0),
  rawAt: s.dropbox?.rawAt ?? null,
  unsorted: (s.dropbox?.unsorted ?? []).map((u) => ({ path: u.path, name: u.name, size: sizeLabel(u.size ?? 0), at: u.at })),
  checkedAt: s.dropbox?.checkedAt ?? null,
  problem: s.dropbox?.problem ?? '',
});

// ── a shoot's Dropbox folder ────────────────────────────────────────────────────────────────────────────────────────────────

// @route POST /shoots/:id/dropbox/prepare — make its folder and raw upload page now (anyone on the team)
export const prepareShootDropbox = asyncHandler(async (req, res) => {
  const s = await loadShoot(req, res);
  if (!D.dropboxEnabled()) bad(res, 'Dropbox is not connected on this server yet — paste links instead.', 409);
  await SD.prepareShootFolder(s, { force: true });
  const after = await MarketingShoot.findById(s._id).lean();
  if (!after.dropbox?.path) bad(res, after.dropbox?.problem || 'Dropbox could not make the folder. Try again in a minute.', 502);
  res.json(dropboxView(after, req.user));
});

// @route POST /shoots/:id/dropbox/check — "I've uploaded": raw footage and edits picked up now
export const checkShootDropbox = asyncHandler(async (req, res) => {
  const s = await loadShoot(req, res);
  if (!D.dropboxEnabled()) bad(res, 'Dropbox is not connected on this server yet — paste links instead.', 409);
  if (!s.dropbox?.path) await SD.prepareShootFolder(s, { force: true });
  const fresh = await MarketingShoot.findById(s._id).lean();
  const raw = await SD.pickUpRaw(fresh);
  const edits = await SD.pickUpEdits(await MarketingShoot.findById(s._id).lean(), moveEdit);
  await syncShootProgress(s._id);
  const after = await MarketingShoot.findById(s._id).lean();
  res.json({ raw, edits, dropbox: dropboxView(after, req.user), status: after.status });
});

// @route POST /shoots/:id/unsorted/assign { path, editId } — a file in "02 Edits" that matched no edit becomes this edit's version
export const assignUnsorted = asyncHandler(async (req, res) => {
  const s = await loadShoot(req, res);
  const path = String(req.body?.path ?? '');
  const file = (s.dropbox?.unsorted ?? []).find((u) => u.path === path);
  if (!file) bad(res, 'That file is no longer waiting.', 404);
  if (!mongoose.isValidObjectId(req.body?.editId)) bad(res, 'Choose the edit it belongs to.');
  const edit = await ShootEdit.findOne({ _id: req.body.editId, shootId: s._id }).lean();
  if (!edit) bad(res, 'That edit is not on this shoot.', 404);
  const r = await SD.attachFile({ edit, path: file.path, name: file.name, byName: req.user?.name, actor: req.user, moveEdit });
  if (!r.ok) bad(res, r.message, r.code ?? 409);
  await MarketingShoot.updateOne({ _id: s._id }, { $pull: { 'dropbox.unsorted': { path } } });
  res.json({ ok: true, editId: idOf(edit), status: r.edit?.status });
});

// @route DELETE /shoots/:id/unsorted { path } — not an edit (the file stays in Dropbox)
export const dismissUnsorted = asyncHandler(async (req, res) => {
  const s = await loadShoot(req, res);
  const path = String(req.body?.path ?? req.query.path ?? '');
  await MarketingShoot.updateOne({ _id: s._id }, { $pull: { 'dropbox.unsorted': { path } } });
  res.json({ ok: true });
});

// ── Setup → Automation ──────────────────────────────────────────────────────────────────────────────────────────────────────

const automationView = async (user) => {
  const settings = await loadPortfolioSettings({ fresh: true });
  return {
    switches: SWITCHES.map((s) => ({ key: s.key, label: s.label, on: settings.switches[s.key] })),
    editDays: settings.editDays,
    reviewWaitDays: settings.reviewWaitDays,
    postByDays: settings.postByDays,
    reminderAt: `${String(Math.floor(settings.reminderAtMin / 60)).padStart(2, '0')}:${String(settings.reminderAtMin % 60).padStart(2, '0')}`,
    dropbox: { enabled: D.dropboxEnabled(), root: canManageCreative(user) ? D.dropboxRoot() : '' },
    gather: { ...(await SD.gatherCounts()), startedAt: settings.gatherStartedAt, startedByName: settings.gatherStartedByName, on: settings.switches.keepCompanyCopies },
    canChange: canManageCreative(user),
  };
};

// @route GET /automation
export const getAutomation = asyncHandler(async (req, res) => {
  res.json(await automationView(req.user));
});

// @route PUT /automation { switches?, editDays?, reviewWaitDays?, postByDays?, reminderAt? }
export const saveAutomation = asyncHandler(async (req, res) => {
  managerOnly(req, res);
  const v = cleanSettings(req.body);
  if (!v.ok) bad(res, v.message);
  // the company copies start only through the gather button (after its dry run)
  if (v.value['switches.keepCompanyCopies'] === true && !(await loadPortfolioSettings({ fresh: true })).gatherStartedAt) bad(res, 'Start the company copies with "Copy the gallery videos" (it shows how many first).', 409);
  await PortfolioAutomation.updateOne({ key: 'main' }, { $set: { ...v.value, updatedByName: req.user?.name ?? '' } }, { upsert: true });
  _resetPortfolioSettings();
  res.json(await automationView(req.user));
});

// @route POST /automation/gather { start?: true, stop?: true, retry?: true } — no body = the dry run (counts only)
export const gatherVideos = asyncHandler(async (req, res) => {
  const b = req.body ?? {};
  if (b.start || b.stop || b.retry) managerOnly(req, res);
  if (b.start) {
    if (!D.dropboxEnabled()) bad(res, 'Connect Dropbox on the server first.', 409);
    await PortfolioAutomation.updateOne({ key: 'main' }, { $set: { 'switches.keepCompanyCopies': true, gatherStartedAt: new Date(), gatherStartedByName: req.user?.name ?? '' } }, { upsert: true });
    _resetPortfolioSettings();
    await SD.gatherStep({ batch: 20 });
  }
  if (b.stop) {
    await PortfolioAutomation.updateOne({ key: 'main' }, { $set: { 'switches.keepCompanyCopies': false } }, { upsert: true });
    _resetPortfolioSettings();
  }
  if (b.retry) await SD.retryFailedGathers();
  res.json(await automationView(req.user));
});

// @route POST /automation/make-folders — every open shoot without a folder gets one now
export const makeMissingFolders = asyncHandler(async (req, res) => {
  managerOnly(req, res);
  if (!D.dropboxEnabled()) bad(res, 'Connect Dropbox on the server first.', 409);
  const shoots = await MarketingShoot.find({ status: { $nin: ['cancelled', 'completed'] }, 'dropbox.path': { $in: ['', null] } }).sort({ shootDate: 1 }).limit(50).lean();
  let made = 0;
  for (const s of shoots) if ((await SD.prepareShootFolder(s, { force: true }))?.path) made += 1;
  res.json({ made, left: Math.max(0, (await MarketingShoot.countDocuments({ status: { $nin: ['cancelled', 'completed'] }, 'dropbox.path': { $in: ['', null] } }))) });
});

// @route GET /automation/space — the company Dropbox's space, and the biggest shoots by raw footage
export const getDropboxSpace = asyncHandler(async (req, res) => {
  managerOnly(req, res);
  if (!D.dropboxEnabled()) bad(res, 'Connect Dropbox on the server first.', 409);
  const space = await D.spaceUsage();
  const big = await MarketingShoot.find({ 'dropbox.rawBytes': { $gt: 0 } }).sort({ 'dropbox.rawBytes': -1 }).limit(10).select('title code shootDate dropbox.rawBytes dropbox.rawFiles').lean();
  res.json({
    used: sizeLabel(space.usedBytes),
    allocated: space.allocatedBytes ? sizeLabel(space.allocatedBytes) : '',
    usedPct: space.allocatedBytes ? Math.round((space.usedBytes / space.allocatedBytes) * 100) : null,
    biggest: big.map((s) => ({ id: idOf(s), title: s.title, code: s.code ?? '', shootDate: s.shootDate, raw: sizeLabel(s.dropbox.rawBytes), files: s.dropbox.rawFiles ?? 0 })),
  });
});

// ── templates ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

const templateView = (t) => ({ id: idOf(t), name: t.name, kind: t.kind, category: t.category, shootType: t.shootType, pillar: t.pillar, brief: t.brief ?? {}, planned: t.planned ?? {}, checklist: t.checklist ?? [], storyboard: t.storyboard ?? [], crewRoles: t.crewRoles ?? [], costLines: t.costLines ?? [], talentKinds: t.talentKinds ?? [], editDays: t.editDays ?? null, isDefault: !!t.isDefault });

// @route GET /templates — the starting five are made the first time
export const listTemplates = asyncHandler(async (req, res) => {
  if (!(await ShootTemplate.exists({}))) await ShootTemplate.insertMany(STARTER_TEMPLATES.map((t) => ({ ...t, createdByName: 'Team N' })));
  const rows = await ShootTemplate.find({ archived: false }).sort({ isDefault: -1, name: 1 }).lean();
  res.json({ items: rows.map(templateView), canChange: canManageCreative(req.user) });
});

// @route POST /templates
export const createTemplate = asyncHandler(async (req, res) => {
  managerOnly(req, res);
  const v = cleanTemplate(req.body);
  if (!v.ok) bad(res, v.message);
  if (v.value.isDefault) await ShootTemplate.updateMany({}, { $set: { isDefault: false } });
  const t = await ShootTemplate.create({ ...v.value, createdByName: req.user?.name ?? '' });
  res.status(201).json(templateView(t.toObject()));
});

// @route PUT /templates/:id
export const updateTemplate = asyncHandler(async (req, res) => {
  managerOnly(req, res);
  if (!mongoose.isValidObjectId(req.params.id)) bad(res, 'That template was not found.', 404);
  const v = cleanTemplate(req.body);
  if (!v.ok) bad(res, v.message);
  if (v.value.isDefault) await ShootTemplate.updateMany({ _id: { $ne: req.params.id } }, { $set: { isDefault: false } });
  const t = await ShootTemplate.findOneAndUpdate({ _id: req.params.id, archived: false }, { $set: v.value }, { new: true }).lean();
  if (!t) bad(res, 'That template was not found.', 404);
  res.json(templateView(t));
});

// @route DELETE /templates/:id — archived (kept for the record, out of the list)
export const archiveTemplate = asyncHandler(async (req, res) => {
  managerOnly(req, res);
  if (!mongoose.isValidObjectId(req.params.id)) bad(res, 'That template was not found.', 404);
  await ShootTemplate.updateOne({ _id: req.params.id }, { $set: { archived: true, isDefault: false } });
  res.json({ ok: true });
});

// @route POST /shoots/:id/template { name } — this shoot's plan as a template
export const saveShootAsTemplate = asyncHandler(async (req, res) => {
  managerOnly(req, res);
  const s = await loadShoot(req, res);
  const v = cleanTemplate(templateFromShoot(s, req.body?.name));
  if (!v.ok) bad(res, v.message);
  const t = await ShootTemplate.create({ ...v.value, createdByName: req.user?.name ?? '' });
  res.status(201).json(templateView(t.toObject()));
});

// ── suggested shoots ────────────────────────────────────────────────────────────────────────────────────────────────────────

const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

// @route GET /suggested-shoots — works marked "content creation required" in the next 30 days that no shoot covers yet
export const getSuggestedShoots = asyncHandler(async (req, res) => {
  const today = todayIst();
  const until = addDays(today, 30);
  const bookings = await Booking.find({ contentCreationRequired: true, status: { $not: /^cancel/i } })
    .select('bookingNumber customerName service selectedDates district venueGeo assignedStaff')
    .limit(500)
    .lean();
  const daysOf = (b) => (b.selectedDates ?? []).map((d) => String(d).slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  const near = bookings.map((b) => ({ b, day: daysOf(b).find((d) => d >= today && d <= until) })).filter((x) => x.day);
  const covered = new Set((await MarketingShoot.find({ bookingId: { $in: near.map((x) => x.b._id) }, status: { $ne: 'cancelled' } }).select('bookingId').lean()).map((s) => idOf(s.bookingId)));
  const items = near
    .filter((x) => !covered.has(idOf(x.b)))
    .sort((a, b) => (a.day < b.day ? -1 : 1))
    .slice(0, 30)
    .map(({ b, day }) => ({
      bookingId: idOf(b),
      bookingNumber: b.bookingNumber ?? '',
      customerName: b.customerName ?? '',
      service: b.service ?? '',
      day,
      // the plan, filled in: the bridal template's outputs; the work's artists as crew
      prefill: {
        title: `${b.service || 'Bridal'} · ${b.bookingNumber ?? ''}`.trim(),
        shootDate: day,
        bookingId: idOf(b),
        // the venue's locality and district only — the booking's street address (often her home) and map pin are not handed to every
        // Marketing member (CP-16); the planner adds the exact place from the booking when they make the plan
        location: [...new Set([b.venueGeo?.area, b.venueGeo?.districtName || b.venueGeo?.district || b.district].map((x) => String(x ?? '').trim()).filter(Boolean))].join(', '),
        mapUrl: '',
        crew: (b.assignedStaff ?? []).map((s) => ({ employeeId: idOf(s.employeeId), name: s.artistName ?? '', role: s.role ?? '' })),
        templateKind: 'bridal',
      },
    }));
  res.json({ items });
});
