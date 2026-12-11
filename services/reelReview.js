// THE REEL REVIEW PANEL — sending a reel to its reviewers, replacing those who drop out, reminding them, telling the artists
// (utils/reelReviewRules.js holds the rules; controllers/reelReviewController.js the routes). Nothing here throws into the caller: a
// video added to the gallery never fails because its reviews could not be sent.
import mongoose from 'mongoose';
import Department from '../models/Department.js';
import Employee from '../models/Employee.js';
import PortfolioItem from '../models/PortfolioItem.js';
import PortfolioReminder from '../models/PortfolioReminder.js';
import ReelReviewSettings from '../models/ReelReviewSettings.js';
import ReelReviewTask from '../models/ReelReviewTask.js';
import User from '../models/User.js';
import { notify, NOTIFICATION_TYPES } from '../utils/notify.js';
import { istDayKey } from '../utils/istDate.js';
import { avg, checkHandPicked, departmentOf, isActiveStaff, onPanel, personStars, pickReviewers, settingsOf } from '../utils/reelReviewRules.js';
import { creditIds, effectiveCredits } from '../utils/workParts.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const oid = (v) => new mongoose.Types.ObjectId(idOf(v));
const DAY_MS = 24 * 3600 * 1000;

export const reelReviewsOff = () => String(process.env.REEL_REVIEWS || '').toLowerCase() === 'off';

// ── the settings ────────────────────────────────────────────────────────────

let cached = null; // { doc, at }
const SETTINGS_CACHE_MS = 20 * 1000;

/** The panel's settings record (made on first use: nobody on it, nothing sent). */
export const loadSettingsDoc = async ({ fresh = false } = {}) => {
  if (!fresh && cached && Date.now() - cached.at < SETTINGS_CACHE_MS) return cached.doc;
  const doc = await ReelReviewSettings.findOneAndUpdate({ key: 'main' }, { $setOnInsert: { key: 'main' } }, { upsert: true, new: true }).lean();
  cached = { doc, at: Date.now() };
  return doc;
};
export const forgetSettings = () => {
  cached = null;
};
export const loadSettings = async (opts) => settingsOf(await loadSettingsDoc(opts));

// ── the staff ───────────────────────────────────────────────────────────────

/** The departments there are: [{ key, name }] (the Department records, then any a login's role says that has no record). */
export const departmentList = async () => {
  const docs = await Department.find().select('key name').sort({ name: 1 }).lean();
  return docs.map((d) => ({ _id: d._id, key: d.key, name: d.name }));
};

/**
 * Every active staff login, as the panel sees them: [{ id, name, role, employeeId, dept, deptName }]. [userIds] limits it to those.
 */
export const staffPool = async ({ userIds = null, now = new Date() } = {}) => {
  const filter = { active: true, ...(userIds ? { _id: { $in: userIds.map(oid) } } : {}) };
  const [users, departments] = await Promise.all([
    User.find(filter).select('name role employeeId departmentId accessExpiresAt active').lean(),
    departmentList(),
  ]);
  const empIds = users.map((u) => u.employeeId).filter(Boolean);
  const emps = empIds.length ? await Employee.find({ _id: { $in: empIds } }).select('name status employmentStatus department departmentId').lean() : [];
  const empBy = new Map(emps.map((e) => [idOf(e), e]));
  const nameOf = new Map(departments.map((d) => [d.key, d.name]));
  return users
    .filter((u) => isActiveStaff(u, empBy.get(idOf(u.employeeId)) ?? null, now))
    .map((u) => {
      const employee = empBy.get(idOf(u.employeeId)) ?? null;
      const dept = departmentOf({ user: u, employee, departments });
      return {
        id: idOf(u),
        name: u.name || employee?.name || '',
        role: u.role ?? '',
        employeeId: u.employeeId ? idOf(u.employeeId) : '',
        dept,
        deptName: nameOf.get(dept) ?? (dept === 'other' ? 'Other' : dept.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())),
      };
    });
};

/** Open reviews per reviewer: Map(user id → count). */
const openLoad = async (userIds = null) => {
  const rows = await ReelReviewTask.aggregate([
    { $match: { status: 'open', ...(userIds ? { reviewer: { $in: userIds.map(oid) } } : {}) } },
    { $group: { _id: '$reviewer', n: { $sum: 1 } } },
  ]);
  return new Map(rows.map((r) => [idOf(r._id), r.n]));
};

