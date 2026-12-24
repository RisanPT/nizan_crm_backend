import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import MarketingAsset from '../models/MarketingAsset.js';
import PortfolioItem from '../models/PortfolioItem.js';
import PortfolioUpload from '../models/PortfolioUpload.js';
import WorkEdit from '../models/WorkEdit.js';
import WorkFootage from '../models/WorkFootage.js';
import { canEnterCreative } from './contentController.js';
import { findOwnMember, isManagerOrAdmin } from './marketingEodController.js';
import { addItemsToWork, creditsFor, workDayFor, workFor } from './artistGalleryController.js';
import * as W from '../utils/workEdits.js';
import { isEditorRole } from '../utils/shootEdits.js';
import { dayTeamOf } from '../utils/galleryWorks.js';
import { parseDropboxMedia } from '../utils/portfolioLinks.js';
import { portfolioOfBrand } from '../utils/marketingSocialsInput.js';
import { footageState, sizeLabel } from '../utils/workFootage.js';
import { teamWithRoles, todayIst } from '../services/shootEdits.js';
import { PORTFOLIO_BOOKING_FIELDS, rawFilesOf } from '../services/artistPortfolio.js';
import { DropboxProblem, sharedLinkFor } from '../services/dropbox.js';
import * as S from '../services/workEdits.js';

// The EDIT JOBS of a bride's work day (user, 2026-12-23) — routes in routes/workFootageRoutes.js (/api/work-footage/…), Marketing only
// (and the Creative Director, who sees Marketing's creative screens). The MARKETING HEAD (Marketing Admin / Manager, or admin) splits the
// day's raw footage into jobs and reviews them; a job's EDITOR (a Marketing team member) starts it, downloads the raw files and sends the
// edited file — uploaded from the app (controllers/portfolioUploadController.js startWorkEditUpload → finishWorkEditUpload here) or as a
// Dropbox link. Approved: into the gallery under the bride's work and the artists ticked (their portfolios), or — "Show in artist
// portfolio" off — Marketing's library only. Rules: utils/workEdits.js; database: services/workEdits.js.

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const isId = (v) => mongoose.isValidObjectId(String(v ?? '')) && /^[a-f\d]{24}$/i.test(String(v ?? ''));
const bad = (res, message, status = 400) => {
  res.status(status);
  throw new Error(message);
};
const refuse = (res, r) => bad(res, r.message, r.code ?? 409);

const marketingOnly = async (req, res) => {
  if (!(await canEnterCreative(req.user))) bad(res, 'Only Marketing can see the edit jobs.', 403);
};

/** The viewer: their team member (an editor's jobs are theirs), and whether they are the Marketing head. */
const whoIs = async (user) => {
  const own = await findOwnMember(user);
  return { memberId: own ? idOf(own._id) : null, userId: user?._id ? idOf(user._id) : null, head: isManagerOrAdmin(user) };
};

const loadEdit = async (req, res) => {
  if (!isId(req.params.editId)) bad(res, 'That edit was not found.', 404);
  const e = await WorkEdit.findById(req.params.editId).lean();
  if (!e) bad(res, 'That edit was not found.', 404);
  return e;
};

const loadFootage = async (req, res) => {
  if (!isId(req.params.id)) bad(res, 'That footage was not found.', 404);
  const rec = await WorkFootage.findById(req.params.id).lean();
  if (!rec) bad(res, 'That footage was not found.', 404);
  return rec;
};

const OUT_ORDER = new Map(W.WORK_OUTPUT_KEYS.map((k, i) => [k, i]));
const byOutput = (a, b) => Number(a.status === 'cancelled') - Number(b.status === 'cancelled') || (OUT_ORDER.get(a.output) ?? 9) - (OUT_ORDER.get(b.output) ?? 9) || a.n - b.n;

/** The day's team (artists, no drivers) as the booking has it now, with whether their raw files are in. */
const teamOfDay = (booking, day, rec) => {
  const team = dayTeamOf(booking ?? {}, day).filter((m) => isId(m.id));
  const withRaw = new Set(W.rawArtistIds(team, rec));
  return team.map((m) => ({ id: m.id, name: m.name ?? '', role: m.role ?? '', hasRaw: withRaw.has(m.id) }));
};

