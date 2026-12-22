import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import ArtistStory from '../models/ArtistStory.js';
import StoryHighlight from '../models/StoryHighlight.js';
import Employee from '../models/Employee.js';
import User from '../models/User.js';
import ArtistPhoto from '../models/ArtistPhoto.js';
import PortfolioUpload from '../models/PortfolioUpload.js';
import { canOpenPortfolio, isGalleryViewer, isPortfolioArtist, mayManageGallery } from '../utils/portfolioAccess.js';
import { canEnterCreative } from './contentController.js';
import { viewerStillIn } from './marketingMediaController.js';
import { notify, NOTIFICATION_TYPES } from '../utils/notify.js';
import { MAX_OPEN_UPLOADS, UPLOAD_TTL_MS, uploadView } from '../utils/portfolioUpload.js';
import { todayIst } from '../utils/istDate.js';
import {
  MAX_HIGHLIGHTS, MAX_HIGHLIGHT_STORIES, MAX_STORIES_PER_DAY, MAX_STORY_VIEWS, STORY_MS, STORY_REMOVE_REASONS, UPLOAD_KEEP_MS, cleanCaption,
  cleanHighlightTitle, cleanLibraryQuery, cleanProfileUpload, cleanRemoval, cleanStoryUpload, isOwnProfilePhoto, newPhotoToken, profilePhotoPath, profilePhotoTokenOf, removedNotice,
  storyPath, verifyStoryFileToken,
} from '../utils/storyRules.js';
import { DropboxProblem, dropboxRoot, startUploadSession } from '../services/dropbox.js';
import { deleteKeptPhoto, dropboxPhotoLink, profilePhotoName, saveProfilePhotoFile } from '../services/profilePhotos.js';
import { photoTypeOf } from '../middleware/portfolioPhotoUpload.js';
import {
  deleteDropboxFile, fileSecret, forgetProfilePhoto, mediaReady, profilePhotoBytes, sendStoryFile, storyLinker,
} from '../services/storyMedia.js';
import {
  artistStories, deleteStoryFiles, highlightCards, highlightStories, posterSoon, pullFromHighlights, storyArchive, storyLibrary, storyRings,
  storyView, sweepStoriesSoon,
} from '../services/artistStories.js';

// /api/artist-portfolio/stories…, /highlights…, /me/photo… — the artists' STORIES, their Highlights and their own profile photo
// (utils/storyRules.js; the user, 2026-12-11). Who:
//   - sees the stories: whoever sees the gallery (the artists, the reviewers, Marketing and the Creative Director; leadership view only);
//   - posts a story, keeps Highlights, sets her photo: an artist / assistant (her own only);
//   - takes a story down (she is told why): the Creative Director, admin and management — never their own (they delete it);
//   - the Stories tab of the Artist Gallery — every story ever posted, kept for good — and deleting one from it once its 24 hours are
//     over: the Creative Director, admin and management only.
// The files are kept in the company Dropbox (services/storyMedia.js): sent in pieces through /uploads/:id (as the raw videos), opened
// at addresses made for each viewer (/story-file/:token) or, for a profile photo, at its own address (/photos/:token).

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const oid = (v) => new mongoose.Types.ObjectId(idOf(v));
const bad = (res, message, status = 400) => {
  res.status(status);
  throw new Error(message);
};
const NO_STORIES = 'The stories are for the artists, the reviewers, Marketing and leadership.';
const NOT_SET_UP = 'Dropbox is not connected on this server yet, so stories and photos cannot be sent. Ask IT to connect it.';
const myEmp = (req) => (isPortfolioArtist(req.user) ? idOf(req.user.employeeId) : '');