/** What the rules need to know of a reel: who is credited on it (employee ids) and who added it. */
const reelOf = (item) => ({ creditedEmployeeIds: new Set(creditIds(effectiveCredits(item))), addedBy: idOf(item.addedBy) });

// ── sending ─────────────────────────────────────────────────────────────────

const taskDocs = (item, people, { round, source, by, days, now }) =>
  people.map((p) => ({
    itemId: item._id,
    reviewer: oid(p.id),
    reviewerEmployeeId: p.employeeId ? oid(p.employeeId) : null,
    reviewerName: p.name,
    reviewerDept: p.deptName || p.dept,
    round,
    source,
    assignedBy: by ? oid(by) : null,
    assignedAt: now,
    dueAt: new Date(now.getTime() + days * DAY_MS),
    status: 'open',
  }));

/** Insert the tasks (a reviewer already asked about the reel is skipped — unique) → the people actually given it. */
const insertTasks = async (docs, people) => {
  if (!docs.length) return [];
  try {
    await ReelReviewTask.insertMany(docs, { ordered: false });
    return people;
  } catch (e) {
    if (!e?.writeErrors) {
      if (e?.code === 11000) return [];
      throw e;
    }
    const failed = new Set(e.writeErrors.map((w) => idOf(docs[w.index ?? w.err?.index]?.reviewer)));
    return people.filter((p) => !failed.has(p.id));
  }
};

const tellReviewers = async (people, { days }) => {
  if (!people.length) return;
  await notify({
    recipients: people.map((p) => p.id),
    type: NOTIFICATION_TYPES.REEL_REVIEW_ASSIGNED,
    title: 'A reel to review',
    body: `Watch a finished video and rate it — about a minute. Within ${days} day${days === 1 ? '' : 's'}.`,
    link: '/reel-reviews',
    copyAdmins: false, // a personal notice sent to several: admins are not copied (utils/notify.js)
  });
};

/**
 * Send one finished video to the panel. [reviewers] = hand-picked user ids (else picked at random); [departments] limits the random
 * picks; [again] = a new round for a reel already sent. → { ok, sent: [{ id, name, dept }], short, refused, reason }.
 * Two sends at the same moment make ONE round: the round is claimed first.
 */
export const sendReelForReview = async (itemId, { source = 'auto', by = null, reviewers = [], departments = [], again = false, now = new Date(), random } = {}) => {
  const item = await PortfolioItem.findOne({ _id: itemId, status: 'published', mediaType: 'video' }).lean();
  if (!item) return { ok: false, reason: 'Only a video that is in the gallery can be sent.' };
  if ((item.reviewRound ?? 0) > 0 && !again) return { ok: false, reason: 'Already sent.' };
  const claimed = await PortfolioItem.findOneAndUpdate(
    // a video added before the panel has no reviewRound at all: 0 or missing (a plain 0 never matches a missing field)
    { _id: item._id, reviewRound: (item.reviewRound ?? 0) === 0 ? { $in: [0, null] } : item.reviewRound },
    { $inc: { reviewRound: 1 }, $set: { reviewSentAt: now } },
    { new: true },
  ).lean();
  if (!claimed) return { ok: false, reason: 'It was just sent.' };
  const s = await loadSettings();
  const [pool, asked] = await Promise.all([staffPool({ now }), ReelReviewTask.find({ itemId: item._id }).select('reviewer').lean()]);
  const already = new Set(asked.map((t) => idOf(t.reviewer)));
  const reel = reelOf(item);
  let people;
  let refused = [];
  if (reviewers.length) {
    ({ ok: people, refused } = checkHandPicked({ ids: reviewers, pool, settings: s, reel, already, now }));
  } else {
    people = pickReviewers({ pool, settings: s, n: s.perReel, reel, already, load: await openLoad(), departments, random, now });
  }
  const given = await insertTasks(taskDocs(item, people, { round: claimed.reviewRound, source, by, days: s.days, now }), people);
  if (!given.length) await PortfolioItem.updateOne({ _id: item._id, reviewRound: claimed.reviewRound }, { $inc: { reviewRound: -1 } }); // nothing went: not sent
  try {
    await tellReviewers(given, s);
  } catch (e) {
    console.error('[reel reviews] could not tell the reviewers:', e?.message ?? e);
  }
  const want = reviewers.length ? reviewers.length : s.perReel;
  return { ok: given.length > 0, sent: given.map((p) => ({ id: p.id, name: p.name, dept: p.deptName })), short: Math.max(0, want - given.length - refused.length), refused, round: claimed.reviewRound };
};