/** One work day: its footage, the day's team (whom to tick), the jobs. */
const dayView = async (rec, who) => {
  const booking = await Booking.findById(rec.bookingId).select(PORTFOLIO_BOOKING_FIELDS).lean();
  const jobs = (await WorkEdit.find({ footageId: rec._id }).lean()).sort(byOutput);
  const team = teamOfDay(booking, rec.day, rec);
  const today = todayIst();
  return {
    footage: {
      id: idOf(rec),
      bookingId: idOf(rec.bookingId),
      bookingNumber: booking?.bookingNumber ?? '',
      client: booking?.customerName ?? '',
      service: booking?.service ?? '',
      day: rec.day,
      folderName: rec.folderName ?? '',
      state: footageState(rec),
      fileCount: (rec.files ?? []).length,
      size: sizeLabel(rec.totalBytes),
      artists: [...new Set([...(rec.files ?? []).map((f) => f.artist), ...(rec.links ?? []).filter((l) => l.source !== 'dropbox').map((l) => l.addedByName)].filter(Boolean))],
    },
    team,
    defaultCredits: W.defaultCreditIds(team, rec),
    jobs: jobs.map((j) => S.editView(j, { today, me: who.memberId })),
    summary: W.jobsSummary(jobs, today),
    isHead: who.head,
    me: who.memberId,
  };
};

// @route GET /api/work-footage/edits/setup — what a job can make, the send-back reasons, the team (editors first), who I am
export const getEditSetup = asyncHandler(async (req, res) => {
  await marketingOnly(req, res);
  const [team, who] = await Promise.all([teamWithRoles(), whoIs(req.user)]);
  res.json({
    outputs: W.WORK_OUTPUT_KEYS.map((k) => ({ key: k, label: W.WORK_OUTPUTS[k].one, media: W.WORK_OUTPUTS[k].media })),
    reasons: W.EDIT_REASONS,
    maxPerRow: W.MAX_PER_ROW,
    editors: team
      .map((m) => ({ id: m.id, name: m.name, role: m.roleName, editor: isEditorRole(m.roleName) }))
      .sort((a, b) => Number(b.editor) - Number(a.editor) || a.name.localeCompare(b.name)),
    me: who.memberId,
    isHead: who.head,
    today: todayIst(),
  });
});

// @route GET /api/work-footage/edits?editor=me|all|none|<memberId>&state=open|in_review|approved|all&page= — every work's jobs
/** One job (a notice or a task opens it): anyone in Marketing, as in the list. */
export const getEdit = asyncHandler(async (req, res) => {
  await marketingOnly(req, res);
  const who = await whoIs(req.user);
  const e = await loadEdit(req, res);
  const [work] = await Booking.find({ _id: e.bookingId }).select('customerName bookingNumber service').lean();
  res.json({ edit: S.editView(e, { today: todayIst(), me: who.memberId, work: work ? { client: work.customerName ?? '', bookingNumber: work.bookingNumber ?? '', service: work.service ?? '' } : {} }), isHead: who.head });
});