const seesStories = async (req, res) => {
  if (!canOpenPortfolio(req.user) && !isGalleryViewer(req.user) && !(await canEnterCreative(req.user))) bad(res, NO_STORIES, 403);
};
const artistOnly = (req, res, why = 'Only the artists and assistants post stories.') => {
  if (!isPortfolioArtist(req.user)) bad(res, why, 403);
  return idOf(req.user.employeeId);
};
const validId = (res, id, what = 'That story') => {
  if (!mongoose.isValidObjectId(id)) bad(res, `${what} was not found.`, 404);
};
const uploadReady = (res) => {
  if (!mediaReady()) bad(res, NOT_SET_UP, 409);
};
const hhmmss = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(11, 19).replace(/:/g, '');
/** Dropbox's trouble, said plainly with its own status. */
const dropboxFailed = (res, e) => {
  if (e instanceof DropboxProblem) bad(res, e.message, e.status === 429 ? 429 : e.status === 410 ? 410 : 502);
  throw e;
};

/** A Dropbox upload of ONE file to [path], sent in pieces through /uploads/:id (controllers/portfolioUploadController.js). */
const openUpload = async (res, { user, kind, mediaType, fileName, size, path, storyId = null }) => {
  const open = await PortfolioUpload.countDocuments({ userId: user._id, state: 'open', updatedAt: { $gt: new Date(Date.now() - 6 * 3600e3) } });
  if (open >= MAX_OPEN_UPLOADS) bad(res, `You have ${open} files going already. Let them finish (or cancel one) first.`, 429);
  let sessionId;
  try {
    sessionId = await startUploadSession();
  } catch (e) {
    dropboxFailed(res, e);
  }
  return PortfolioUpload.create({
    userId: user._id, kind, fileName, mediaType: mediaType === 'video' ? 'video' : 'image', size, sessionId, path, storyId, expiresAt: new Date(Date.now() + UPLOAD_TTL_MS),
  });
};

// ── the stories ─────────────────────────────────────────────────────────────

// @route GET /api/artist-portfolio/stories — the rings: every artist with a story now, hers first → { rings, me, canPost, canRemove, reasons }
export const getStories = asyncHandler(async (req, res) => {
  await seesStories(req, res);
  sweepStoriesSoon();
  const mineId = myEmp(req);
  const [rings, me] = await Promise.all([
    storyRings({ me: idOf(req.user._id), myEmployeeId: mineId, link: storyLinker(req) }),
    mineId ? Employee.findById(mineId).select('name profileImage').lean() : null,
  ]);
  res.json({
    rings,
    // her own circle ("Your story") even with no story up
    me: me ? { employeeId: mineId, name: me.name ?? '', photo: me.profileImage ?? '' } : null,
    canPost: isPortfolioArtist(req.user) && mediaReady(),
    canRemove: mayManageGallery(req.user),
    reasons: STORY_REMOVE_REASONS,
  });
});

// @route GET /api/artist-portfolio/people/:employeeId/stories — one artist's stories now and her Highlights (her Portfolio)
export const getArtistStories = asyncHandler(async (req, res) => {
  await seesStories(req, res);
  validId(res, req.params.employeeId, 'That artist');
  const mine = myEmp(req) === req.params.employeeId;
  // an artist's page only — not any staff member's name and photo by id (audit 2026-12-17)
  if (!mine && !(await User.exists({ employeeId: req.params.employeeId, role: /^artist$/i }))) bad(res, 'That artist was not found.', 404);
  const out = await artistStories({ employeeId: req.params.employeeId, me: idOf(req.user._id), mine, link: storyLinker(req) });
  if (!out) bad(res, 'That artist was not found.', 404);
  res.json({ ...out, mine, canRemove: mayManageGallery(req.user) && !mine });
});

