// THE REEL REVIEW PANEL — sending a reel to its reviewers, replacing those who drop out, reminding them, telling the artists
// (utils/reelReviewRules.js holds the rules; controllers/reelReviewController.js the routes). Nothing here throws into the caller: a
// video added to the gallery never fails because its reviews could not be sent.
import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import Department from '../models/Department.js';
import Employee from '../models/Employee.js';
import PortfolioItem from '../models/PortfolioItem.js';
import PortfolioRejection from '../models/PortfolioRejection.js';
import PortfolioReminder from '../models/PortfolioReminder.js';
import ReelReviewSettings from '../models/ReelReviewSettings.js';
import ReelReviewTask from '../models/ReelReviewTask.js';
import User from '../models/User.js';
import { notify, NOTIFICATION_TYPES } from '../utils/notify.js';
import { istDayKey } from '../utils/istDate.js';
import { PORTFOLIO_TOKEN_TTL_MS, signMediaToken } from '../utils/mediaProxy.js';
import { mayManageGallery } from '../utils/portfolioAccess.js';
import { OPEN_REJECTION_STATES, hideRejectedFilter, isRejectedPost } from '../utils/portfolioRejection.js';
import {
  checkHandPicked, departmentOf, isActiveStaff, onPanel, personStars, pickReviewers, playRefusal, senderRefusal, sendOutcome, settingsOf, workTeamIds,
} from '../utils/reelReviewRules.js';
import { creditIds, effectiveCredits } from '../utils/workParts.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const oid = (v) => new mongoose.Types.ObjectId(idOf(v));
// a 24-hex id — not mongoose.isValidObjectId, which says yes to a number (audit 2026-12-15)
const isId = (v) => /^[a-f\d]{24}$/i.test(idOf(v));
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
 * Every active staff login, as the panel sees them: [{ id, name, role, employeeId, dept, deptName, managesGallery }]. [userIds] limits
 * it to those. A temporary login (an outsourced driver's) is never in it (utils/reelReviewRules.js isActiveStaff).
 */
export const staffPool = async ({ userIds = null } = {}) => {
  const filter = { active: true, ...(userIds ? { _id: { $in: userIds.filter(isId).map(oid) } } : {}) };
  const [users, departments] = await Promise.all([
    User.find(filter).select('name role employeeId departmentId accessExpiresAt active creativeDirector').lean(),
    departmentList(),
  ]);
  const empIds = users.map((u) => u.employeeId).filter(Boolean);
  const emps = empIds.length ? await Employee.find({ _id: { $in: empIds } }).select('name status employmentStatus department departmentId').lean() : [];
  const empBy = new Map(emps.map((e) => [idOf(e), e]));
  const nameOf = new Map(departments.map((d) => [d.key, d.name]));
  return users
    .filter((u) => isActiveStaff(u, empBy.get(idOf(u.employeeId)) ?? null))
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
        // adds the gallery's videos and sees who did each — never a reviewer (2026-12-17)
        managesGallery: mayManageGallery(u),
      };
    });
};

/** Is [userId] on the panel now (active staff, allowed — paused or not)? */
export const isOnPanelNow = async (userId) => {
  if (!isId(userId)) return false;
  const [me] = await staffPool({ userIds: [idOf(userId)] });
  return !!me && onPanel(me, await loadSettings());
};

/** Open reviews per reviewer: Map(user id → count). */
const openLoad = async (userIds = null) => {
  const rows = await ReelReviewTask.aggregate([
    { $match: { status: 'open', ...(userIds ? { reviewer: { $in: userIds.map(oid) } } : {}) } },
    { $group: { _id: '$reviewer', n: { $sum: 1 } } },
  ]);
  return new Map(rows.map((r) => [idOf(r._id), r.n]));
};

const TEAM_FIELDS = 'selectedDates serviceStart bookingDate service assignedStaff bookingItems.service bookingItems.packageName bookingItems.selectedDates bookingItems.assignedStaff driverId';

/**
 * What the rules need to know of a reel: who is credited on it (employee ids), who worked its day — the day's team and the booking's
 * drivers (2026-12-17) — and who added it.
 */