/** New videos sent by themselves (when the Creative Director has that on) — never in the caller's way. */
// [again] = a reel sent before goes again as a new round (a new version of it was approved — controllers/portfolioSubmissionController.js)
export const queueReelReviews = (items, { by = null, again = false } = {}) => {
  if (reelReviewsOff()) return;
  const videos = (items ?? []).filter((it) => it?.mediaType === 'video' && it?.status === 'published');
  if (!videos.length) return;
  setImmediate(async () => {
    try {
      const s = await loadSettings();
      if (!s.autoSend) return;
      for (const it of videos) await sendReelForReview(it._id, { source: 'auto', by, again });
    } catch (e) {
      console.error('[reel reviews] could not send new videos:', e?.message ?? e);
    }
  });
};

/** The open reviews of a reel stop (it was taken out / rejected) — or only [reviewerIds]'s. → how many. */
export const cancelReelTasks = async (itemId, reason, { reviewerIds = null } = {}) => {
  const r = await ReelReviewTask.updateMany(
    { itemId: oid(itemId), status: 'open', ...(reviewerIds ? { reviewer: { $in: reviewerIds.map(oid) } } : {}) },
    { $set: { status: 'cancelled', cancelReason: reason } },
  );
  return r.modifiedCount ?? 0;
};

/** One reviewer in place of [task]'s (once: a replacement is never replaced) → the person, or null. */
const replaceTask = async (task, { pool, settings: s, now }) => {
  if (task.source === 'reassign') return null;
  const item = await PortfolioItem.findOne({ _id: task.itemId, status: 'published' }).lean();
  if (!item) return null;
  const asked = await ReelReviewTask.find({ itemId: item._id }).select('reviewer').lean();
  const [p] = pickReviewers({ pool, settings: s, n: 1, reel: reelOf(item), already: new Set(asked.map((t) => idOf(t.reviewer))), load: await openLoad(), now });
  if (!p) return null;
  const given = await insertTasks(taskDocs(item, [p], { round: task.round, source: 'reassign', by: null, days: s.days, now }), [p]);
  if (given.length) await tellReviewers(given, s);
  return given[0] ?? null;
};

/** Credits changed on a reel: a reviewer now credited on it stops (and is replaced). */
export const onReelCreditsChanged = async (item) => {
  try {
    const credited = creditIds(effectiveCredits(item)).map(oid);
    if (!credited.length) return;
    const now = new Date();
    const hit = await ReelReviewTask.find({ itemId: item._id, status: 'open', reviewerEmployeeId: { $in: credited } }).lean();
    if (!hit.length) return;
    await ReelReviewTask.updateMany({ _id: { $in: hit.map((t) => t._id) } }, { $set: { status: 'cancelled', cancelReason: 'credited on it' } });
    const [s, pool] = [await loadSettings(), await staffPool({ now })];
    for (const t of hit) await replaceTask(t, { pool, settings: s, now });
  } catch (e) {
    console.error('[reel reviews] credits change:', e?.message ?? e);
  }
};

/** People taken off the panel (removed, left out, paused): their open reviews stop and go to others. → how many moved. */
export const onPanelLeft = async (userIds, reason) => {
  const now = new Date();
  const hit = await ReelReviewTask.find({ reviewer: { $in: userIds.map(oid) }, status: 'open' }).lean();
  if (!hit.length) return 0;
  await ReelReviewTask.updateMany({ _id: { $in: hit.map((t) => t._id) } }, { $set: { status: 'cancelled', cancelReason: reason } });
  const [s, pool] = [await loadSettings({ fresh: true }), await staffPool({ now })];
  let moved = 0;
  for (const t of hit) if (await replaceTask(t, { pool, settings: s, now })) moved += 1;
  return moved;
};

// ── done ────────────────────────────────────────────────────────────────────

