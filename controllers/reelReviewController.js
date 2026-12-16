// /api/reel-reviews — THE REEL REVIEW PANEL (utils/reelReviewRules.js, services/reelReview.js).
//   The reviewers (anyone the Creative Director allowed — every department):
//     GET  /mine?status=open|done        their reels, BLIND: the picture, the look, the day and the parts on it — never who did them,
//                                        the bride, the booking or the file's name
//     GET  /mine/count                   { open } — the sidebar's badge
//     PUT  /tasks/:id { overall, parts: [{ part, stars }], comment }   their review (again: changed)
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
import { avg, cleanPanelReview, cleanSettings, linkParts, onPanel, pausedNow, personStars, reelParts, SEND_MAX } from '../utils/reelReviewRules.js';
import { creditIds, effectiveCredits, PARTS } from '../utils/workParts.js';
import { istDayKey } from '../utils/istDate.js';
import { departmentList, forgetSettings, loadSettings, loadSettingsDoc, maybeTellArtists, onPanelLeft, sendReelForReview, staffPool } from '../services/reelReview.js';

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
const lookTags = (tags) => (tags ?? []).filter((t) => !/^\d{4}-\d{2}$/.test(t) && !['main', 'kerala'].includes(t));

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

const taskView = (t, item, credits) => ({
  id: idOf(t),
  status: t.status,
  round: t.round,
  assignedAt: t.assignedAt,
  dueAt: t.dueAt,
  dueDay: dayOf(t.dueAt),
  // BLIND: what is on the reel, never who
  reel: item
    ? { id: idOf(item), mediaType: item.mediaType, picture: pictureOf(item), day: item.workDay || dayOf(item.publishedDate), tags: lookTags(item.workTags), parts: reelParts(credits) }
    : null,
  review: t.review ? { overall: t.review.overall, parts: (t.review.parts ?? []).reduce((out, p) => (out.some((x) => x.part === p.part) ? out : [...out, { part: p.part, stars: p.stars }]), []), comment: t.review.comment ?? '', at: t.review.at, editedAt: t.review.editedAt ?? null } : null,
});

// @route GET /api/reel-reviews/mine?status=open|done
export const getMine = asyncHandler(async (req, res) => {
  const status = String(req.query.status ?? 'open');
  if (!['open', 'done'].includes(status)) bad(res, 'Open or done.');
  const tasks = await ReelReviewTask.find({ reviewer: req.user._id, status }).sort(status === 'open' ? { dueAt: 1 } : { 'review.at': -1 }).limit(200).lean();
  const items = tasks.length ? await PortfolioItem.find({ _id: { $in: tasks.map((t) => t.itemId) }, status: 'published' }).lean() : [];
  const itemBy = new Map(items.map((it) => [idOf(it), it]));
  const { creditsOf } = await creditsWithSkills(items);
  const shown = tasks.filter((t) => itemBy.has(idOf(t.itemId))); // a reel taken out meanwhile is not shown
  const [open, done] = await Promise.all([
    ReelReviewTask.countDocuments({ reviewer: req.user._id, status: 'open' }),
    ReelReviewTask.countDocuments({ reviewer: req.user._id, status: 'done' }),
  ]);
  res.json({ tasks: shown.map((t) => taskView(t, itemBy.get(idOf(t.itemId)), creditsOf(itemBy.get(idOf(t.itemId))))), counts: { open, done } });
});

// @route GET /api/reel-reviews/mine/count
export const getMineCount = asyncHandler(async (req, res) => {
  res.json({ open: await ReelReviewTask.countDocuments({ reviewer: req.user._id, status: 'open' }) });
});

