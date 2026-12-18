// /api/reel-reviews — THE REEL REVIEW PANEL (utils/reelReviewRules.js, services/reelReview.js).
//   The reviewers (anyone the Creative Director allowed — every department):
//     GET  /mine?status=open|done        their reels, BLIND: the picture, the look, the month and the parts on it — never who did
//                                        them, the bride, the booking, the day, the place, the file's name or the reel's own id
//                                        (each is known by its task's id — 2026-12-17)
//     GET  /mine/count                   { open } — the sidebar's badge (the same reels as the list)
//     GET  /tasks/:id/media              the reel of one of their tasks, to play, BLIND: { mediaType, picture, stream, direct: null }
//     PUT  /tasks/:id { overall, parts: [{ part, stars }], comment }   their review (again: changed — until the task's due time, for
//                                        the reel's current round, while on the panel)
//   The Creative Director (and admin / management) — who reviews:
//     GET  /panel                        the settings, every department (staff / allowed), the reviewers with their counts
//     GET  /panel/people?q=&dept=        every active staff login, each marked allowed / left out / paused (the Artist Head too: to
//                                        hand-pick reviewers)
//     PUT  /panel/settings               { mode, departments, pickFrom, perReel, days, autoSend }
//     POST /panel/people { userIds }  · DELETE /panel/people/:userId
//     POST /panel/exclude { userId }  · DELETE /panel/exclude/:userId
//     POST /panel/pause { userId, until } · DELETE /panel/pause/:userId
//   The Creative Director, management and the Artist Head:
//     POST /send { itemIds | next, again, reviewers, departments }   send reels (old ones too) — to random or hand-picked reviewers
//     GET  /results?artist=&part=&from=&to=                          every review with the reviewer's name, by reel and by person
//                                                                    (leadership: read only)
import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import Employee from '../models/Employee.js';
import PortfolioItem from '../models/PortfolioItem.js';
import ReelReviewSettings from '../models/ReelReviewSettings.js';
import ReelReviewTask from '../models/ReelReviewTask.js';
import { canHeadReview, isGalleryViewer, mayManageGallery } from '../utils/portfolioAccess.js';
import {
  OWN_WORK_MESSAGE, avg, blindLookTags, cleanPanelReview, cleanSettings, editRefusal, linkParts, monthOf, onPanel, pausedNow, reelParts, reviewCredits,
  senderRefusal, SEND_MAX,
} from '../utils/reelReviewRules.js';
import { creditIds, effectiveCredits, PARTS } from '../utils/workParts.js';
import { istDayKey } from '../utils/istDate.js';
import {
  departmentList, forgetSettings, hiddenByRejection, isOnPanelNow, loadSettings, loadSettingsDoc, maybeTellArtists, myVisibleCount, onPanelLeft,
  panelPeopleStats, reviewerMediaOf, sendReelForReview, staffPool, taskPlayCheck, unsentReelIds, visibleItemIds,
} from '../services/reelReview.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const oid = (v) => new mongoose.Types.ObjectId(idOf(v));
const bad = (res, message, status = 400) => {
  res.status(status);
  throw new Error(message);
};
// a 24-hex id in a string — not mongoose.isValidObjectId, which says yes to a number (6), that then fails as an ObjectId with a 500
// (audit 2026-12-15)
const OBJECT_ID = /^[a-f\d]{24}$/i;
const isId = (v) => typeof v === 'string' && OBJECT_ID.test(v);
const validId = (res, v, what = 'That') => {
  if (!isId(v)) bad(res, `${what} was not found.`, 404);
  return String(v);
};
const dayOf = (d) => (d ? istDayKey(new Date(d)) : '');
const pictureOf = (it) => it?.portfolioThumbUrl || (it?.mediaType === 'image' ? it?.thumbUrl : '') || '';

const panelOnly = (req, res) => {
  if (!mayManageGallery(req.user)) bad(res, 'Who reviews the reels is the Creative Director\'s to choose.', 403);
};
const mayResults = (u) => mayManageGallery(u) || canHeadReview(u) || isGalleryViewer(u);
const maySend = (u) => mayManageGallery(u) || canHeadReview(u);