export const listEdits = asyncHandler(async (req, res) => {
  await marketingOnly(req, res);
  const who = await whoIs(req.user);
  const q = { status: { $ne: 'cancelled' } };
  const editor = String(req.query.editor ?? 'all');
  if (editor === 'me') q.editorMemberId = who.memberId ? new mongoose.Types.ObjectId(who.memberId) : new mongoose.Types.ObjectId();
  else if (isId(editor)) q.editorMemberId = new mongoose.Types.ObjectId(editor);
  const state = String(req.query.state ?? 'open');
  if (state === 'open') q.status = { $in: W.OPEN_STATUSES };
  else if (['in_review', 'approved', 'to_edit', 'editing', 'changes'].includes(state)) q.status = state;
  else if (state !== 'all') bad(res, 'Choose open, in review, approved or all.');
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = 50;
  // due soonest first (a late one is due before today, so it comes first), no due day last; then the newest work day
  const rows = await WorkEdit.aggregate([
    { $match: q },
    { $addFields: { dueKey: { $cond: [{ $eq: ['$dueDate', ''] }, '9999-12-31', '$dueDate'] } } },
    { $sort: { dueKey: 1, day: -1, _id: 1 } },
    { $skip: (page - 1) * limit },
    { $limit: limit + 1 },
  ]);
  const more = rows.length > limit;
  const list = rows.slice(0, limit);
  const today = todayIst();
  const bookings = await Booking.find({ _id: { $in: [...new Set(list.map((r) => idOf(r.bookingId)))] } }).select('customerName bookingNumber service').lean();
  const names = new Map(bookings.map((b) => [idOf(b), { client: b.customerName ?? '', bookingNumber: b.bookingNumber ?? '', service: b.service ?? '' }]));
  const items = list.map((e) => S.editView(e, { today, me: who.memberId, work: names.get(idOf(e.bookingId)) ?? {} }));
  const mine = who.memberId ? await WorkEdit.countDocuments({ editorMemberId: new mongoose.Types.ObjectId(who.memberId), status: { $in: W.OPEN_STATUSES } }) : 0;
  const waiting = await WorkEdit.countDocuments({ status: 'in_review' });
  res.json({ items, page, more, counts: { mine, inReview: waiting }, isHead: who.head, me: who.memberId });
});

// @route GET /api/work-footage/:id/edits — one work day: its footage, its team, its jobs
export const getDayEdits = asyncHandler(async (req, res) => {
  await marketingOnly(req, res);
  const rec = await loadFootage(req, res);
  res.json(await dayView(rec, await whoIs(req.user)));
});

// @route POST /api/work-footage/:id/edits { rows: [{ output, count, editorMemberId, dueDate, note }], credits: [employeeId], toPortfolio }
// — the Marketing head splits the day among the editors
export const splitDay = asyncHandler(async (req, res) => {
  await marketingOnly(req, res);
  const who = await whoIs(req.user);
  if (!who.head) bad(res, 'Only the Marketing Admin or Manager splits the work among the editors.', 403);
  const rec = await WorkFootage.findById(isId(req.params.id) ? req.params.id : null);
  if (!rec) bad(res, 'That footage was not found.', 404);
  if (footageState(rec) === 'waiting') bad(res, 'No raw files are in yet — split it once the artists have uploaded.', 409);
  const [members, existing, booking] = await Promise.all([
    teamWithRoles(),
    WorkEdit.find({ footageId: rec._id }).select('output n status').lean(),
    Booking.findById(rec.bookingId).select(PORTFOLIO_BOOKING_FIELDS).lean(),
  ]);
  if (!booking) bad(res, 'That work was not found.', 404);
  const plan = W.planJobs(req.body?.rows, existing, { members, today: todayIst() });
  if (!plan.ok) bad(res, plan.message);
  const toPortfolio = req.body?.toPortfolio !== false;
  const team = teamOfDay(booking, rec.day, rec);
  const ids = W.cleanCreditIds(req.body?.credits ?? W.defaultCreditIds(team, rec), team.map((m) => m.id), { toPortfolio });
  if (!ids.ok) bad(res, ids.message);
  const credits = ids.value.map((id) => ({ id, name: team.find((m) => m.id === id)?.name ?? '' }));
  const r = await S.makeJobs({ rec, plan: plan.value, credits, toPortfolio, actor: req.user });
  if (!r.ok) refuse(res, r);
  res.status(201).json(await dayView((await WorkFootage.findById(rec._id).lean()) ?? rec, who));
});