// @route POST /api/artist-portfolio/stories/upload { fileName, size, caption } — her story's file goes to Dropbox in pieces (PUT
// /uploads/:id, then POST /uploads/:id/finish — the story is up when it is in) → { id, chunkBytes, offset: 0, …, storyId }
export const startStoryUpload = asyncHandler(async (req, res) => {
  const employeeId = artistOnly(req, res);
  uploadReady(res);
  const c = cleanStoryUpload(req.body);
  if (!c.ok) bad(res, c.message);
  const cap = cleanCaption(req.body?.caption);
  if (!cap.ok) bad(res, cap.message);
  const now = Date.now();
  const [today, open] = await Promise.all([
    ArtistStory.countDocuments({ employeeId: oid(employeeId), source: 'own', createdAt: { $gte: new Date(now - STORY_MS) } }),
    ArtistStory.countDocuments({ employeeId: oid(employeeId), status: 'uploading', createdAt: { $gte: new Date(now - UPLOAD_KEEP_MS) } }),
  ]);
  if (today >= MAX_STORIES_PER_DAY) bad(res, `That is ${MAX_STORIES_PER_DAY} stories in a day — post more tomorrow.`, 429);
  if (open >= 3) bad(res, 'Finish the stories you are sending first.', 429);
  const who = (await Employee.findById(employeeId).select('name').lean())?.name ?? req.user.name;
  const day = todayIst();
  const path = storyPath({ root: dropboxRoot(), day, who, stamp: hhmmss(), ext: c.value.ext });
  const story = new ArtistStory({
    employeeId: oid(employeeId), source: 'own', status: 'uploading', mediaType: c.value.mediaType, caption: cap.value, fileName: path.split('/').pop(), postedBy: req.user._id,
  });
  const up = await openUpload(res, { user: req.user, kind: 'story', mediaType: c.value.mediaType, fileName: story.fileName, size: c.value.size, path, storyId: story._id });
  await story.save();
  res.status(201).json({ ...uploadView(up), storyId: idOf(story) });
});

/**
 * The last piece of a story / profile photo is in Dropbox ([saved]: { name, path, size }) — called by POST /uploads/:id/finish
 * (controllers/portfolioUploadController.js finishUpload) for the upload [up]. A story goes up (24 hours); a photo is hers everywhere.
 */
export const finishStoryUpload = async (req, res, up, saved) => {
  if (up.kind === 'profile') return finishProfilePhoto(req, res, up, saved);
  const now = new Date();
  const done = await ArtistStory.findOneAndUpdate(
    { _id: up.storyId, status: 'uploading' },
    { $set: { status: 'active', path: saved.path, fileName: saved.name || up.fileName, bytes: saved.size, postedAt: now, expiresAt: new Date(now.getTime() + STORY_MS) } },
    { new: true },
  ).lean();
  await PortfolioUpload.updateOne({ _id: up._id }, { $set: { state: done ? 'done' : 'failed', savedPath: saved.path } });
  if (!done) {
    await deleteDropboxFile(saved.path); // she deleted it while it was being sent
    bad(res, 'That story was deleted while it was being sent.', 410);
  }
  posterSoon(done); // a video's picture, in the background
  res.status(201).json({ kind: 'story', story: storyView(done, { me: idOf(req.user._id), mine: true, now, link: storyLinker(req) }) });
};

// @route DELETE /api/artist-portfolio/stories/:id — hers: gone (her photo / video, its file too)
export const deleteStory = asyncHandler(async (req, res) => {
  const employeeId = artistOnly(req, res);
  validId(res, req.params.id);
  const s = await ArtistStory.findOne({ _id: req.params.id, employeeId: oid(employeeId), source: { $ne: 'work' } }).lean();
  if (!s || s.status === 'removed') bad(res, 'That story was not found.', 404);
  await pullFromHighlights([s._id]);
  if (s.status === 'uploading' || (await deleteStoryFiles(s))) {
    await ArtistStory.deleteOne({ _id: s._id });
  } else {
    // Dropbox did not answer: hidden now, its files removed by the clean-up
    await ArtistStory.updateOne({ _id: s._id }, { $set: { status: 'removed', removed: { by: req.user._id, byName: req.user.name ?? '', self: true, at: new Date() } } });
  }
  res.json({ ok: true });
});