/** The parts credited on each item, their part set from the people's one skill where the credit does not say. */
const creditsWithSkills = async (items) => {
  const ids = [...new Set(items.flatMap((it) => creditIds(effectiveCredits(it))))];
  const emps = ids.length ? await Employee.find({ _id: { $in: ids.map(oid) } }).select('name skills').lean() : [];
  const skills = new Map(emps.map((e) => [idOf(e), e.skills ?? []]));
  const names = new Map(emps.map((e) => [idOf(e), e.name ?? '']));
  return { creditsOf: (it) => effectiveCredits(it, skills), names };
};

// ── the reviewer ────────────────────────────────────────────────────────────

const ratedParts = (review) => (review?.parts ?? []).reduce((out, p) => (out.some((x) => x.part === p.part) ? out : [...out, { part: p.part, stars: p.stars }]), []);

/** One task as its reviewer sees it — [credits]: the ones it is rated against (a done review: its own, kept with it). */
const taskView = (t, item, credits, { editable = false } = {}) => ({
  id: idOf(t),
  status: t.status,
  round: t.round,
  assignedAt: t.assignedAt,
  dueAt: t.dueAt,
  dueDay: dayOf(t.dueAt),
  // open: hers to give; done: hers to change until the due time, for the reel's current round, while on the panel (2026-12-17)
  editable: t.status === 'open' || (t.status === 'done' && editable),
  // BLIND: what is on the reel, never who — and nothing that finds the booking: no day (the month at most), no place, the looks only.
  // reel.id is the TASK's id, never the reel's (Reels shows that one, with the names) — 2026-12-17
  reel: item
    ? { id: idOf(t), mediaType: item.mediaType, picture: pictureOf(item), month: monthOf(item.workDay || dayOf(item.publishedDate)), tags: blindLookTags(item.workTags), parts: reelParts(credits) }
    : null,
  review: t.review ? { overall: t.review.overall, parts: ratedParts(t.review), comment: t.review.comment ?? '', at: t.review.at, editedAt: t.review.editedAt ?? null } : null,
});

// @route GET /api/reel-reviews/mine?status=open|done
export const getMine = asyncHandler(async (req, res) => {
  const status = String(req.query.status ?? 'open');
  if (!['open', 'done'].includes(status)) bad(res, 'Open or done.');
  const all = await ReelReviewTask.find({ reviewer: req.user._id, status }).sort(status === 'open' ? { dueAt: 1 } : { 'review.at': -1 }).lean();
  // a reel taken out, sent back or whose work was rejected meanwhile is not shown — nor counted (the badge counts what is listed)
  const shownIds = await visibleItemIds(all.map((t) => t.itemId));
  const shown = all.filter((t) => shownIds.has(idOf(t.itemId))).slice(0, 200);
  const items = shown.length ? await PortfolioItem.find({ _id: { $in: shown.map((t) => t.itemId) } }).lean() : [];
  const itemBy = new Map(items.map((it) => [idOf(it), it]));
  const { creditsOf } = await creditsWithSkills(items);
  const now = new Date();
  const onPanelNow = status === 'done' && shown.length ? await isOnPanelNow(req.user._id) : true;
  const view = (t) => {
    const it = itemBy.get(idOf(t.itemId));
    if (t.status === 'done') return taskView(t, it, reviewCredits(t.review), { editable: !editRefusal({ task: t, item: it, onPanelNow, now }) });
    return taskView(t, it, creditsOf(it));
  };
  const [open, done] = await Promise.all([
    status === 'open' ? shownIds.size : myVisibleCount(req.user._id, 'open'),
    status === 'done' ? shownIds.size : myVisibleCount(req.user._id, 'done'),
  ]);
  res.json({ tasks: shown.map(view), counts: { open, done } });
});

// @route GET /api/reel-reviews/mine/count
export const getMineCount = asyncHandler(async (req, res) => {
  res.json({ open: await myVisibleCount(req.user._id, 'open') });
});

