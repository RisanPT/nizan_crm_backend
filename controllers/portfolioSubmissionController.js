// An ARTIST sends her finished video of a work to the Creative Director — the EDITED film and its RAW clips (sent first, in pieces:
// controllers/portfolioUploadController.js) — and the CD approves it into the gallery and Reels, or SENDS IT BACK to re-edit; a video
// already in Reels can be sent back too. A sent-back video is seen ONLY by its artists, locked, with why, till a new version is approved
// (user, 2026-12-10). Rules: utils/portfolioSubmission.js; notices: services/portfolioSubmission.js. Under /api/artist-portfolio.
import { randomUUID } from 'node:crypto';
import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import Employee from '../models/Employee.js';
import PortfolioItem from '../models/PortfolioItem.js';
import PortfolioUpload from '../models/PortfolioUpload.js';
import { canOpenPortfolio, isPortfolioArtist, isWorkArtist, mayManageGallery } from '../utils/portfolioAccess.js';
import { isPortfolioWork, myWorkDays } from '../utils/artistPortfolio.js';
import { PORTFOLIO_BOOKING_FIELDS } from '../services/artistPortfolio.js';
import { todayIst } from '../utils/istDate.js';
import { effectiveCredits } from '../utils/workParts.js';
import {
  MAX_RAW_CLIPS,
  SEND_BACK_REASONS,
  SUBMISSION_STATES,
  cleanSendBack,
  cameFromReels,
  cleanSubmission,
  isCreditedOn,
  lookView,
  mayUploadVersion,
  nextVersions,
  sentBackView,
  submissionCredits,
  uploadsRefusal,
  versionMatch,
  versionRefusal,
} from '../utils/portfolioSubmission.js';
import { addItemsToWork, itemView, workDayFor } from './artistGalleryController.js';
import { queueVideoThumbs } from '../services/videoThumbs.js';
import { cancelReelTasks, queueReelReviews } from '../services/reelReview.js';
import { notifyApproved, notifySentBack, notifySubmitted, uploaderCount } from '../services/portfolioSubmission.js';
import { tieOnReturn, untieOnLeave } from '../services/readyToPost.js';
import { DropboxProblem, dropboxEnabled, temporaryLink } from '../services/dropbox.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const bad = (res, message, status = 400) => {
  res.status(status);
  throw new Error(message);
};
export const SUBMISSIONS_PAGE_SIZE = 20;
const SUBMIT_WORK_FIELDS = `${PORTFOLIO_BOOKING_FIELDS} bookingItems.packageName`;
const baseName = (p) => String(p ?? '').split('/').pop() || '';
// a video added before versions has no version field at all: 1 or missing

/** The artist making the request → her employee id (403 for anyone else). */
const artistOnly = (req, res) => {
  if (!isPortfolioArtist(req.user)) bad(res, 'Only the artists send their videos to the Creative Director.', 403);
  return idOf(req.user.employeeId);
};

/** Her name as the team knows it (Employee), else the login's. */
const nameOf = async (me, user) => (await Employee.findById(me).select('name').lean())?.name ?? user?.name ?? '';

/**
 * The uploads [ids] of this request, checked (utils/portfolioSubmission.js uploadsRefusal) and claimed — once only: two sends at the same
 * moment, the second is told → { edited, raws, release } (release() frees them again when what they were for fails).
 */
const takeUploads = async (res, { req, value, bookingId, day }) => {
  const ids = [value.editedUploadId, ...value.rawUploadIds];
  const uploads = await PortfolioUpload.find({ _id: { $in: ids } }).lean();
  const refusal = uploadsRefusal({ uploads, editedId: value.editedUploadId, rawIds: value.rawUploadIds, userId: req.user._id, bookingId, day });
  if (refusal) bad(res, refusal.message, refusal.status);
  // this send's own mark: release() gives back only what THIS send took (never another send's, even in the same millisecond)
  const claim = randomUUID();
  const claimed = await PortfolioUpload.updateMany(
    { _id: { $in: ids }, userId: req.user._id, state: 'done', usedAt: null },
    { $set: { usedAt: new Date(), usedBy: claim } }
  );
  const release = () => PortfolioUpload.updateMany({ _id: { $in: ids }, usedBy: claim }, { $set: { usedAt: null, usedBy: '' } });
  if ((claimed.modifiedCount ?? 0) !== ids.length) {
    await release();
    bad(res, 'Those files were sent already.', 409);
  }
  const byId = new Map(uploads.map((u) => [idOf(u), u]));
  return { edited: byId.get(value.editedUploadId), raws: value.rawUploadIds.map((id) => byId.get(id)), release };
};
// name = its name in Dropbox; original = the name it had on her phone ("IMG_0101.MOV"), which the Creative Director sees
const rawEntries = (raws, byName, at = new Date()) =>
  raws.map((u) => ({ path: u.savedPath, name: baseName(u.savedPath) || u.fileName, original: u.fileName ?? '', size: u.size, at, byName }));