// @route PUT /api/work-footage/edits/:editId { editorMemberId?, dueDate?, note?, credits?, toPortfolio? } — the head changes a job
export const updateEdit = asyncHandler(async (req, res) => {
  await marketingOnly(req, res);
  const who = await whoIs(req.user);
  if (!who.head) bad(res, 'Only the Marketing Admin or Manager changes an edit job.', 403);
  const e = await loadEdit(req, res);
  if (!W.OPEN_STATUSES.includes(e.status)) bad(res, e.status === 'approved' ? 'It is approved — reopen it to change it.' : 'This edit was cancelled.', 409);
  const b = req.body ?? {};
  const set = {};
  if (b.editorMemberId !== undefined) {
    const m = (await teamWithRoles()).find((x) => x.id === idOf(b.editorMemberId));
    if (!m) bad(res, 'That editor is not on the team.', 404);
    set.editorMemberId = new mongoose.Types.ObjectId(m.id);
    set.editorName = m.name ?? '';
  }
  if (b.dueDate !== undefined) {
    const d = String(b.dueDate ?? '').trim();
    if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) bad(res, 'Pick the due day from the calendar.');
    if (d && d !== e.dueDate && d < todayIst()) bad(res, 'The due day has passed — pick today or a later day.');
    set.dueDate = d;
  }
  if (b.note !== undefined) {
    const n = String(b.note ?? '').trim();
    if (n.length > W.MAX_NOTE) bad(res, `Keep the note under ${W.MAX_NOTE} characters.`);
    set.note = n;
  }
  const toPortfolio = b.toPortfolio !== undefined ? b.toPortfolio !== false : e.toPortfolio !== false;
  if (b.toPortfolio !== undefined) set.toPortfolio = toPortfolio;
  if (b.credits !== undefined || b.toPortfolio !== undefined) {
    const [booking, rec] = await Promise.all([Booking.findById(e.bookingId).select(PORTFOLIO_BOOKING_FIELDS).lean(), WorkFootage.findById(e.footageId).lean()]);
    const team = teamOfDay(booking, e.day, rec);
    const raw = b.credits !== undefined ? b.credits : (e.credits ?? []).map((c) => idOf(c.employeeId));
    const ids = W.cleanCreditIds(raw, team.map((m) => m.id), { toPortfolio });
    if (!ids.ok) bad(res, ids.message);
    set.credits = ids.value.map((id) => ({ employeeId: new mongoose.Types.ObjectId(id), name: team.find((m) => m.id === id)?.name ?? '' }));
  }
  if (!Object.keys(set).length) bad(res, 'Nothing to change.');
  const r = await S.changeJob(e, set, req.user);
  if (!r.ok) refuse(res, r);
  res.json(S.editView(r.edit, { me: who.memberId }));
});

// @route POST /api/work-footage/edits/:editId/start — its editor starts it
export const startEdit = asyncHandler(async (req, res) => {
  await marketingOnly(req, res);
  const e = await loadEdit(req, res);
  const who = await whoIs(req.user);
  const step = W.editStep(e, 'start', who);
  if (!step.ok) refuse(res, step);
  const r = await S.moveJob(e, { action: 'start', to: step.status }, req.user);
  if (!r.ok) refuse(res, r);
  await S.afterMove(r.edit, 'start', {}, req.user);
  res.json(S.editView(r.edit, { me: who.memberId }));
});

// @route GET /api/work-footage/edits/:editId/raw — the raw files to download (each a 4-hour link), for its editor and the head
export const getEditRaw = asyncHandler(async (req, res) => {
  await marketingOnly(req, res);
  const e = await loadEdit(req, res);
  const who = await whoIs(req.user);
  if (!who.head && idOf(e.editorMemberId) !== idOf(who.memberId)) bad(res, 'Only its editor and the Marketing head download the raw files of this edit.', 403);
  const booking = await Booking.findById(e.bookingId).select(PORTFOLIO_BOOKING_FIELDS).lean();
  if (!booking) bad(res, 'That work was not found.', 404);
  try {
    const raw = await rawFilesOf(booking, e.day);
    res.json({ day: raw.day, folderName: raw.folderName, dropbox: raw.dropbox, files: raw.files, more: raw.more, links: raw.links });
  } catch (err) {
    if (err instanceof DropboxProblem) bad(res, err.message, err.status === 429 ? 429 : 502);
    throw err;
  }
});