// @route GET /api/reel-reviews/tasks/:id/media — the reel of one of HER tasks, to play: open, or done and still hers to change; in the
// gallery and not hidden by a work rejection (2026-12-17). BLIND: { mediaType, picture, stream, direct: null } — never the Dropbox link,
// the file's name, the title, the booking or the credits.
export const getTaskMedia = asyncHandler(async (req, res) => {
  validId(res, req.params.id, 'That review');
  const task = await ReelReviewTask.findOne({ _id: req.params.id, reviewer: req.user._id }).lean();
  if (!task) bad(res, 'That review was not found.', 404);
  const { item, refusal } = await taskPlayCheck(task);
  if (refusal) bad(res, refusal.message, refusal.status);
  res.json(reviewerMediaOf(item, req.user));
});

// @route PUT /api/reel-reviews/tasks/:id
export const putReview = asyncHandler(async (req, res) => {
  validId(res, req.params.id, 'That review');
  const task = await ReelReviewTask.findOne({ _id: req.params.id, reviewer: req.user._id }).lean();
  if (!task) bad(res, 'That review was not found.', 404);
  if (task.status === 'expired') bad(res, 'The time to review this reel has passed.', 409);
  if (task.status === 'cancelled') bad(res, 'This reel no longer needs your review.', 409);
  const item = await PortfolioItem.findOne({ _id: task.itemId, status: 'published' }).lean();
  if (!item || (await hiddenByRejection(item))) bad(res, 'This video is no longer in the gallery.', 409);
  const now = new Date();
  const onPanelNow = await isOnPanelNow(req.user._id);
  if (task.status === 'open' && !onPanelNow) bad(res, 'You are no longer on the review panel — this reel goes to someone else.', 403);
  // a done review: changed only until its due time, for the reel's current round, while she is on the panel (2026-12-17)
  const refusal = task.status === 'done' ? editRefusal({ task, item, onPanelNow, now }) : null;
  if (refusal) bad(res, refusal.message, refusal.status);
  const { creditsOf } = await creditsWithSkills([item]);
  const current = creditsOf(item);
  // credited on it since it was given to her: never reviews (or edits a review of) her own work — an open one moves to someone else
  // when the credits change (services/reelReview.js onReelCreditsChanged); a done one stays as it was given (audit 2026-12-15)
  if (task.reviewerEmployeeId && creditIds(current).includes(String(task.reviewerEmployeeId))) {
    bad(res, 'You are now credited on this reel, so you cannot review it.', 409);
  }
  // the credits it is rated against: the reel's now for a first review; a change keeps the ones it was given against — the CD
  // re-crediting hair never moves a review's hair stars to the new person (2026-12-17)
  const credits = task.status === 'done' ? reviewCredits(task.review) : current;
  const v = cleanPanelReview(req.body, reelParts(credits));
  if (!v.ok) bad(res, v.message);
  const review = {
    overall: v.value.overall,
    parts: linkParts(v.value.parts, credits).map((p) => ({ ...p, employeeId: oid(p.employeeId) })),
    artistIds: task.status === 'done' && task.review?.artistIds ? task.review.artistIds : creditIds(credits).map(oid),
    credits: credits.filter((c) => isId(idOf(c.employeeId))).map((c) => ({ employeeId: oid(c.employeeId), part: c.part ?? '' })),
    comment: v.value.comment,
    at: task.review?.at ?? now,
    editedAt: task.status === 'done' ? now : null,
  };
  // only from the state it was read in: a review stopped meanwhile is not brought back
  const saved = await ReelReviewTask.findOneAndUpdate(
    { _id: task._id, reviewer: req.user._id, status: task.status },
    { $set: { status: 'done', review } },
    { new: true },
  ).lean();
  if (!saved) bad(res, 'This reel no longer needs your review.', 409);
  if (task.status === 'open') {
    try {
      await maybeTellArtists(item._id);
    } catch (e) {
      console.error('[reel reviews] could not tell the artists:', e?.message ?? e);
    }
  }
  res.json(taskView(saved, item, credits, { editable: !editRefusal({ task: saved, item, onPanelNow, now }) }));
});

// ── who reviews: the Creative Director ──────────────────────────────────────