// @route POST /api/artist-portfolio/stories/:id/seen — the viewer saw it (her own views are not counted)
export const markStorySeen = asyncHandler(async (req, res) => {
  await seesStories(req, res);
  validId(res, req.params.id);
  const me = myEmp(req);
  await ArtistStory.updateOne(
    {
      _id: req.params.id,
      status: 'active',
      source: { $ne: 'work' },
      ...(me ? { employeeId: { $ne: oid(me) } } : {}),
      'views.userId': { $ne: req.user._id },
      viewCount: { $lt: MAX_STORY_VIEWS },
    },
    { $push: { views: { userId: req.user._id, at: new Date() } }, $inc: { viewCount: 1 } },
  );
  res.status(204).end();
});

// @route GET /api/artist-portfolio/stories/:id/viewers — who saw her story (hers only) → { count, viewers: [{ name, photo, at }] }
export const getStoryViewers = asyncHandler(async (req, res) => {
  const employeeId = artistOnly(req, res);
  validId(res, req.params.id);
  const s = await ArtistStory.findOne({ _id: req.params.id, employeeId: oid(employeeId), status: 'active', source: { $ne: 'work' } }).select('views viewCount').lean();
  if (!s) bad(res, 'That story was not found.', 404);
  const views = [...(s.views ?? [])].sort((a, b) => new Date(b.at) - new Date(a.at));
  const users = await User.find({ _id: { $in: views.map((v) => v.userId) } }).select('name employeeId').lean();
  const userBy = new Map(users.map((u) => [idOf(u), u]));
  const emps = await Employee.find({ _id: { $in: users.map((u) => u.employeeId).filter(Boolean) } }).select('name profileImage').lean();
  const empBy = new Map(emps.map((e) => [idOf(e), e]));
  res.json({
    count: s.viewCount ?? views.length,
    viewers: views.map((v) => {
      const u = userBy.get(idOf(v.userId));
      const e = u?.employeeId ? empBy.get(idOf(u.employeeId)) : null;
      return { name: e?.name || u?.name || 'Someone', photo: e?.profileImage ?? '', at: v.at };
    }),
  });
});

// @route PUT /api/artist-portfolio/stories/:id/remove { reason, note } — the Creative Director / admin takes a story down; she is told why
export const removeStory = asyncHandler(async (req, res) => {
  if (!mayManageGallery(req.user)) bad(res, 'Only the Creative Director or admin can take a story down.', 403);
  validId(res, req.params.id);
  const r = cleanRemoval(req.body);
  if (!r.ok) bad(res, r.message);
  const s = await ArtistStory.findOne({ _id: req.params.id, status: 'active', source: { $ne: 'work' } }).lean();
  if (!s) bad(res, 'That story was not found.', 404);
  if (idOf(s.employeeId) === idOf(req.user.employeeId)) bad(res, 'That is your own story — delete it instead.', 403);
  const done = await ArtistStory.updateOne(
    { _id: s._id, status: 'active' },
    { $set: { status: 'removed', removed: { by: req.user._id, byName: req.user.name ?? '', self: false, reason: r.value.reason, label: r.value.label, note: r.value.note, at: new Date() } } },
  );
  if (!done.modifiedCount) bad(res, 'Someone changed this story just now.', 409);
  await pullFromHighlights([s._id]);
  if (s.source === 'own' && (await deleteStoryFiles(s))) {
    await ArtistStory.updateOne({ _id: s._id }, { $set: { fileGone: true } });
  }
  try {
    const recipients = (await User.find({ employeeId: s.employeeId, active: { $ne: false } }).select('_id').lean()).map((u) => u._id);
    const n = removedNotice({ byName: req.user.name ?? '', label: r.value.label, note: r.value.note });
    await notify({ recipients, type: NOTIFICATION_TYPES.STORY_REMOVED, title: n.title, body: n.message, link: '/portfolio', createdBy: req.user._id, excludeUserId: req.user._id });
  } catch (err) {
    console.error('[stories] taken-down notice failed:', err?.message ?? err);
  }
  res.json({ ok: true });
});