/** A raw clip's name as people see it: the camera's, else (sent before 2026-12-10) its Dropbox name. */
const rawName = (r) => r?.original || r?.name || '';

// @route POST /api/artist-portfolio/works/:bookingId/submit { day, editedUploadId, rawUploadIds[], title?, note? } — an artist sends a
// finished video of her work day to the Creative Director: her edited film and at least one raw clip, both sent first (in pieces). It
// goes on the work as 'submitted' (credited to the day's team, as the CD's own adds are) — out of the gallery till the CD approves it.
export const submitWork = asyncHandler(async (req, res) => {
  const me = artistOnly(req, res);
  const c = cleanSubmission(req.body);
  if (!c.ok) bad(res, c.message, c.status);
  if (!mongoose.isValidObjectId(req.params.bookingId)) bad(res, 'That work was not found.', 404);
  const work = await Booking.findById(req.params.bookingId).select(SUBMIT_WORK_FIELDS).lean();
  if (!work) bad(res, 'That work was not found.', 404);
  if (!isWorkArtist(work, me) || !isPortfolioWork(work)) bad(res, 'That is not one of your works.', 403);
  const day = String(req.body?.day ?? '').trim();
  if (!myWorkDays(work, me, { today: todayIst() }).includes(day)) bad(res, 'That day is not one of your days on this work (videos go in once the day has come).');
  const on = workDayFor(res, work, day);
  const { edited, raws, release } = await takeUploads(res, { req, value: c.value, bookingId: work._id, day });
  const byName = await nameOf(me, req.user);
  let added;
  let skipped;
  try {
    ({ added, skipped } = await addItemsToWork({
      work,
      on,
      entries: [{ item: { ...edited.media, mediaType: 'video' }, title: c.value.title }],
      user: req.user,
      origin: 'upload',
      dropboxPath: edited.savedPath ?? '',
      // the full look → the day's team, each with her part; one part → her alone (the user, 2026-12-16)
      credits: submissionCredits({ look: c.value.look, part: c.value.part, me }),
      submission: { by: { userId: req.user._id, employeeId: new mongoose.Types.ObjectId(me), name: byName }, note: c.value.note, raw: rawEntries(raws, byName), look: c.value.look },
    }));
  } catch (e) {
    await release();
    throw e;
  }
  if (!added.length) {
    await release();
    bad(res, skipped[0]?.reason ?? 'That video could not be added.', 409);
  }
  await PortfolioUpload.updateOne({ _id: edited._id }, { $set: { itemId: added[0]._id } });
  await notifySubmitted({ item: added[0], work, actor: req.user });
  res.status(201).json(itemView(added[0]));
});