// @route PUT /api/reel-reviews/tasks/:id
export const putReview = asyncHandler(async (req, res) => {
  validId(res, req.params.id, 'That review');
  const task = await ReelReviewTask.findOne({ _id: req.params.id, reviewer: req.user._id }).lean();
  if (!task) bad(res, 'That review was not found.', 404);
  if (task.status === 'expired') bad(res, 'The time to review this reel has passed.', 409);
  if (task.status === 'cancelled') bad(res, 'This reel no longer needs your review.', 409);
  const item = await PortfolioItem.findOne({ _id: task.itemId, status: 'published' }).lean();
  if (!item) bad(res, 'This video is no longer in the gallery.', 409);
  const { creditsOf } = await creditsWithSkills([item]);
  const credits = creditsOf(item);
  // credited on it since it was given to her: never reviews (or edits a review of) her own work — an open one moves to someone else
  // when the credits change (services/reelReview.js onReelCreditsChanged); a done one stays as it was given (audit 2026-12-15)
  if (task.reviewerEmployeeId && creditIds(credits).includes(String(task.reviewerEmployeeId))) {
    bad(res, 'You are now credited on this reel, so you cannot review it.', 409);
  }
  const v = cleanPanelReview(req.body, reelParts(credits));
  if (!v.ok) bad(res, v.message);
  const now = new Date();
  const review = {
    overall: v.value.overall,
    parts: linkParts(v.value.parts, credits).map((p) => ({ ...p, employeeId: oid(p.employeeId) })),
    artistIds: creditIds(credits).map(oid),
    comment: v.value.comment,
    at: task.review?.at ?? now,
    editedAt: task.status === 'done' ? now : null,
  };
  const saved = await ReelReviewTask.findOneAndUpdate(
    { _id: task._id, reviewer: req.user._id, status: { $in: ['open', 'done'] } },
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
  res.json(taskView(saved, item, credits));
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
  if (!list.length || list.some((id) => !mongoose.isValidObjectId(id))) bad(res, 'Choose the people.');
  const pool = await staffPool({ userIds: list });
  if (pool.length !== list.length) bad(res, 'Only active staff can review.');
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
  const reviewers = Array.isArray(b.reviewers) ? b.reviewers.map(idOf).filter((id) => mongoose.isValidObjectId(id)) : [];
  const departments = Array.isArray(b.departments) ? b.departments.map((d) => String(d).toLowerCase()) : [];
  let ids;
  if (Array.isArray(b.itemIds) && b.itemIds.length) {
    if (b.itemIds.length > SEND_MAX) bad(res, `At most ${SEND_MAX} at a time.`);
    if (b.itemIds.some((id) => !isId(id))) bad(res, 'That reel was not found.', 404);
    ids = b.itemIds.map(String);
  } else {
    const n = Number(b.next);
    if (!Number.isInteger(n) || n < 1 || n > SEND_MAX) bad(res, `Send 1 to ${SEND_MAX} at a time.`);
    // the old videos never sent, newest first
    const rows = await PortfolioItem.find({ status: 'published', mediaType: 'video', reviewRound: { $in: [0, null] } }).sort({ publishedDate: -1 }).limit(n).select('_id').lean();
    ids = rows.map(idOf);
  }
  const results = [];
  for (const id of ids) results.push({ itemId: id, ...(await sendReelForReview(id, { source: 'manual', by: req.user._id, reviewers, departments, again: b.again === true })) });
  const sent = results.filter((r) => r.ok);
  res.json({ asked: ids.length, sent: sent.length, reviews: sent.reduce((t, r) => t + r.sent.length, 0), results });
});

// @route GET /api/reel-reviews/results?artist=&part=&from=&to=
export const getResults = asyncHandler(async (req, res) => {
  if (!mayResults(req.user)) bad(res, 'The panel\'s results are for the Creative Director, the heads and management.', 403);
  const q = req.query;
  const filter = { status: 'done' };
  if (q.artist) filter['review.artistIds'] = oid(validId(res, q.artist, 'That artist'));
  if (q.part) {
    if (!PARTS.includes(String(q.part))) bad(res, 'Makeup, hair or saree draping.');
    filter['review.parts.part'] = String(q.part);
  }
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? '')) ? String(v) : '');
  if (day(q.from) || day(q.to)) {
    filter['review.at'] = { ...(day(q.from) ? { $gte: new Date(`${day(q.from)}T00:00:00+05:30`) } : {}), ...(day(q.to) ? { $lte: new Date(`${day(q.to)}T23:59:59.999+05:30`) } : {}) };
  }
  const tasks = await ReelReviewTask.find(filter).sort({ 'review.at': -1 }).limit(500).lean();
  const items = tasks.length ? await PortfolioItem.find({ _id: { $in: [...new Set(tasks.map((t) => idOf(t.itemId)))].map(oid) } }).lean() : [];
  const itemBy = new Map(items.map((it) => [idOf(it), it]));
  const { creditsOf, names } = await creditsWithSkills(items);
  const allIds = [...new Set(tasks.flatMap((t) => (t.review.artistIds ?? []).map(idOf)))].filter((id) => !names.has(id));
  if (allIds.length) for (const e of await Employee.find({ _id: { $in: allIds.map(oid) } }).select('name').lean()) names.set(idOf(e), e.name ?? '');
  const reviewOut = (t) => ({
    id: idOf(t),
    reviewerName: t.reviewerName,
    reviewerDept: t.reviewerDept,
    overall: t.review.overall,
    parts: (t.review.parts ?? []).map((p) => ({ part: p.part, employeeId: idOf(p.employeeId), name: names.get(idOf(p.employeeId)) ?? '', stars: p.stars })),
    comment: t.review.comment ?? '',
    at: t.review.at,
  });
  const byItem = new Map();
  for (const t of tasks) byItem.set(idOf(t.itemId), [...(byItem.get(idOf(t.itemId)) ?? []), t]);
  const reels = [];
  for (const [itemId, list] of byItem) {
    const it = itemBy.get(itemId);
    reels.push({
      itemId,
      picture: pictureOf(it),
      title: it?.title ?? '',
      day: it?.workDay || dayOf(it?.publishedDate),
      status: it?.status ?? 'removed',
      credits: it ? creditsOf(it).map((c) => ({ id: idOf(c.employeeId), name: names.get(idOf(c.employeeId)) ?? '', part: c.part })) : [],
      average: avg(list.map((t) => t.review.overall)),
      reviews: list.map(reviewOut),
    });
  }
  // one part asked for: only the people rated ON that part, scored on its stars (a hair ranking never lists the reel's makeup artist)
  const partStars = (t, id) => (t.review.parts ?? []).filter((p) => p.part === q.part && idOf(p.employeeId) === id).map((p) => p.stars);
  const ratedIds = (t) => (q.part ? (t.review.parts ?? []).filter((p) => p.part === q.part).map((p) => idOf(p.employeeId)) : (t.review.artistIds ?? []).map(idOf));
  const people = [...new Set(tasks.flatMap(ratedIds))]
    .map((id) => {
      const mine = tasks.filter((t) => ratedIds(t).includes(id));
      const byPart = Object.fromEntries(
        PARTS.map((part) => [part, avg(mine.flatMap((t) => (t.review.parts ?? []).filter((p) => p.part === part && idOf(p.employeeId) === id).map((p) => p.stars)))]).filter(([, v]) => v !== null),
      );
      const average = q.part ? avg(mine.flatMap((t) => partStars(t, id))) : avg(mine.map((t) => personStars(t.review, id)));
      return { id, name: names.get(id) ?? '', average, reviews: mine.length, byPart };
    })
    .filter((p) => !q.artist || p.id === String(q.artist))
    .sort((a, b) => b.reviews - a.reviews || a.name.localeCompare(b.name));
  res.json({ reels, people, total: tasks.length });
});