// @route GET /api/artist-portfolio/manage/stories?artist=&month=YYYY-MM&type=photo|video&page= — the Creative Director's Stories tab:
// every story the artists posted (up now or past its 24 hours), newest first → { stories, total, page, hasMore, artists, months, reasons }
export const getStoryLibrary = asyncHandler(async (req, res) => {
  if (!mayManageGallery(req.user)) bad(res, 'The Stories tab is for the Creative Director and admin.', 403);
  sweepStoriesSoon();
  const out = await storyLibrary({ q: cleanLibraryQuery(req.query), link: storyLinker(req) });
  res.json({ ...out, me: myEmp(req), reasons: STORY_REMOVE_REASONS });
});

// @route DELETE /api/artist-portfolio/manage/stories/:id — the Creative Director deletes a story from the Stories tab (its file in
// Dropbox too, and from her Highlights). One still up for its 24 hours is taken down instead (she is told why).
export const deleteLibraryStory = asyncHandler(async (req, res) => {
  if (!mayManageGallery(req.user)) bad(res, 'Only the Creative Director or admin can delete a story here.', 403);
  validId(res, req.params.id);
  const s = await ArtistStory.findOne({ _id: req.params.id, status: 'active', source: 'own' }).lean();
  if (!s) bad(res, 'That story was not found.', 404);
  if (s.expiresAt && new Date(s.expiresAt) > new Date() && idOf(s.employeeId) !== idOf(req.user.employeeId)) {
    bad(res, 'It is still up for its 24 hours — take it down instead (she is told why).', 409);
  }
  const done = await ArtistStory.updateOne(
    { _id: s._id, status: 'active' },
    { $set: { status: 'removed', removed: { by: req.user._id, byName: req.user.name ?? '', self: idOf(s.employeeId) === idOf(req.user.employeeId), reason: 'deleted', label: 'Deleted from the Stories tab', at: new Date() } } },
  );
  if (!done.modifiedCount) bad(res, 'Someone changed this story just now.', 409);
  await pullFromHighlights([s._id]);
  // its files out of Dropbox now — or by the clean-up when Dropbox does not answer (the record stays, removed, until then)
  if (await deleteStoryFiles(s)) await ArtistStory.deleteOne({ _id: s._id });
  res.json({ ok: true });
});

// @route GET /api/artist-portfolio/stories/archive — her stories (the newest 100), to put in a Highlight
export const getStoryArchive = asyncHandler(async (req, res) => {
  const employeeId = artistOnly(req, res);
  res.json({ stories: await storyArchive({ employeeId, link: storyLinker(req) }) });
});

// ── her Highlights ──────────────────────────────────────────────────────────

/** [ids] → her stories that may go in a Highlight (hers, up — not taken down — and their file still kept). */
const herStories = async (res, employeeId, ids) => {
  const list = [...new Set((Array.isArray(ids) ? ids : []).map(idOf))];
  if (list.some((id) => !mongoose.isValidObjectId(id))) bad(res, 'Choose your stories.');
  if (!list.length) return [];
  const found = await ArtistStory.find({ _id: { $in: list.map(oid) }, employeeId: oid(employeeId), status: 'active', fileGone: { $ne: true }, source: { $ne: 'work' } }).select('_id').lean();
  if (found.length !== list.length) bad(res, 'Some of those stories are no longer there — open the Highlight again.', 409);
  return list;
};

const myHighlight = async (req, res) => {
  const employeeId = artistOnly(req, res);
  validId(res, req.params.id, 'That Highlight');
  const h = await StoryHighlight.findOne({ _id: req.params.id, employeeId: oid(employeeId) });
  if (!h) bad(res, 'That Highlight was not found.', 404);
  return { employeeId, h };
};