/** The newest version must be a file the job makes: a Dropbox file link → its media (or a refusal in words). */
const versionMedia = (res, e, url) => {
  const media = parseDropboxMedia(String(url ?? '').trim());
  if (media.error) bad(res, media.error);
  if (!W.mediaFits(e.output, media.mediaType)) bad(res, W.WORK_OUTPUTS[e.output]?.media === 'image' ? 'A photo goes here, not a video.' : 'A video goes here, not a photo.');
  return media;
};

// @route POST /api/work-footage/edits/:editId/version { url, note } — the edited file as a Dropbox link (uploading is
// POST …/edits/:editId/upload, controllers/portfolioUploadController.js)
export const addEditVersion = asyncHandler(async (req, res) => {
  await marketingOnly(req, res);
  const e = await loadEdit(req, res);
  const who = await whoIs(req.user);
  const step = W.editStep(e, 'version', who);
  if (!step.ok) refuse(res, step);
  const media = versionMedia(res, e, req.body?.url);
  const note = String(req.body?.note ?? '').trim();
  if (note.length > W.MAX_NOTE) bad(res, `Keep the note under ${W.MAX_NOTE} characters.`);
  const version = { url: media.link, fileName: media.fileName, mediaType: media.mediaType, note, at: new Date(), by: req.user?._id ?? null, byName: req.user?.name ?? '' };
  const r = await S.moveJob(e, { action: 'version', to: step.status, version }, req.user);
  if (!r.ok) refuse(res, r);
  await S.afterMove(r.edit, 'version', {}, req.user);
  res.status(201).json(S.editView(r.edit, { me: who.memberId }));
});

/** For the upload start (controllers/portfolioUploadController.js): the job, if this person may send its file now. */
export const editForUpload = async (req, res) => {
  await marketingOnly(req, res);
  const e = await loadEdit(req, res);
  const step = W.editStep(e, 'version', await whoIs(req.user));
  if (!step.ok) refuse(res, step);
  return e;
};

/** An uploaded edited file, saved in Dropbox ([saved]): shared, then the job's new version → waiting for the head. */
export const finishWorkEditUpload = async (req, res, up, saved) => {
  const failed = () => PortfolioUpload.updateOne({ _id: up._id }, { $set: { state: 'failed', savedPath: saved.path } });
  let media;
  try {
    media = parseDropboxMedia(await sharedLinkFor(saved.path));
  } catch (err) {
    await failed();
    if (err instanceof DropboxProblem) bad(res, err.message, err.status === 429 ? 429 : 502);
    throw err;
  }
  if (media.error) {
    await failed();
    bad(res, `The file "${String(saved.path).split('/').pop()}" is in Dropbox but could not be shared: ${media.error}`, 502);
  }
  const e = await WorkEdit.findById(up.workEditId).lean();
  if (!e) {
    await failed();
    bad(res, 'That edit is gone (cancelled?). The file stays in Dropbox.', 404);
  }
  const who = await whoIs(req.user);
  const step = W.editStep(e, 'version', who);
  if (!step.ok) {
    await failed();
    refuse(res, step);
  }
  const version = { url: media.link, fileName: media.fileName, mediaType: media.mediaType, dropboxPath: saved.path, note: up.note ?? '', at: new Date(), by: req.user?._id ?? null, byName: req.user?.name ?? '' };
  const r = await S.moveJob(e, { action: 'version', to: step.status, version }, req.user);
  if (!r.ok) {
    await failed();
    refuse(res, r);
  }
  await S.afterMove(r.edit, 'version', {}, req.user);
  await PortfolioUpload.updateOne({ _id: up._id }, { $set: { state: 'done', savedPath: saved.path } });
  return res.status(201).json({ kind: 'work_edit', edit: S.editView(r.edit, { me: who.memberId }) });
};