/** A review was given: when none of the reel's round is still open, its artists are told — once a round. */
export const maybeTellArtists = async (itemId) => {
  const item = await PortfolioItem.findById(itemId).select('reviewRound reviewNotifiedRound artistIds credits').lean();
  if (!item || (item.reviewNotifiedRound ?? 0) >= (item.reviewRound ?? 0)) return false;
  if (await ReelReviewTask.exists({ itemId: item._id, round: item.reviewRound, status: 'open' })) return false;
  const done = await ReelReviewTask.countDocuments({ itemId: item._id, round: item.reviewRound, status: 'done' });
  if (!done) return false;
  const claimed = await PortfolioItem.findOneAndUpdate(
    { _id: item._id, reviewNotifiedRound: { $not: { $gte: item.reviewRound } } }, // missing (an older video) counts as never told
    { $set: { reviewNotifiedRound: item.reviewRound } },
  );
  if (!claimed) return false;
  const users = await User.find({ employeeId: { $in: creditIds(effectiveCredits(item)).map(oid) }, active: true }).select('_id').lean();
  if (users.length) {
    await notify({
      recipients: users.map((u) => u._id),
      type: NOTIFICATION_TYPES.REEL_REVIEWED,
      title: 'Your reel was reviewed',
      body: `${done} ${done === 1 ? 'person' : 'people'} of the review panel rated your video. See it in your portfolio → Reviews.`,
      link: '/portfolio?tab=reviews',
      copyAdmins: false,
    });
  }
  return true;
};

// ── the sweep ───────────────────────────────────────────────────────────────

const claim = async (key) => {
  try {
    await PortfolioReminder.create({ key });
    return true;
  } catch (e) {
    if (e?.code === 11000) return false;
    throw e;
  }
};

/**
 * Every few minutes: a reviewer who left the company or the panel stops (their reel goes to someone else, once); a review past its day
 * expires (and goes to someone else, once); each reviewer with reviews waiting is reminded once a day (on the day before they are due
 * or later). → what it did.
 */
export const runReelReviewSweep = async (now = new Date()) => {
  if (reelReviewsOff()) return { off: true };
  const open = await ReelReviewTask.find({ status: 'open' }).lean();
  if (!open.length) return { open: 0, cancelled: 0, expired: 0, replaced: 0, reminded: 0 };
  const s = await loadSettings({ fresh: true });
  const pool = await staffPool({ now });
  const byId = new Map(pool.map((p) => [p.id, p]));
  let cancelled = 0;
  let expired = 0;
  let replaced = 0;
  const still = [];
  for (const t of open) {
    const p = byId.get(idOf(t.reviewer));
    const gone = !p ? 'left' : !onPanel(p, s) ? 'off the panel' : '';
    if (gone) {
      const r = await ReelReviewTask.updateOne({ _id: t._id, status: 'open' }, { $set: { status: 'cancelled', cancelReason: gone } });
      if (r.modifiedCount) {
        cancelled += 1;
        if (await replaceTask(t, { pool, settings: s, now })) replaced += 1;
      }
    } else if (t.dueAt.getTime() <= now.getTime()) {
      const r = await ReelReviewTask.updateOne({ _id: t._id, status: 'open' }, { $set: { status: 'expired' } });
      if (r.modifiedCount) {
        expired += 1;
        if (await replaceTask(t, { pool, settings: s, now })) replaced += 1;
        await maybeTellArtists(t.itemId);
      }
    } else {
      still.push(t);
    }
  }
  // one reminder a day to each reviewer whose oldest open review is due within a day
  const today = istDayKey(now);
  const dueSoon = new Map();
  for (const t of still) if (t.dueAt.getTime() - now.getTime() <= DAY_MS) dueSoon.set(idOf(t.reviewer), (dueSoon.get(idOf(t.reviewer)) ?? 0) + 1);
  let reminded = 0;
  for (const [userId, n] of dueSoon) {
    if (!(await claim(`reel|${userId}|${today}`))) continue;
    await notify({
      recipients: [userId],
      type: NOTIFICATION_TYPES.REEL_REVIEW_DUE,
      title: `${n} reel${n === 1 ? '' : 's'} to review by tomorrow`,
      body: 'Rate them in Reels to review — a minute each.',
      link: '/reel-reviews',
      copyAdmins: false,
    });
    await ReelReviewTask.updateMany({ reviewer: oid(userId), status: 'open' }, { $set: { remindedAt: now } });
    reminded += 1;
  }
  return { open: open.length, cancelled, expired, replaced, reminded };
};