// @route POST /api/artist-portfolio/highlights { title, storyIds } — a new Highlight of her stories → { id, title, cover, count }
export const createHighlight = asyncHandler(async (req, res) => {
  const employeeId = artistOnly(req, res);
  const t = cleanHighlightTitle(req.body?.title);
  if (!t.ok) bad(res, t.message);
  const ids = await herStories(res, employeeId, req.body?.storyIds);
  if (!ids.length) bad(res, 'Choose at least one story.');
  if (ids.length > MAX_HIGHLIGHT_STORIES) bad(res, `A Highlight holds at most ${MAX_HIGHLIGHT_STORIES} stories.`);
  if ((await StoryHighlight.countDocuments({ employeeId: oid(employeeId) })) >= MAX_HIGHLIGHTS) bad(res, `You have ${MAX_HIGHLIGHTS} Highlights — remove one first.`, 409);
  const h = await StoryHighlight.create({ employeeId: oid(employeeId), title: t.value, storyIds: ids.map(oid) });
  res.status(201).json((await highlightCards([h.toObject()], { link: storyLinker(req) }))[0]);
});

// @route PUT /api/artist-portfolio/highlights/:id { title?, add?, remove?, cover? } → { id, title, cover, count }
export const updateHighlight = asyncHandler(async (req, res) => {
  const { employeeId, h } = await myHighlight(req, res);
  if (req.body?.title !== undefined) {
    const t = cleanHighlightTitle(req.body.title);
    if (!t.ok) bad(res, t.message);
    h.title = t.value;
  }
  const add = await herStories(res, employeeId, req.body?.add);
  const drop = new Set((Array.isArray(req.body?.remove) ? req.body.remove : []).map(idOf));
  const next = [...h.storyIds.map(idOf).filter((id) => !drop.has(id))];
  for (const id of add) if (!next.includes(id)) next.push(id);
  if (next.length > MAX_HIGHLIGHT_STORIES) bad(res, `A Highlight holds at most ${MAX_HIGHLIGHT_STORIES} stories.`);
  h.storyIds = next.map(oid);
  if (req.body?.cover !== undefined) {
    if (!next.includes(idOf(req.body.cover))) bad(res, 'The cover must be one of its stories.');
    h.coverStoryId = oid(req.body.cover);
  }
  await h.save();
  res.json((await highlightCards([h.toObject()], { link: storyLinker(req) }))[0]);
});

// @route DELETE /api/artist-portfolio/highlights/:id — the Highlight goes (its stories leave her Portfolio; old ones are cleaned up)
export const deleteHighlight = asyncHandler(async (req, res) => {
  const { h } = await myHighlight(req, res);
  await StoryHighlight.deleteOne({ _id: h._id });
  res.json({ ok: true });
});

// @route GET /api/artist-portfolio/highlights/:id — a Highlight's stories (whoever sees the stories) → { id, title, employeeId, name, photo, stories }
export const getHighlight = asyncHandler(async (req, res) => {
  await seesStories(req, res);
  validId(res, req.params.id, 'That Highlight');
  const h = await StoryHighlight.findById(req.params.id).lean();
  if (!h) bad(res, 'That Highlight was not found.', 404);
  const emp = await Employee.findById(h.employeeId).select('name profileImage').lean();
  const mine = myEmp(req) === idOf(h.employeeId);
  res.json({
    id: idOf(h),
    title: h.title,
    employeeId: idOf(h.employeeId),
    name: emp?.name ?? '',
    photo: emp?.profileImage ?? '',
    mine,
    stories: await highlightStories(h, { me: idOf(req.user._id), mine, link: storyLinker(req) }),
  });
});

// ── her profile photo ───────────────────────────────────────────────────────