// @route PUT /api/artist-portfolio/items/:id/version { editedUploadId, rawUploadIds[]?, title?, note? } — a NEW VERSION of one of her
// videos that was sent back to her (or still waits for the Creative Director): the edited film (raw clips optional — the earlier ones
// stay). The file now goes into its history; it waits for the CD again.
export const uploadVersion = asyncHandler(async (req, res) => {
  const me = artistOnly(req, res);
  const c = cleanSubmission(req.body, { newVersion: true });
  if (!c.ok) bad(res, c.message, c.status);
  if (!mongoose.isValidObjectId(req.params.id)) bad(res, 'That video was not found.', 404);
  const item = await PortfolioItem.findById(req.params.id).lean();
  if (!item || !isCreditedOn(item, me) || !['published', ...SUBMISSION_STATES].includes(item.status)) bad(res, 'That video was not found.', 404);
  if (!mayUploadVersion(item, me)) bad(res, versionRefusal(item), 409);
  // the clips sent before stay — never dropped to make room (the CD plays them by their place in the list: 2026-12-17)
  const room = MAX_RAW_CLIPS - (item.raw ?? []).length;
  if (c.value.rawUploadIds.length > room) bad(res, room > 0 ? `This video holds ${MAX_RAW_CLIPS} raw clips — add up to ${room} more.` : `This video holds ${MAX_RAW_CLIPS} raw clips already — send the new version without more.`);
  const { edited, raws, release } = await takeUploads(res, { req, value: c.value, bookingId: item.bookingId, day: item.workDay || '' });
  const byName = await nameOf(me, req.user);
  const now = new Date();
  let it;
  try {
    it = await PortfolioItem.findOneAndUpdate(
      { _id: item._id, status: item.status, version: versionMatch(item.version) },
      {
        $set: {
          link: edited.media.link,
          permalink: edited.media.link,
          fileUrl: edited.media.fileUrl,
          fileName: edited.media.fileName,
          dropboxPath: edited.savedPath ?? '',
          origin: 'upload',
          portfolioThumbUrl: '',
          thumbUrl: '',
          status: 'submitted',
          version: (item.version ?? 1) + 1,
          versions: nextVersions(item),
          submittedBy: { userId: req.user._id, employeeId: new mongoose.Types.ObjectId(me), name: byName },
          submittedAt: now,
          submitNote: c.value.note,
          raw: [...(item.raw ?? []), ...rawEntries(raws, byName, now)],
          ...(c.value.title ? { title: c.value.title } : {}),
        },
        // Marketing's answer (posted / not posting) was about the old file: it is in its history now
        $unset: { sentBack: 1, post: 1 },
      },
      { new: true },
    ).lean();
  } catch (e) {
    await release();
    throw e;
  }
  if (!it) {
    await release();
    bad(res, 'Someone changed this video just now. Look again.', 409);
  }
  await PortfolioUpload.updateOne({ _id: edited._id }, { $set: { itemId: it._id } });
  queueVideoThumbs([it]); // the new file's own picture
  await notifySubmitted({ item: it, actor: req.user });
  res.json(itemView(it));
});

// @route DELETE /api/artist-portfolio/items/:id/submission — she takes back a video she sent, before the Creative Director decides (a
// first version only — a sent-back one is the CD's to remove). Kept on record as removed.
export const withdrawSubmission = asyncHandler(async (req, res) => {
  const me = artistOnly(req, res);
  if (!mongoose.isValidObjectId(req.params.id)) bad(res, 'That video was not found.', 404);
  const it = await PortfolioItem.findOneAndUpdate(
    // still on it: the Creative Director may have taken her off the credits (2026-12-17)
    { _id: req.params.id, status: 'submitted', version: versionMatch(1), 'submittedBy.employeeId': new mongoose.Types.ObjectId(me), artistIds: new mongoose.Types.ObjectId(me) },
    { $set: { status: 'removed', removedAt: new Date(), removedByName: req.user?.name ?? '' } },
    { new: true },
  ).lean();
  if (!it) bad(res, 'Only a video you sent, still waiting for the Creative Director, can be taken back.', 409);
  res.json({ id: idOf(it), status: it.status });
});

/** May [user] open what was sent with [item] (its raw clips, its earlier files)? The Creative Director / admin, and its own artists. */
export const mayOpenSubmission = (user, item) => mayManageGallery(user) || (canOpenPortfolio(user) && isCreditedOn(item, user?.employeeId));

// @route GET /api/artist-portfolio/items/:id/raw/:n — one raw clip sent with a video (n = its place): a 4-hour Dropbox link to play it
// → { name, size, url }. The Creative Director (admin) and the video's own artists only.
export const getRawClip = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) bad(res, 'That video was not found.', 404);
  const it = await PortfolioItem.findOne({ _id: req.params.id, status: { $in: ['published', 'rejected', ...SUBMISSION_STATES] } }).lean();
  if (!it || !mayOpenSubmission(req.user, it)) bad(res, 'That video was not found.', 404);
  const n = Number.parseInt(req.params.n, 10);
  const clip = Number.isInteger(n) && n >= 0 ? (it.raw ?? [])[n] : null;
  if (!clip?.path) bad(res, 'That raw clip was not found.', 404);
  if (!dropboxEnabled()) bad(res, 'Dropbox is not connected on this server yet.', 409);
  let url = '';
  try {
    url = await temporaryLink(clip.path);
  } catch (e) {
    if (e instanceof DropboxProblem) bad(res, e.message, 502);
    throw e;
  }
  if (!url) bad(res, 'Dropbox could not open that clip (moved or deleted?).', 404);
  res.json({ name: rawName(clip), size: clip.size ?? 0, url });
});