/** Starts the sweep (every 10 minutes). Safe to call once at boot; REEL_REVIEWS=off turns it off. */
export const startReelReviewSweep = () => {
  if (reelReviewsOff()) {
    console.log('[Reel reviews] Off (REEL_REVIEWS=off).');
    return null;
  }
  const tick = async () => {
    try {
      const r = await runReelReviewSweep();
      if (r.expired || r.cancelled || r.reminded) console.log('[Reel reviews] Sweep:', JSON.stringify(r));
    } catch (e) {
      console.error('[Reel reviews] Sweep failed:', e?.message || e);
    }
  };
  const handle = setInterval(tick, 10 * 60 * 1000);
  handle.unref?.();
  return handle;
};

// ── who sees "Reels to review" ──────────────────────────────────────────────

/** Is [user] a reviewer — on the panel now, or with reviews of theirs (open or done)? (the app's "Reels to review"; /auth/me) */
export const isReelReviewer = async (user) => {
  if (!user?._id) return false;
  try {
    if (await ReelReviewTask.exists({ reviewer: user._id, status: { $in: ['open', 'done'] } })) return true;
    const s = await loadSettings();
    if (s.mode === 'chosen' && !s.departments.size && !s.people.size) return false;
    const [me] = await staffPool({ userIds: [idOf(user)] });
    return !!me && onPanel(me, s);
  } catch {
    return false;
  }
};

// ── what the artists and the heads read ─────────────────────────────────────

const dayOfDate = (d) => (d ? istDayKey(new Date(d)) : '');
const pictureOf = (it) => it?.portfolioThumbUrl || (it?.mediaType === 'image' ? it?.thumbUrl : '') || '';

/**
 * The panel's reviews of one person's reels, newest first — with each reviewer's full name and department (the user, 2026-12-09: the
 * artists see who reviewed), her own stars (her part's, else the overall) → { panel: [...], average }.
 */
export const panelReviewsOf = async (employeeId, { limit = 100 } = {}) => {
  const me = idOf(employeeId);
  const tasks = await ReelReviewTask.find({ status: 'done', 'review.artistIds': oid(me) }).sort({ 'review.at': -1 }).limit(limit).lean();
  const items = tasks.length
    ? await PortfolioItem.find({ _id: { $in: tasks.map((t) => t.itemId) } }).select('portfolioThumbUrl thumbUrl mediaType workDay publishedDate title').lean()
    : [];
  const itemBy = new Map(items.map((it) => [idOf(it), it]));
  const panel = tasks.map((t) => {
    const it = itemBy.get(idOf(t.itemId));
    return {
      id: idOf(t),
      itemId: idOf(t.itemId),
      picture: pictureOf(it),
      title: it?.title ?? '',
      day: it?.workDay || dayOfDate(it?.publishedDate),
      reviewerName: t.reviewerName,
      reviewerDept: t.reviewerDept,
      overall: t.review.overall,
      stars: personStars(t.review, me),
      parts: (t.review.parts ?? []).filter((p) => idOf(p.employeeId) === me).map((p) => ({ part: p.part, stars: p.stars })),
      comment: t.review.comment ?? '',
      at: t.review.at,
    };
  });
  return { panel, average: avg(panel.map((r) => r.stars)) };
};

/** Each person's panel stars over reviews given in [from, to] → Map(employee id → { avg, count }) (the quality report). */
export const panelStarsOf = async (employeeIds, from, to) => {
  const ids = [...new Set(employeeIds.filter((x) => mongoose.isValidObjectId(x)).map(String))];
  const out = new Map();
  if (!ids.length) return out;
  const tasks = await ReelReviewTask.find({ status: 'done', 'review.artistIds': { $in: ids.map(oid) }, 'review.at': { $gte: from, $lte: to } })
    .select('review')
    .lean();
  for (const id of ids) {
    const v = tasks.filter((t) => (t.review.artistIds ?? []).some((a) => idOf(a) === id)).map((t) => personStars(t.review, id));
    out.set(id, { avg: avg(v), count: v.length });
  }
  return out;
};