const reelOf = async (item) => {
  const booking = item?.bookingId ? await Booking.findById(item.bookingId).select(TEAM_FIELDS).lean() : null;
  return { creditedEmployeeIds: new Set(creditIds(effectiveCredits(item))), teamEmployeeIds: workTeamIds(booking, item?.workDay ?? ''), addedBy: idOf(item?.addedBy) };
};

// ── what is still shown ─────────────────────────────────────────────────────

/** The open work rejections of these bookings (utils/portfolioRejection.js): while one is open, that artist's work of it is out. */
const openRejectionsOf = async (bookingIds) => {
  const ids = [...new Set(bookingIds.map(idOf).filter(isId))];
  return ids.length ? PortfolioRejection.find({ state: { $in: OPEN_REJECTION_STATES }, bookingId: { $in: ids.map(oid) } }).select('bookingId artistId').lean() : [];
};

/** Is [item] out of the gallery for now because a head rejected its work (an open rejection of its booking and one of its artists)? */
export const hiddenByRejection = async (item) => (item?.bookingId ? isRejectedPost(item, await openRejectionsOf([item.bookingId])) : false);

/** Of [itemIds], the reels a reviewer may still see: in the gallery and not hidden by an open work rejection → Set of ids. */
export const visibleItemIds = async (itemIds) => {
  const ids = [...new Set((itemIds ?? []).map(idOf).filter(isId))];
  if (!ids.length) return new Set();
  const shown = { _id: { $in: ids.map(oid) }, status: 'published' };
  const books = await PortfolioItem.distinct('bookingId', shown);
  const hide = hideRejectedFilter(await openRejectionsOf(books));
  const items = await PortfolioItem.find(hide ? { $and: [shown, hide] } : shown).select('_id').lean();
  return new Set(items.map(idOf));
};

/** How many of [userId]'s reviews of [status] she is shown (/mine lists the same ones: a reel out of the gallery is not). */
export const myVisibleCount = async (userId, status) => (await visibleItemIds(await ReelReviewTask.distinct('itemId', { reviewer: oid(userId), status }))).size;

const stillShown = async (itemId) => {
  const it = await PortfolioItem.findOne({ _id: itemId, status: 'published' }).select('bookingId artistIds').lean();
  return !!it && !(await hiddenByRejection(it));
};

// ── sending ─────────────────────────────────────────────────────────────────