// ── the Creative Director ───────────────────────────────────────────────────

const cdOnly = (req, res) => {
  if (!mayManageGallery(req.user)) bad(res, 'Only the Creative Director or admin can approve or send back videos.', 403);
};

/** One video in the Creative Director's list: the work, who is on it (and her part), what she wrote, the raw clips, its history. */
const submissionView = (it, { works, names, viewer }) => {
  const w = works.get(idOf(it.bookingId)) ?? {};
  return {
    ...itemView(it),
    work: { bookingNumber: String(w.bookingNumber ?? ''), client: w.customerName ?? '', day: it.workDay ?? '' },
    people: effectiveCredits(it)
      .filter((c) => names.has(c.employeeId))
      .map((c) => ({ id: c.employeeId, name: names.get(c.employeeId), part: c.part })),
    submittedBy: it.submittedBy?.name ?? '',
    submittedAt: it.submittedAt ?? null,
    // the full look (the day's team) or one part (her alone)
    ...lookView(it),
    note: it.submitNote ?? '',
    raw: (it.raw ?? []).map((r, n) => ({ n, name: rawName(r), saved: r.name ?? '', size: r.size ?? 0, at: r.at ?? null })),
    versions: (it.versions ?? []).map((v, n) => ({ n, version: v.version ?? 1, fileName: v.fileName ?? '', picture: v.portfolioThumbUrl ?? '', at: v.at ?? null, byName: v.byName ?? '', sentBack: sentBackView(v.sentBack) })),
    approvedByName: it.approvedByName ?? '',
    // sent back from Reels: she may put it back as it was (reviewItem put_back)
    canPutBack: cameFromReels(it),
    // the Creative Director's own work: someone else decides
    mine: isCreditedOn(it, viewer?.employeeId),
  };
};

// @route GET /api/artist-portfolio/manage/submissions?state=submitted|returned&page= — the videos artists sent, waiting for the Creative
// Director (the oldest first: first come, first seen), or the ones sent back and waiting for the artist (the newest first) — with how
// many of each.
export const getSubmissions = asyncHandler(async (req, res) => {
  cdOnly(req, res);
  const state = String(req.query.state ?? 'submitted').trim();
  if (!SUBMISSION_STATES.includes(state)) bad(res, 'Choose waiting or sent back.');
  const page = Math.max(1, Math.min(200, Number.parseInt(String(req.query.page ?? '1'), 10) || 1));
  const sort = state === 'submitted' ? { submittedAt: 1, _id: 1 } : { 'sentBack.at': -1, _id: -1 };
  const [items, submitted, returned] = await Promise.all([
    PortfolioItem.find({ status: state }).sort(sort).skip((page - 1) * SUBMISSIONS_PAGE_SIZE).limit(SUBMISSIONS_PAGE_SIZE + 1).lean(),
    PortfolioItem.countDocuments({ status: 'submitted' }),
    PortfolioItem.countDocuments({ status: 'returned' }),
  ]);
  const list = items.slice(0, SUBMISSIONS_PAGE_SIZE);
  const [works, people] = await Promise.all([
    Booking.find({ _id: { $in: [...new Set(list.map((i) => idOf(i.bookingId)))] } }).select('bookingNumber customerName').lean(),
    Employee.find({ _id: { $in: [...new Set(list.flatMap((i) => (i.artistIds ?? []).map(idOf)))] } }).select('name').lean(),
  ]);
  const ctx = { works: new Map(works.map((w) => [idOf(w), w])), names: new Map(people.map((e) => [idOf(e), e.name ?? ''])), viewer: req.user };
  res.json({
    state,
    page,
    hasMore: items.length > SUBMISSIONS_PAGE_SIZE,
    counts: { submitted, returned },
    reasons: SEND_BACK_REASONS,
    items: list.map((it) => submissionView(it, ctx)),
  });
});