// @route POST /api/artist-portfolio/me/photo (multipart, field `photo`: JPEG / PNG / WebP) — her new profile photo, kept in Cloudinary
// (services/profilePhotos.js; the user, 2026-12-21) → { photo, photoMine: true }: it is her photo everywhere in the app
export const setProfilePhoto = asyncHandler(async (req, res) => {
  const employeeId = artistOnly(req, res, 'Only the artists and assistants set their own photo here — HR sets everyone else\'s.');
  const file = req.file;
  if (!file?.buffer?.length) bad(res, 'Choose a photo first.');
  // what it really is comes from its bytes, never from its name or the type the phone claims
  if (!['jpg', 'png', 'webp'].includes(photoTypeOf(file.buffer))) bad(res, 'Choose a photo (JPEG, PNG or WebP).', 415);
  const emp = await Employee.findById(employeeId).select('_id').lean();
  if (!emp) bad(res, 'Your profile was not found.', 404);
  let kept;
  try {
    kept = await saveProfilePhotoFile(file.buffer, { name: profilePhotoName(employeeId) });
  } catch (err) {
    console.error('[profile photo] Cloudinary:', err?.message ?? err);
    bad(res, 'The photo could not be saved just now — try again.', 502);
  }
  res.status(201).json(await keepAsHers(req, emp._id, { ...kept, bytes: file.buffer.length }));
});

// @route POST /api/artist-portfolio/me/photo/upload { fileName, size } — an OLDER app's way: the photo goes to Dropbox in pieces (PUT
// /uploads/:id, then POST /uploads/:id/finish → { photo }); on finishing it is copied into Cloudinary and its Dropbox file removed
export const startProfilePhoto = asyncHandler(async (req, res) => {
  const employeeId = artistOnly(req, res, 'Only the artists and assistants set their own photo here — HR sets everyone else\'s.');
  uploadReady(res);
  const c = cleanProfileUpload(req.body);
  if (!c.ok) bad(res, c.message);
  const who = (await Employee.findById(employeeId).select('name').lean())?.name ?? req.user.name;
  const path = profilePhotoPath({ root: dropboxRoot(), day: todayIst(), who, stamp: hhmmss(), ext: c.value.ext });
  const up = await openUpload(res, { user: req.user, kind: 'profile', mediaType: 'photo', fileName: path.split('/').pop(), size: c.value.size, path });
  res.status(201).json(uploadView(up));
});

/** Her photo she set before (and any older ones) are let go: their files are removed now, or by the clean-up. */
const letGoOf = async (employeeId, keepToken = '') => {
  const old = await ArtistPhoto.find({ employeeId: oid(employeeId), current: true, ...(keepToken ? { token: { $ne: keepToken } } : {}) }).lean();
  if (!old.length) return;
  await ArtistPhoto.updateMany({ _id: { $in: old.map((p) => p._id) } }, { $set: { current: false } });
  for (const p of old) {
    forgetProfilePhoto(p.token);
    if (await deleteKeptPhoto(p)) await ArtistPhoto.deleteOne({ _id: p._id, current: false });
  }
};

/** The photo kept in Cloudinary becomes hers everywhere in the app; the one she had before is let go → { photo, photoMine }. */
const keepAsHers = async (req, employeeId, { url, publicId, bytes }) => {
  const token = newPhotoToken();
  await ArtistPhoto.create({ employeeId, token, cloudinaryId: publicId, url, bytes, setBy: req.user._id });
  await Employee.updateOne({ _id: employeeId }, { $set: { profileImage: url } });
  await letGoOf(employeeId, token);
  return { kind: 'profile', photo: url, photoMine: true };
};

/** An older app's photo has reached Dropbox: it is copied into Cloudinary, and its Dropbox file removed → { photo }. */
const finishProfilePhoto = async (req, res, up, saved) => {
  const employeeId = idOf(req.user.employeeId);
  const emp = employeeId ? await Employee.findById(employeeId).select('_id').lean() : null;
  const failed = async (message, status) => {
    await PortfolioUpload.updateOne({ _id: up._id }, { $set: { state: 'failed', savedPath: saved.path } });
    await deleteDropboxFile(saved.path);
    bad(res, message, status);
  };
  if (!emp) await failed('Your profile was not found.', 404);
  let kept;
  try {
    kept = await saveProfilePhotoFile(await dropboxPhotoLink(saved.path), { name: profilePhotoName(employeeId) });
  } catch (err) {
    console.error('[profile photo] Dropbox → Cloudinary:', err?.message ?? err);
    await failed('The photo could not be saved just now — try again.', 502);
  }
  await PortfolioUpload.updateOne({ _id: up._id }, { $set: { state: 'done', savedPath: saved.path } });
  await deleteDropboxFile(saved.path); // Cloudinary has it now
  res.status(201).json(await keepAsHers(req, emp._id, { ...kept, bytes: saved.size }));
};