// @route PUT /api/work-footage/edits/:editId/review { action: approve|send_back|reopen|cancel, version, reasons?, note? } — the head
export const reviewEdit = asyncHandler(async (req, res) => {
  await marketingOnly(req, res);
  const e = await loadEdit(req, res);
  const who = await whoIs(req.user);
  const action = String(req.body?.action ?? '');
  if (!['approve', 'send_back', 'reopen', 'cancel'].includes(action)) bad(res, 'Choose approve, send back, reopen or cancel.');
  const step = W.editStep(e, action, who);
  if (!step.ok) refuse(res, step);
  const count = (e.versions ?? []).length;
  // the version the head watched must still be the newest (a new one may have come in meanwhile)
  if (['approve', 'send_back'].includes(action) && Number(req.body?.version) !== count) bad(res, 'A new version just came in — watch it first.', 409);
  let reasons = [];
  let note = String(req.body?.note ?? '').trim().slice(0, W.MAX_NOTE);
  if (action === 'send_back' || action === 'reopen') {
    const v = W.cleanSendBack(req.body);
    if (!v.ok) bad(res, v.message);
    ({ reasons, note } = v.value);
  }
  const review = { action, reasons, note, version: count, at: new Date(), by: req.user?._id ?? null, byName: req.user?.name ?? '' };

  // approving: what goes in is checked BEFORE the job moves — the file, the work's day, the artists still on it
  let into = null;
  if (action === 'approve') {
    const last = e.versions[count - 1];
    if (e.toPortfolio !== false) {
      const media = versionMedia(res, e, last.url);
      const work = await workFor(res, e.bookingId);
      const on = workDayFor(res, work, e.day);
      const ticked = new Set((e.credits ?? []).map((c) => idOf(c.employeeId)));
      const parts = (await creditsFor(res, on, null)).filter((c) => ticked.has(idOf(c.employeeId)));
      if (!parts.length) bad(res, 'The artists ticked are no longer on that day of the work — tick them again.', 409);
      into = { media, work, on, parts, last };
    } else into = { last };
  }

  const r = await S.moveJob(e, { action, to: step.status, review }, req.user);
  if (!r.ok) refuse(res, r);
  if (action === 'approve') {
    try {
      if (into.media) {
        // into the gallery: the bride's work, the artists ticked (their portfolios) — and from there to Ready to post
        const { work, on, parts, media, last } = into;
        const { added, skipped } = await addItemsToWork({
          work, on, entries: [{ item: media, title: W.galleryTitle(e, work.customerName) }], user: req.user, origin: last.dropboxPath ? 'upload' : 'link', dropboxPath: last.dropboxPath ?? '', credits: parts,
        });
        let itemId = added[0]?._id ?? null;
        // the same file already in the work's gallery (the Creative Director added it): linked, and never taken out by a reopen here
        if (!itemId) {
          const there = await PortfolioItem.findOne({ bookingId: work._id, fileUrl: media.fileUrl, status: 'published' }).select('_id').lean();
          if (!there) bad(res, skipped[0]?.reason ?? 'It could not go in the gallery.', 409);
          itemId = there._id;
        }
        await WorkEdit.updateOne({ _id: e._id }, { $set: { itemId, itemFromEdit: !!added[0] } });
      } else {
        // company-only: Marketing's library, final and approved — not the gallery (approved again after a reopen: the same asset)
        const w = await S.workNames(e.bookingId);
        const out = W.WORK_OUTPUTS[e.output] ?? W.WORK_OUTPUTS.reel;
        const fields = { title: W.galleryTitle(e, w.client), url: into.last.url, kind: out.assetKind, media: out.media, stage: 'approved', isFinal: true, approvedAt: new Date(), ownerName: e.editorName ?? '' };
        const kept = e.assetId ? await MarketingAsset.updateOne({ _id: e.assetId }, { $set: fields }) : null;
        if (!kept?.matchedCount) {
          const asset = await MarketingAsset.create({
            ...fields, brand: 'main', portfolio: portfolioOfBrand('main'), page: String(w.service ?? '').slice(0, 80), tags: ['work edit'],
            bookingId: e.bookingId, workDay: e.day, footageId: e.footageId, createdBy: req.user?._id ?? null,
          });
          await WorkEdit.updateOne({ _id: e._id }, { $set: { assetId: asset._id } });
        }
      }
    } catch (err) {
      await S.undoApprove(e);
      throw err;
    }
  }
  await S.afterMove(r.edit, action, { review, before: e }, req.user);
  res.json(S.editView((await WorkEdit.findById(e._id).lean()) ?? r.edit, { me: who.memberId }));
});