// @route PUT /api/artist-portfolio/manage/items/:id/review { action: 'approve' | 'send_back' | 'put_back', version?, kind?, reasons?,
// note? } — the Creative Director decides on a video: APPROVE one an artist sent (into the gallery and Reels, at the top), SEND BACK one
// waiting or already in Reels (locked for its artists, with why), or PUT BACK one she sent back from Reels (as it was — 2026-12-17).
// [version] = the one the CD looked at: a newer one came in → 409. Never on one's own work.
export const reviewItem = asyncHandler(async (req, res) => {
  cdOnly(req, res);
  const action = String(req.body?.action ?? '').trim();
  if (!['approve', 'send_back', 'put_back'].includes(action)) bad(res, 'Choose Approve or Send back.');
  if (!mongoose.isValidObjectId(req.params.id)) bad(res, 'That video was not found.', 404);
  const item = await PortfolioItem.findById(req.params.id).lean();
  if (!item || !['published', ...SUBMISSION_STATES].includes(item.status)) bad(res, 'That video was not found (an Instagram post cannot be sent back).', 404);
  if (isCreditedOn(item, req.user?.employeeId)) bad(res, 'This is your own work — admin or another Creative Director decides on it.', 403);
  const seen = req.body?.version == null ? null : Number(req.body.version);
  if (seen != null && seen !== (item.version ?? 1)) bad(res, 'A new version just came in. Look again.', 409);
  const now = new Date();
  const byName = req.user?.name ?? '';
  const where = { _id: item._id, status: item.status, version: versionMatch(item.version) };
  let it;
  if (action === 'approve') {
    if (item.status !== 'submitted') bad(res, item.status === 'published' ? 'That video is in Reels already.' : 'It was sent back — wait for the new version.', 409);
    try {
      it = await PortfolioItem.findOneAndUpdate(where, { $set: { status: 'published', liveAt: now, approvedAt: now, approvedByName: byName }, $unset: { sentBack: 1 } }, { new: true }).lean();
    } catch (e) {
      if (e?.code === 11000) bad(res, 'The same file is in this work\'s gallery already.', 409);
      throw e;
    }
    if (!it) bad(res, 'Someone changed this video just now. Look again.', 409);
    // to the review panel when the Creative Director has Auto-send on — a new version as a new round (its old reviews stay)
    queueReelReviews([it], { by: req.user?._id ?? null, again: (it.version ?? 1) > 1 });
    await notifyApproved({ item: it, actor: req.user });
  } else if (action === 'put_back') {
    // a send-back by mistake: back in Reels as it was (its day in the feed kept — `liveAt` stays); the panel is not asked again
    if (!cameFromReels(item)) bad(res, item.status === 'returned' ? 'Only a video that was in Reels can be put back — this one waits for its new version.' : 'It is not sent back.', 409);
    it = await PortfolioItem.findOneAndUpdate(where, { $set: { status: 'published' }, $unset: { sentBack: 1 } }, { new: true }).lean();
    if (!it) bad(res, 'Someone changed this video just now. Look again.', 409);
    await tieOnReturn(it); // posted on Instagram before: the post is the video's again
  } else {
    if (item.status === 'returned') bad(res, 'It is with the artist already.', 409);
    if (item.mediaType !== 'video') bad(res, 'Only videos go back to the artist.');
    const sb = cleanSendBack(req.body);
    if (!sb.ok) bad(res, sb.message, sb.status);
    // somebody must be able to send its new version — else it stays out of Reels for good (2026-12-17)
    if (!(await uploaderCount(item))) bad(res, 'Nobody on this video has an artist login to send a new version, so it would stay out of Reels for good. Fix its credits first, or reject it for training.', 409);
    const sentBack = { ...sb.value, at: now, by: req.user?._id ?? null, byName, fromStatus: item.status };
    it = await PortfolioItem.findOneAndUpdate(where, { $set: { status: 'returned', sentBack } }, { new: true }).lean();
    if (!it) bad(res, 'Someone changed this video just now. Look again.', 409);
    await cancelReelTasks(it._id, 'sent back to the artist').catch(() => {}); // its open panel reviews stop
    await untieOnLeave(item); // posted on Instagram: that post shows in the gallery while the video is with its artist
    await notifySentBack({ item: it, actor: req.user });
  }
  res.json(itemView(it));
});