// @route DELETE /api/artist-portfolio/me/photo — takes off the photo SHE set (one HR set stays: HR changes it)
export const removeProfilePhoto = asyncHandler(async (req, res) => {
  const employeeId = artistOnly(req, res, 'Only the artists and assistants set their own photo here — HR sets everyone else\'s.');
  const emp = await Employee.findById(employeeId).select('profileImage').lean();
  const photo = emp?.profileImage ?? '';
  const token = profilePhotoTokenOf(photo);
  // hers = a photo she set that is still her current one: her older Dropbox one (by its token) or her Cloudinary one (by its address)
  const hers = isOwnProfilePhoto(photo) && (await ArtistPhoto.exists({ employeeId: oid(employeeId), current: true, ...(token ? { token } : { url: photo }) }));
  if (!hers) bad(res, 'HR set this photo — ask HR to change it, or put your own.', 409);
  await Employee.updateOne({ _id: emp._id, profileImage: photo }, { $set: { profileImage: '' } });
  await letGoOf(employeeId);
  res.json({ photo: '', photoMine: false });
});

// ── the files (no login: what a photo / video player sends is the address) ──

// @route GET /api/artist-portfolio/story-file/:token — a story's file (or a video's picture) for the viewer it was made for
export const getStoryFile = asyncHandler(async (req, res) => {
  const v = verifyStoryFileToken(req.params.token, { secret: fileSecret() });
  if (!v.error && !(await viewerStillIn(v.viewer))) v.error = 'expired';
  if (v.error) {
    return res.status(403).json({ code: v.error, message: v.error === 'expired' ? 'This story link has expired — open the stories again.' : 'This is not a story link the app made.' });
  }
  const s = await ArtistStory.findOne({ _id: v.storyId, source: 'own', status: 'active', fileGone: { $ne: true } }).select('employeeId path posterPath fileName mediaType expiresAt').lean();
  // past its 24 hours: only where it still shows — her Highlights, or the Creative Director's Stories tab (a link made while it was up
  // opened for up to ~3 hours more — audit 2026-12-17)
  if (s?.expiresAt && new Date(s.expiresAt) <= new Date() && !(await StoryHighlight.exists({ storyIds: s._id }))) {
    const viewer = await User.findById(v.viewer).select('role creativeDirector active').lean();
    if (!viewer || !mayManageGallery(viewer)) return res.status(404).json({ message: 'That story is no longer there.' });
  }
  const path = v.part === 'poster' ? s?.posterPath : s?.path;
  if (!path) return res.status(404).json({ message: 'That story is no longer there.' });
  return sendStoryFile(req, res, { path, fileName: v.part === 'poster' ? 'cover.jpg' : s.fileName || path.split('/').pop(), app: v.app });
});

// @route GET /api/artist-portfolio/photos/:token — the profile photo an artist set (shown everywhere, as HR's photos are)
export const getProfilePhoto = asyncHandler(async (req, res) => {
  const token = String(req.params.token ?? '');
  // only her older photos are kept in Dropbox and shown from here; one in Cloudinary has its own address
  const p = /^[a-f0-9]{32}$/.test(token) ? await ArtistPhoto.findOne({ token, current: true, path: { $nin: ['', null] } }).select('token path').lean() : null;
  if (!p) return res.status(404).json({ message: 'That photo is no longer there.' });
  let got = null;
  try {
    got = await profilePhotoBytes(p);
  } catch {
    got = null;
  }
  if (!got) return res.status(502).json({ message: 'Dropbox did not send the photo just now.' });
  res.set({ 'Content-Type': got.type, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'cross-origin' });
  res.send(got.body);
});