const settingsView = (doc) => ({
  mode: doc.mode ?? 'chosen',
  departments: doc.departments ?? [],
  pickFrom: doc.pickFrom ?? [],
  perReel: doc.perReel ?? 3,
  days: doc.days ?? 3,
  autoSend: doc.autoSend !== false,
  updatedByName: doc.updatedByName ?? '',
  updatedAt: doc.updatedAt ?? null,
});

const personRow = (p, s, counts, now) => {
  const c = counts.get(p.id) ?? {};
  const until = s.paused.get(p.id);
  return {
    id: p.id,
    name: p.name,
    role: p.role,
    dept: p.dept,
    deptName: p.deptName,
    allowed: onPanel(p, s),
    // why never, whatever is chosen: the Creative Director, admin and management see who did each reel (2026-12-17)
    never: p.managesGallery ? 'Sees who did each reel' : '',
    added: s.people.has(p.id),
    excluded: s.excluded.has(p.id),
    pausedUntil: until && pausedNow(p, s, now) ? dayOf(until) : '',
    open: c.open ?? 0,
    done: c.done ?? 0,
    expired: c.expired ?? 0,
  };
};

const countsByReviewer = async () => {
  const rows = await ReelReviewTask.aggregate([{ $group: { _id: { r: '$reviewer', s: '$status' }, n: { $sum: 1 } } }]);
  const out = new Map();
  for (const r of rows) {
    const id = idOf(r._id.r);
    out.set(id, { ...(out.get(id) ?? {}), [r._id.s]: r.n });
  }
  return out;
};