const taskDocs = (item, people, { round, source, by, days, now }) =>
  people.map((p) => ({
    itemId: item._id,
    reviewer: oid(p.id),
    reviewerEmployeeId: p.employeeId ? oid(p.employeeId) : null,
    reviewerName: p.name,
    reviewerDept: p.deptName || p.dept,
    round,
    version: item.version ?? 1,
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

const REJECTED_REASON = 'Its work was rejected by a head — it can go once the work is accepted again.';

/** The one sending by hand, as the rules see her: { id, employeeId, managesGallery } (null: not a login). */
const senderOf = async (userId) => {
  if (!isId(userId)) return null;
  const u = await User.findById(userId).select('role creativeDirector employeeId').lean();
  return u ? { id: idOf(u), employeeId: idOf(u.employeeId), managesGallery: mayManageGallery(u) } : null;
};

/**
 * Send one finished video to the panel. [reviewers] = hand-picked user ids (else picked at random); [departments] limits the random
 * picks; [again] = a new round for a reel already sent. → { ok, sent: [{ id, name, dept }], short, refused, round, reason, own }.
 * Two sends at the same moment make ONE round: the round is claimed first — only while the video is in the gallery — and given back
 * when nobody gets it (nobody to pick, an error, or the video left the gallery meanwhile: its tasks stop at once). 2026-12-17.
 */
export const sendReelForReview = async (itemId, { source = 'auto', by = null, reviewers = [], departments = [], again = false, now = new Date(), random } = {}) => {
  if (!isId(itemId)) return { ok: false, reason: 'That reel was not found.' };
  const item = await PortfolioItem.findOne({ _id: itemId, status: 'published', mediaType: 'video' }).lean();
  if (!item) return { ok: false, reason: 'Only a video that is in the gallery can be sent.' };
  if (await hiddenByRejection(item)) return { ok: false, reason: REJECTED_REASON };
  // by hand: never one's own reel — she would choose who rates it (the automatic send is nobody's)
  if (source === 'manual' && by) {
    const why = senderRefusal(await senderOf(by), item);
    if (why) return { ok: false, own: true, reason: why };
  }
  if ((item.reviewRound ?? 0) > 0 && !again) return { ok: false, reason: 'Already sent.' };
  const claimed = await PortfolioItem.findOneAndUpdate(
    // a video added before the panel has no reviewRound at all: 0 or missing (a plain 0 never matches a missing field)
    { _id: item._id, status: 'published', reviewRound: (item.reviewRound ?? 0) === 0 ? { $in: [0, null] } : item.reviewRound },
    { $inc: { reviewRound: 1 }, $set: { reviewSentAt: now } },
    { new: true },
  ).lean();
  if (!claimed) return { ok: false, reason: 'It was just sent.' };
  const round = claimed.reviewRound;
  let given = [];
  try {
    const s = await loadSettings();
    const [pool, asked] = await Promise.all([staffPool(), ReelReviewTask.find({ itemId: item._id }).select('reviewer').lean()]);
    const already = new Set(asked.map((t) => idOf(t.reviewer)));
    const reel = await reelOf(item);
    let people;
    let refused = [];
    if (reviewers.length) {
      ({ ok: people, refused } = checkHandPicked({ ids: reviewers, pool, settings: s, reel, already, now }));
    } else {
      people = pickReviewers({ pool, settings: s, n: s.perReel, reel, already, load: await openLoad(), departments, random, now });
    }
    given = await insertTasks(taskDocs(claimed, people, { round, source, by, days: s.days, now }), people);
    // sent back / taken out / rejected while it was being sent: the stop came before these tasks were there — they stop now
    if (given.length && !(await stillShown(item._id))) {
      await ReelReviewTask.updateMany({ itemId: item._id, round, status: 'open' }, { $set: { status: 'cancelled', cancelReason: 'not in the gallery' } });
      given = [];
      return { ok: false, sent: [], short: 0, refused: [], reason: 'It left the gallery while it was being sent.' };
    }
    try {
      await tellReviewers(given, s);
    } catch (e) {
      console.error('[reel reviews] could not tell the reviewers:', e?.message ?? e);
    }
    const out = sendOutcome({ want: reviewers.length ? reviewers.length : s.perReel, given: given.length, refused, handPicked: reviewers.length > 0 });
    return { ...out, sent: given.map((p) => ({ id: p.id, name: p.name, dept: p.deptName })), refused, ...(given.length ? { round } : {}) };
  } catch (e) {
    console.error(`[reel reviews] could not send ${idOf(item._id)}:`, e?.message ?? e);
    return { ok: false, sent: [], short: 0, refused: [], reason: 'It could not be sent just now — try again.' };
  } finally {
    // nobody got it: the round is given back, so the reel is not stuck "Already sent"
    if (!given.length) {
      await PortfolioItem.updateOne({ _id: item._id, reviewRound: round }, { $inc: { reviewRound: -1 } }).catch((e) =>
        console.error(`[reel reviews] could not give back round ${round} of ${idOf(item._id)}:`, e?.message ?? e),
      );
    }
  }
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

/**
 * The videos to send next ("Send next N"): in the gallery, never sent, newest first — not one hidden by an open work rejection, nor
 * [sender]'s own (utils/reelReviewRules.js senderRefusal). → ids.
 */
export const unsentReelIds = async (n, sender = null) => {
  const open = await PortfolioRejection.find({ state: { $in: OPEN_REJECTION_STATES } }).select('bookingId artistId').limit(5000).lean();
  const notMine = [];
  if (sender?.employeeId && isId(sender.employeeId)) notMine.push({ artistIds: { $ne: oid(sender.employeeId) } }, { 'credits.employeeId': { $ne: oid(sender.employeeId) } });
  if (sender?.id && isId(sender.id)) {
    notMine.push({ 'submittedBy.userId': { $ne: oid(sender.id) } });
    if (!sender.managesGallery) notMine.push({ addedBy: { $ne: oid(sender.id) } });
  }
  const parts = [{ status: 'published', mediaType: 'video', reviewRound: { $in: [0, null] } }, ...notMine, hideRejectedFilter(open)].filter(Boolean);
  const rows = await PortfolioItem.find({ $and: parts }).sort({ publishedDate: -1 }).limit(n).select('_id').lean();
  return rows.map(idOf);
};

/**
 * The open reviews of a reel stop (it was taken out / rejected / sent back) — or only [reviewerIds]'s. → how many. Never throws: a
 * failure is logged (2026-12-17) and the sweep stops them later (a reel out of the gallery).
 */
export const cancelReelTasks = async (itemId, reason, { reviewerIds = null } = {}) => {
  try {
    const r = await ReelReviewTask.updateMany(
      { itemId: oid(itemId), status: 'open', ...(reviewerIds ? { reviewer: { $in: reviewerIds.map(oid) } } : {}) },
      { $set: { status: 'cancelled', cancelReason: reason } },
    );
    return r.modifiedCount ?? 0;
  } catch (e) {
    console.error(`[reel reviews] could not stop the reviews of ${idOf(itemId)} (${reason}):`, e?.message ?? e);
    return 0;
  }
};

/** One reviewer in place of [task]'s (once: a replacement is never replaced) — only into the reel's current round, while shown. */
const replaceTask = async (task, { pool, settings: s, now }) => {
  if (task.source === 'reassign') return null;
  const item = await PortfolioItem.findOne({ _id: task.itemId, status: 'published' }).lean();
  if (!item || (task.round ?? 1) !== (item.reviewRound ?? 0) || (await hiddenByRejection(item))) return null;
  const asked = await ReelReviewTask.find({ itemId: item._id }).select('reviewer').lean();
  const [p] = pickReviewers({ pool, settings: s, n: 1, reel: await reelOf(item), already: new Set(asked.map((t) => idOf(t.reviewer))), load: await openLoad(), now });
  if (!p) return null;
  const given = await insertTasks(taskDocs(item, [p], { round: task.round, source: 'reassign', by: null, days: s.days, now }), [p]);
  if (given.length) await tellReviewers(given, s);
  return given[0] ?? null;
};

/**
 * Stop [task] — only while it is still open (a review given a moment ago stays as given) — and give its reel to someone else, once.
 * → { cancelled, replaced }.
 */
const cancelAndReplace = async (task, reason, ctx) => {
  const r = await ReelReviewTask.updateOne({ _id: task._id, status: 'open' }, { $set: { status: 'cancelled', cancelReason: reason } });
  if (!r.modifiedCount) return { cancelled: false, replaced: null };
  return { cancelled: true, replaced: await replaceTask(task, ctx) };
};

const tellQuietly = async (itemId) => {
  try {
    await maybeTellArtists(itemId);
  } catch (e) {
    console.error(`[reel reviews] could not tell the artists of ${idOf(itemId)}:`, e?.message ?? e);
  }
};

/** Credits changed on a reel: a reviewer now credited on it stops (and is replaced). */
export const onReelCreditsChanged = async (item) => {
  try {
    if (!item?._id) return;
    const credited = creditIds(effectiveCredits(item)).map(oid);
    if (!credited.length) return;
    const now = new Date();
    const hit = await ReelReviewTask.find({ itemId: item._id, status: 'open', reviewerEmployeeId: { $in: credited } }).lean();
    if (!hit.length) return;
    const ctx = { settings: await loadSettings(), pool: await staffPool(), now };
    for (const t of hit) await cancelAndReplace(t, 'credited on it', ctx);
    await tellQuietly(item._id); // the round may be complete now
  } catch (e) {
    console.error('[reel reviews] credits change:', e?.message ?? e);
  }
};

/** People taken off the panel (removed, left out, paused): their open reviews stop and go to others. → how many moved. */
export const onPanelLeft = async (userIds, reason) => {
  const now = new Date();
  const hit = await ReelReviewTask.find({ reviewer: { $in: userIds.map(oid) }, status: 'open' }).lean();
  if (!hit.length) return 0;
  const ctx = { settings: await loadSettings({ fresh: true }), pool: await staffPool(), now };
  let moved = 0;
  const touched = new Set();
  for (const t of hit) {
    const r = await cancelAndReplace(t, reason, ctx);
    if (r.cancelled) touched.add(idOf(t.itemId));
    if (r.replaced) moved += 1;
  }
  for (const id of touched) await tellQuietly(id);
  return moved;
};

// ── done ────────────────────────────────────────────────────────────────────

/** A review was given (or the last open one stopped): when none of the reel's round is still open, its artists are told — once a round. */
export const maybeTellArtists = async (itemId) => {
  const item = await PortfolioItem.findById(itemId).select('status reviewRound reviewNotifiedRound artistIds credits').lean();
  if (!item || item.status !== 'published' || (item.reviewNotifiedRound ?? 0) >= (item.reviewRound ?? 0)) return false;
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

// ── the reviewer's player ───────────────────────────────────────────────────

const pictureOf = (it) => it?.portfolioThumbUrl || (it?.mediaType === 'image' ? it?.thumbUrl : '') || '';

/**
 * May the reviewer of [task] play its reel now (utils/reelReviewRules.js playRefusal: in the gallery, not hidden by an open work
 * rejection; the task open, or done and still hers to change) → { item, refusal } (refusal null = she may).
 */
export const taskPlayCheck = async (task, { now = new Date() } = {}) => {
  const item = await PortfolioItem.findOne({ _id: task.itemId, status: 'published' }).lean();
  const hidden = item ? await hiddenByRejection(item) : false;
  const onPanelNow = task.status === 'done' ? await isOnPanelNow(task.reviewer) : true;
  return { item, refusal: playRefusal({ task, item, hidden, onPanelNow, now }) };
};

/**
 * What a reviewer plays, BLIND: { mediaType, picture, stream, direct: null } — a 2-hour stream address bound to [viewer]
 * (utils/mediaProxy.js), never the Dropbox link, the file's name, the title, the booking or the credits.
 */
export const reviewerMediaOf = (item, viewer) => {
  const secret = process.env.MEDIA_STREAM_SECRET || process.env.JWT_SECRET || '';
  return {
    mediaType: item.mediaType,
    picture: pictureOf(item),
    stream: secret && item.fileUrl ? `/marketing/media/stream/${signMediaToken(item.fileUrl, { secret, viewer: idOf(viewer), ttlMs: PORTFOLIO_TOKEN_TTL_MS })}` : null,
    direct: null,
  };
};

/**
 * May [userId] play [itemId] as its reviewer — the same rule as GET /api/reel-reviews/tasks/:id/media (taskPlayCheck)? For the gallery's
 * own GET /api/artist-portfolio/items/:id/media, which installed apps still use. Never throws (false).
 */
export const reviewerMayPlay = async (itemId, userId, { now = new Date() } = {}) => {
  try {
    if (!isId(itemId) || !isId(userId)) return false;
    // her latest task for it (a reel sent again has a newer round: an older, closed one must not refuse it)
    const task = await ReelReviewTask.findOne({ itemId: oid(itemId), reviewer: oid(userId) }).sort({ createdAt: -1 }).lean();
    return !!task && !(await taskPlayCheck(task, { now })).refusal;
  } catch (e) {
    console.error('[reel reviews] reviewerMayPlay:', e?.message ?? e);
    return false;
  }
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
 * Every few minutes: a review of a reel no longer in the gallery (or whose work was rejected) stops; a reviewer who left the company or
 * the panel stops (their reel goes to someone else, once); a review past its day expires (and goes to someone else, once); each reviewer
 * with reviews waiting is reminded once a day (on the day before they are due or later). → what it did.
 */
export const runReelReviewSweep = async (now = new Date()) => {
  if (reelReviewsOff()) return { off: true };
  const open = await ReelReviewTask.find({ status: 'open' }).lean();
  if (!open.length) return { open: 0, cancelled: 0, expired: 0, replaced: 0, reminded: 0 };
  const s = await loadSettings({ fresh: true });
  const pool = await staffPool();
  const byId = new Map(pool.map((p) => [p.id, p]));
  const shown = await visibleItemIds(open.map((t) => t.itemId));
  const ctx = { pool, settings: s, now };
  const touched = new Set();
  let cancelled = 0;
  let expired = 0;
  let replaced = 0;
  const still = [];
  for (const t of open) {
    if (!shown.has(idOf(t.itemId))) {
      // its reel left the gallery, or its work was rejected, and the stop was missed: it stops — nobody else is asked (2026-12-17)
      const r = await ReelReviewTask.updateOne({ _id: t._id, status: 'open' }, { $set: { status: 'cancelled', cancelReason: 'not in the gallery' } });
      if (r.modifiedCount) cancelled += 1;
      continue;
    }
    const p = byId.get(idOf(t.reviewer));
    const gone = !p ? 'left' : !onPanel(p, s) ? 'off the panel' : '';
    if (gone) {
      const r = await cancelAndReplace(t, gone, ctx);
      if (r.cancelled) {
        cancelled += 1;
        touched.add(idOf(t.itemId));
      }
      if (r.replaced) replaced += 1;
    } else if (t.dueAt.getTime() <= now.getTime()) {
      const r = await ReelReviewTask.updateOne({ _id: t._id, status: 'open' }, { $set: { status: 'expired' } });
      if (r.modifiedCount) {
        expired += 1;
        if (await replaceTask(t, ctx)) replaced += 1;
        touched.add(idOf(t.itemId));
      }
    } else {
      still.push(t);
    }
  }
  for (const id of touched) await tellQuietly(id); // a round that ends by a stop or an expiry is told too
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

// ── the averages: each reel's LATEST round only ─────────────────────────────

/**
 * Aggregation stages: of the done reviews matching [base], only each reel's latest round (2026-12-17: v1's stars never blend with v2's)
 * — then those matching [rest] (a person, a part). The round is decided on [base] alone, so a part filter never brings an older round back.
 */
export const latestRoundStages = (base, rest = null) => [
  { $match: base },
  { $project: { itemId: 1, round: { $ifNull: ['$round', 1] }, 'review.overall': 1, 'review.parts': 1, 'review.artistIds': 1 } },
  { $group: { _id: '$itemId', top: { $max: '$round' }, docs: { $push: '$$ROOT' } } },
  { $unwind: '$docs' },
  { $match: { $expr: { $eq: ['$docs.round', '$top'] } } },
  { $replaceRoot: { newRoot: '$docs' } },
  ...(rest ? [{ $match: rest }] : []),
];

/** [base] narrowed to the reels any review matching [base] + [rest] is of — the latest round is only worked out for those. */
const narrowed = async (base, rest) => (rest ? { ...base, itemId: { $in: await ReelReviewTask.distinct('itemId', { ...base, ...rest }) } } : base);

// to one place, as Math.round(x * 10) / 10 (utils/reelReviewRules.js personStars / avg)
const round1 = (x) => ({ $divide: [{ $trunc: { $add: [{ $multiply: [x, 10] }, 0.5] } }, 10] });
const ofPerson = (input) => ({ $filter: { input: { $ifNull: [input, []] }, as: 'p', cond: { $eq: ['$$p.employeeId', '$person'] } } });

/**
 * Each person's panel stars over the latest round of each reel: done reviews matching [base] (+ [rest]); with [part], only the people
 * rated on that part, on its stars. → Map(employee id → { avg, count, byPart: { part: avg } }) — computed in the database, nothing cut.
 */
export const panelPeopleStats = async ({ base, rest = null, part = '', ids = null }) => {
  const scope = await narrowed(base, rest);
  if (Array.isArray(scope.itemId?.$in) && !scope.itemId.$in.length) return new Map();
  const people = part
    ? [
        {
          $addFields: {
            person: { $setUnion: [{ $map: { input: { $filter: { input: { $ifNull: ['$review.parts', []] }, as: 'p', cond: { $eq: ['$$p.part', part] } } }, as: 'p', in: '$$p.employeeId' } }, []] },
          },
        },
        { $unwind: '$person' },
        { $addFields: { mine: ofPerson('$review.parts') } },
        { $addFields: { partStars: { $filter: { input: '$mine', as: 'p', cond: { $eq: ['$$p.part', part] } } } } },
      ]
    : [
        { $addFields: { person: { $setUnion: [{ $ifNull: ['$review.artistIds', []] }, []] } } },
        { $unwind: '$person' },
        { $addFields: { mine: ofPerson('$review.parts') } },
        // her own part(s) (their average, to one place), else the reel's overall — personStars
        { $addFields: { stars: { $cond: [{ $gt: [{ $size: '$mine' }, 0] }, round1({ $avg: '$mine.stars' }), '$review.overall'] } } },
      ];
  const [out] = await ReelReviewTask.aggregate([
    ...latestRoundStages(scope, rest),
    ...people,
    ...(ids ? [{ $match: { person: { $in: ids.filter(isId).map(oid) } } }] : []),
    {
      $facet: {
        all: [
          part
            ? { $group: { _id: '$person', n: { $sum: 1 }, sum: { $sum: { $sum: '$partStars.stars' } }, cnt: { $sum: { $size: '$partStars' } } } }
            : { $group: { _id: '$person', n: { $sum: 1 }, sum: { $sum: '$stars' }, cnt: { $sum: 1 } } },
        ],
        parts: [{ $unwind: '$mine' }, { $group: { _id: { person: '$person', part: '$mine.part' }, sum: { $sum: '$mine.stars' }, n: { $sum: 1 } } }],
      },
    },
  ]).allowDiskUse(true);
  const mean = (sum, n) => (n > 0 ? Math.round((sum / n) * 10) / 10 : null);
  const stats = new Map();
  for (const r of out?.all ?? []) stats.set(idOf(r._id), { avg: mean(r.sum, r.cnt), count: r.n, byPart: {} });
  for (const r of out?.parts ?? []) {
    const s = stats.get(idOf(r._id.person));
    if (s && r._id.part) s.byPart[r._id.part] = mean(r.sum, r.n);
  }
  return stats;
};

// ── what the artists and the heads read ─────────────────────────────────────

const dayOfDate = (d) => (d ? istDayKey(new Date(d)) : '');

/**
 * The panel's reviews of one person's reels, newest first — with each reviewer's full name and department (the user, 2026-12-09: the
 * artists see who reviewed), her own stars (her part's, else the overall), and the round / version each was of → { panel: [...] (the
 * newest [limit]), average (each reel's latest round, every review counted), total }.
 */
export const panelReviewsOf = async (employeeId, { limit = 100 } = {}) => {
  const me = idOf(employeeId);
  if (!isId(me)) return { panel: [], average: null, total: 0 };
  const mine = { status: 'done', 'review.artistIds': oid(me) };
  const [tasks, total, stars] = await Promise.all([
    ReelReviewTask.find(mine).sort({ 'review.at': -1 }).limit(limit).lean(),
    ReelReviewTask.countDocuments(mine),
    panelStarsOf([me]),
  ]);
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
      round: t.round ?? 1,
      version: t.version ?? null,
      reviewerName: t.reviewerName,
      reviewerDept: t.reviewerDept,
      overall: t.review.overall,
      stars: personStars(t.review, me),
      parts: (t.review.parts ?? []).filter((p) => idOf(p.employeeId) === me).map((p) => ({ part: p.part, stars: p.stars })),
      comment: t.review.comment ?? '',
      at: t.review.at,
    };
  });
  return { panel, average: stars.get(me)?.avg ?? null, total };
};

/**
 * Each person's panel stars over reviews given in [from, to] (both optional) — each reel's latest round in that time → Map(employee id →
 * { avg, count }) (the quality report's "Panel ★", services/workQuality.js; the artist's average).
 */
export const panelStarsOf = async (employeeIds, from = null, to = null) => {
  const ids = [...new Set(employeeIds.map(idOf).filter(isId))];
  const out = new Map();
  if (!ids.length) return out;
  const at = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
  const stats = await panelPeopleStats({
    base: { status: 'done', ...(from || to ? { 'review.at': at } : {}) },
    rest: { 'review.artistIds': { $in: ids.map(oid) } },
    ids,
  });
  for (const id of ids) {
    const s = stats.get(id);
    out.set(id, { avg: s?.avg ?? null, count: s?.count ?? 0 });
  }
  return out;
};