// @route GET /api/reel-reviews/panel
export const getPanel = asyncHandler(async (req, res) => {
  panelOnly(req, res);
  const now = new Date();
  const [doc, pool, departments, counts] = [await loadSettingsDoc({ fresh: true }), await staffPool({ now }), await departmentList(), await countsByReviewer()];
  const s = await loadSettings();
  const rows = pool.map((p) => personRow(p, s, counts, now));
  const allowed = rows.filter((r) => r.allowed);
  const deptKeys = [...new Set([...departments.map((d) => d.key), ...pool.map((p) => p.dept)])];
  const deptName = (k) => departments.find((d) => d.key === k)?.name ?? pool.find((p) => p.dept === k)?.deptName ?? k;
  res.json({
    settings: settingsView(doc),
    departments: deptKeys
      .map((k) => ({ key: k, name: deptName(k), staff: rows.filter((r) => r.dept === k).length, allowed: allowed.filter((r) => r.dept === k).length, added: s.departments.has(k) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    reviewers: allowed.sort((a, b) => a.name.localeCompare(b.name)),
    excluded: rows.filter((r) => r.excluded),
    pickable: allowed.filter((r) => !r.pausedUntil).length,
    staff: rows.length,
  });
});

// @route GET /api/reel-reviews/panel/people?q=&dept= — also for those who send (to hand-pick reviewers); changing it is the CD's
export const getPanelPeople = asyncHandler(async (req, res) => {
  if (!maySend(req.user)) bad(res, 'Who reviews the reels is the Creative Director\'s to choose.', 403);
  const now = new Date();
  const q = String(req.query.q ?? '').trim().toLowerCase();
  const dept = String(req.query.dept ?? '').trim().toLowerCase();
  const [pool, counts] = [await staffPool({ now }), await countsByReviewer()];
  const s = await loadSettings({ fresh: true });
  const rows = pool
    .filter((p) => (!dept || p.dept === dept) && (!q || p.name.toLowerCase().includes(q) || p.deptName.toLowerCase().includes(q) || p.role.toLowerCase().includes(q)))
    .map((p) => personRow(p, s, counts, now))
    .sort((a, b) => a.name.localeCompare(b.name));
  res.json({ people: rows.slice(0, 300), total: rows.length });
});

const saveSettings = async (req, update) => {
  await ReelReviewSettings.updateOne({ key: 'main' }, { ...update, $set: { ...(update.$set ?? {}), updatedBy: req.user._id, updatedByName: req.user.name ?? '' } }, { upsert: true });
  forgetSettings();
};

/** After a change of who is on the panel: whoever is no longer on it stops — their open reviews go to others now. */
const moveOffPanel = async (reason) => {
  const s = await loadSettings({ fresh: true });
  const open = await ReelReviewTask.distinct('reviewer', { status: 'open' });
  if (!open.length) return 0;
  const pool = await staffPool({ userIds: open.map(idOf) });
  const byId = new Map(pool.map((p) => [p.id, p]));
  const off = open.map(idOf).filter((id) => {
    const p = byId.get(id);
    return !p || !onPanel(p, s) || pausedNow(p, s);
  });
  return off.length ? onPanelLeft(off, reason) : 0;
};

// @route PUT /api/reel-reviews/panel/settings
export const putPanelSettings = asyncHandler(async (req, res) => {
  panelOnly(req, res);
  const keys = [...new Set([...(await departmentList()).map((d) => d.key), ...(await staffPool()).map((p) => p.dept)])];
  const v = cleanSettings(req.body, keys);
  if (!v.ok) bad(res, v.message);
  await saveSettings(req, { $set: v.value });
  await moveOffPanel('off the panel');
  res.json({ settings: settingsView(await loadSettingsDoc({ fresh: true })) });
});

const staffIds = async (res, ids) => {
  const list = [...new Set((Array.isArray(ids) ? ids : [ids]).map(idOf))];
  if (!list.length || list.some((id) => !isId(id))) bad(res, 'Choose the people.');
  const pool = await staffPool({ userIds: list });
  if (pool.length !== list.length) bad(res, 'Only active staff can review.');
  if (pool.some((p) => p.managesGallery)) bad(res, 'The Creative Director, admin and management see who did each reel, so they never review.');
  return list;
};

// @route POST /api/reel-reviews/panel/people { userIds }
export const addPanelPeople = asyncHandler(async (req, res) => {
  panelOnly(req, res);
  const ids = await staffIds(res, req.body?.userIds);
  await saveSettings(req, { $addToSet: { people: { $each: ids.map(oid) } }, $pull: { excluded: { $in: ids.map(oid) } } });
  res.json({ ok: true, added: ids.length });
});

// @route DELETE /api/reel-reviews/panel/people/:userId
export const removePanelPerson = asyncHandler(async (req, res) => {
  panelOnly(req, res);
  validId(res, req.params.userId, 'That person');
  await saveSettings(req, { $pull: { people: oid(req.params.userId) } });
  res.json({ ok: true, moved: await moveOffPanel('removed from the panel') });
});

// @route POST /api/reel-reviews/panel/exclude { userId }
export const excludePerson = asyncHandler(async (req, res) => {
  panelOnly(req, res);
  validId(res, req.body?.userId, 'That person');
  const id = oid(req.body.userId);
  await saveSettings(req, { $addToSet: { excluded: id }, $pull: { people: id } });
  res.json({ ok: true, moved: await moveOffPanel('left out') });
});

// @route DELETE /api/reel-reviews/panel/exclude/:userId
export const includePerson = asyncHandler(async (req, res) => {
  panelOnly(req, res);
  validId(res, req.params.userId, 'That person');
  await saveSettings(req, { $pull: { excluded: oid(req.params.userId) } });
  res.json({ ok: true });
});

// @route POST /api/reel-reviews/panel/pause { userId, until: 'YYYY-MM-DD' }
export const pausePerson = asyncHandler(async (req, res) => {
  panelOnly(req, res);
  validId(res, req.body?.userId, 'That person');
  const until = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body?.until ?? '')) ? new Date(`${req.body.until}T23:59:59.999+05:30`) : null;
  if (!until || Number.isNaN(until.getTime()) || until.getTime() <= Date.now()) bad(res, 'Pause until a day still to come.');
  if (until.getTime() > Date.now() + 366 * 24 * 3600 * 1000) bad(res, 'Pause for at most a year.');
  const id = oid(req.body.userId);
  await ReelReviewSettings.updateOne({ key: 'main' }, { $pull: { paused: { user: id } } }, { upsert: true });
  await saveSettings(req, { $push: { paused: { user: id, until } } });
  res.json({ ok: true, until: dayOf(until), moved: await moveOffPanel('paused') });
});

// @route DELETE /api/reel-reviews/panel/pause/:userId
export const unpausePerson = asyncHandler(async (req, res) => {
  panelOnly(req, res);
  validId(res, req.params.userId, 'That person');
  await saveSettings(req, { $pull: { paused: { user: oid(req.params.userId) } } });
  res.json({ ok: true });
});

// ── sending and the results ─────────────────────────────────────────────────

// @route POST /api/reel-reviews/send { itemIds: [] | next: N, again, reviewers: [userId], departments: [key] }
export const sendReels = asyncHandler(async (req, res) => {
  if (!maySend(req.user)) bad(res, 'Only the Creative Director and the heads send reels for review.', 403);
  const b = req.body ?? {};
  const reviewers = Array.isArray(b.reviewers) ? b.reviewers.map(idOf).filter(isId) : [];
  const departments = Array.isArray(b.departments) ? b.departments.map((d) => String(d).toLowerCase()) : [];
  // never one's own reel: she would choose who rates it (2026-12-17)
  const sender = { id: idOf(req.user), employeeId: idOf(req.user.employeeId), managesGallery: mayManageGallery(req.user) };
  let ids;
  if (Array.isArray(b.itemIds) && b.itemIds.length) {
    if (b.itemIds.length > SEND_MAX) bad(res, `At most ${SEND_MAX} at a time.`);
    if (b.itemIds.some((id) => !isId(id))) bad(res, 'That reel was not found.', 404);
    ids = [...new Set(b.itemIds.map(String))];
    const items = await PortfolioItem.find({ _id: { $in: ids.map(oid) } }).select('artistIds credits addedBy submittedBy').lean();
    if (items.some((it) => senderRefusal(sender, it))) bad(res, OWN_WORK_MESSAGE, 403);
  } else {
    const n = Number(b.next);
    if (!Number.isInteger(n) || n < 1 || n > SEND_MAX) bad(res, `Send 1 to ${SEND_MAX} at a time.`);
    // the old videos never sent, newest first — not one whose work is rejected, nor her own
    ids = await unsentReelIds(n, sender);
  }
  const results = [];
  for (const id of ids) results.push({ itemId: id, ...(await sendReelForReview(id, { source: 'manual', by: req.user._id, reviewers, departments, again: b.again === true })) });
  const sent = results.filter((r) => r.ok);
  res.json({
    asked: ids.length,
    sent: sent.length,
    reviews: sent.reduce((t, r) => t + r.sent.length, 0),
    // reviewers asked for but not found (not enough free on the panel)
    short: results.reduce((t, r) => t + (r.short ?? 0), 0),
    results,
  });
});

export const RESULTS_PAGE_SIZE = 50;

// @route GET /api/reel-reviews/results?artist=&part=&from=&to=&page=
//   reels: a page of the reels reviewed (the newest review first), each with EVERY review (its round and version) and the average of
//   its latest round; people (page 1): each person's stars over the latest round of every reel — all of them, worked out in the
//   database (2026-12-17); total = every review that matches.
export const getResults = asyncHandler(async (req, res) => {
  if (!mayResults(req.user)) bad(res, 'The panel\'s results are for the Creative Director, the heads and management.', 403);
  const q = req.query;
  const base = { status: 'done' };
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? '')) ? String(v) : '');
  if (day(q.from) || day(q.to)) {
    base['review.at'] = { ...(day(q.from) ? { $gte: new Date(`${day(q.from)}T00:00:00+05:30`) } : {}), ...(day(q.to) ? { $lte: new Date(`${day(q.to)}T23:59:59.999+05:30`) } : {}) };
  }
  const rest = {};
  if (q.artist) rest['review.artistIds'] = oid(validId(res, q.artist, 'That artist'));
  const part = q.part ? String(q.part) : '';
  if (part) {
    if (!PARTS.includes(part)) bad(res, 'Makeup, hair or saree draping.');
    rest['review.parts.part'] = part;
  }
  const filter = { ...base, ...rest };
  const page = Math.max(1, Math.min(1000, Number.parseInt(q.page, 10) || 1));
  const [total, [reelPage]] = await Promise.all([
    ReelReviewTask.countDocuments(filter),
    ReelReviewTask.aggregate([
      { $match: filter },
      { $group: { _id: '$itemId', lastAt: { $max: '$review.at' } } },
      { $sort: { lastAt: -1, _id: -1 } },
      { $facet: { count: [{ $count: 'n' }], rows: [{ $skip: (page - 1) * RESULTS_PAGE_SIZE }, { $limit: RESULTS_PAGE_SIZE }] } },
    ]).allowDiskUse(true),
  ]);
  const pageIds = (reelPage?.rows ?? []).map((r) => r._id);
  const reelsTotal = reelPage?.count?.[0]?.n ?? 0;
  const [tasks, tops, items] = await Promise.all([
    pageIds.length ? ReelReviewTask.find({ ...filter, itemId: { $in: pageIds } }).sort({ 'review.at': -1 }).lean() : [],
    // each reel's latest round (decided on the reviews of the time asked — a part asked never brings an older round back)
    pageIds.length ? ReelReviewTask.aggregate([{ $match: { ...base, itemId: { $in: pageIds } } }, { $group: { _id: '$itemId', top: { $max: { $ifNull: ['$round', 1] } } } }]) : [],
    pageIds.length ? PortfolioItem.find({ _id: { $in: pageIds } }).lean() : [],
  ]);
  const topOf = new Map(tops.map((t) => [idOf(t._id), t.top]));
  const itemBy = new Map(items.map((it) => [idOf(it), it]));
  const { creditsOf, names } = await creditsWithSkills(items);
  const stats = page === 1 ? await panelPeopleStats({ base, rest: Object.keys(rest).length ? rest : null, part }) : new Map();
  const personIds = [...new Set([...tasks.flatMap((t) => [...(t.review.artistIds ?? []), ...(t.review.parts ?? []).map((p) => p.employeeId)].map(idOf)), ...stats.keys()])].filter(
    (id) => id && !names.has(id),
  );
  if (personIds.length) for (const e of await Employee.find({ _id: { $in: personIds.filter(isId).map(oid) } }).select('name').lean()) names.set(idOf(e), e.name ?? '');
  const reviewOut = (t) => ({
    id: idOf(t),
    round: t.round ?? 1,
    version: t.version ?? null,
    reviewerName: t.reviewerName,
    reviewerDept: t.reviewerDept,
    overall: t.review.overall,
    parts: (t.review.parts ?? []).map((p) => ({ part: p.part, employeeId: idOf(p.employeeId), name: names.get(idOf(p.employeeId)) ?? '', stars: p.stars })),
    comment: t.review.comment ?? '',
    at: t.review.at,
  });
  const reels = pageIds.map((rid) => {
    const itemId = idOf(rid);
    const it = itemBy.get(itemId);
    const list = tasks.filter((t) => idOf(t.itemId) === itemId);
    const top = topOf.get(itemId) ?? 1;
    return {
      itemId,
      picture: pictureOf(it),
      title: it?.title ?? '',
      day: it?.workDay || dayOf(it?.publishedDate),
      status: it?.status ?? 'removed',
      version: it?.version ?? 1,
      round: top,
      credits: it ? creditsOf(it).map((c) => ({ id: idOf(c.employeeId), name: names.get(idOf(c.employeeId)) ?? '', part: c.part })) : [],
      // its latest round only: an earlier version's stars are shown, never blended in
      average: avg(list.filter((t) => (t.round ?? 1) === top).map((t) => t.review.overall)),
      reviews: list.map(reviewOut),
    };
  });
  const people = [...stats.entries()]
    .map(([id, st]) => ({ id, name: names.get(id) ?? '', average: st.avg, reviews: st.count, byPart: Object.fromEntries(Object.entries(st.byPart).filter(([, v]) => v !== null)) }))
    .filter((p) => !q.artist || p.id === String(q.artist))
    .sort((a, b) => b.reviews - a.reviews || a.name.localeCompare(b.name));
  res.json({ reels, people, total, reelsTotal, page, pageSize: RESULTS_PAGE_SIZE, hasMore: page * RESULTS_PAGE_SIZE < reelsTotal });
});
