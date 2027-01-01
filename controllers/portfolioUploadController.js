// Files sent from the app into the company Dropbox IN PIECES (rules: utils/portfolioUpload.js; record: models/PortfolioUpload.js):
//   - an ARTIST's raw videos of her work day → that day's footage folder (as her photos), then the folder is read again so Marketing
//     sees the new files (workFootageController.syncWorkFolder);
//   - the CREATIVE DIRECTOR's (admin's) finished photo or video of a work → the work's "Edited" folder, shared, and put in the gallery —
//     or, marked Rejected, kept out of it for training (artistGalleryController.addItemsToWork);
//   - an ARTIST's EDITED video for the Creative Director to review → the day's "Edited" folder, shared; it goes on the work when she
//     submits it with its raw clips (controllers/portfolioSubmissionController.js).
// Start (the file's name and size) → send the pieces, each where the last ended (PUT, raw bytes) → finish. Only the one who started an
// upload sends its pieces; the server holds one piece at a time and passes it straight on to Dropbox.
import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import Employee from '../models/Employee.js';
import PortfolioUpload from '../models/PortfolioUpload.js';
import PortfolioItem from '../models/PortfolioItem.js';
import { isCreditedOn, mayUploadVersion, versionRefusal } from '../utils/portfolioSubmission.js';
import { isPortfolioArtist, isWorkArtist, mayManageGallery } from '../utils/portfolioAccess.js';
import { isPortfolioWork, myWorkDays } from '../utils/artistPortfolio.js';
import { cleanOutcome } from '../utils/portfolioRejection.js';
import { parseDropboxMedia } from '../utils/portfolioLinks.js';
import { folderOnRecord } from '../services/shootDropbox.js';
import { editedFolderOf, fileLabel, labelledName, nextFileNumber } from '../utils/workFootage.js';
import { workDaysOf } from '../utils/galleryWorks.js';
import { todayIst } from '../utils/istDate.js';
import {
  CHUNK_BYTES, MAX_OPEN_UPLOADS, UPLOAD_TTL_MS, cleanUploadFile, finishRefusal, pieceRefusal, uploadView,
} from '../utils/portfolioUpload.js';
import {
  DropboxProblem, appendUploadSession, dropboxEnabled, finishUploadSession, listFolder, sharedLinkFor, startUploadSession,
} from '../services/dropbox.js';
import { PORTFOLIO_BOOKING_FIELDS } from '../services/artistPortfolio.js';
import { footageRecordFor, syncWorkFolder } from './workFootageController.js';
import { addItemsToWork, creditsFor, itemView, notOwnWork, workDayFor, workFor } from './artistGalleryController.js';
import { finishStoryUpload } from './artistStoryController.js';
import { editForUpload, finishWorkEditUpload } from './workEditController.js';
import { mediaFits, versionFileName, WORK_OUTPUTS } from '../utils/workEdits.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const bad = (res, message, status = 400) => {
  res.status(status);
  throw new Error(message);
};
const expiry = () => new Date(Date.now() + UPLOAD_TTL_MS);
const firstName = (s) => String(s ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').trim().split(/\s+/)[0]?.slice(0, 40) || 'Artist';
const NO_DROPBOX = 'Dropbox is not connected on this server yet — put the files in Dropbox yourself and paste the link on the work.';

/** Dropbox's trouble, said plainly with its own status (a refusal the app can show). */
const dropboxFailed = (res, e) => {
  if (e instanceof DropboxProblem) bad(res, e.message, e.status === 429 ? 429 : e.status === 410 ? 410 : 502);
  throw e;
};

/** Not too many at once (one that was left half-way stops counting after a few hours; the TTL drops it later). */
const roomForAnother = async (res, user) => {
  const open = await PortfolioUpload.countDocuments({ userId: user._id, state: 'open', updatedAt: { $gt: new Date(Date.now() - 6 * 3600e3) } });
  if (open >= MAX_OPEN_UPLOADS) bad(res, `You have ${open} files going already. Let them finish (or cancel one) first.`, 429);
};

/** A Dropbox session for [file] going to [path] → the record, saved. */
const openUpload = async (res, { user, kind, bookingId, day, file, path, extra = {} }) => {
  let sessionId;
  try {
    sessionId = await startUploadSession();
  } catch (e) {
    dropboxFailed(res, e);
  }
  return PortfolioUpload.create({
    userId: user._id, kind, bookingId, day, fileName: file.name, mediaType: file.mediaType, size: file.size, sessionId, path, expiresAt: expiry(), ...extra,
  });
};

/**
 * [req.body.itemId]: the video of [booking] she sends a NEW VERSION of (its edited file, or raw clips with it) — one she is credited on
 * that takes one from her now (utils/portfolioSubmission.js mayUploadVersion). None asked → null.
 */
const versionItemFor = async (req, res, booking, me) => {
  const itemId = String(req.body?.itemId ?? '').trim();
  if (!itemId) return null;
  if (!mongoose.isValidObjectId(itemId)) bad(res, 'That video was not found.', 404);
  const it = await PortfolioItem.findOne({ _id: itemId, bookingId: booking._id }).select('status artistIds workDay submittedBy').lean();
  if (!it || !isCreditedOn(it, me)) bad(res, 'That video was not found.', 404);
  if (!mayUploadVersion(it, me)) bad(res, versionRefusal(it), 409);
  return it;
};

/**
 * The work day an ARTIST sends a file of ([kind] 'raw' | 'submission'): one of her works, a day of it that has come, a file that kind
 * takes, Dropbox on → { booking, day, file, folder (HER folder of the day — Artist → Month → Bride, made and kept on the day's record),
 * who (her first name) }.
 */
const artistUploadDay = async (req, res, kind, notArtist) => {
  if (!isPortfolioArtist(req.user)) bad(res, notArtist, 403);
  const me = idOf(req.user.employeeId);
  if (!mongoose.isValidObjectId(req.params.bookingId)) bad(res, 'That work was not found.', 404);
  const booking = await Booking.findById(req.params.bookingId).select(PORTFOLIO_BOOKING_FIELDS).lean();
  if (!booking) bad(res, 'That work was not found.', 404);
  const forItem = await versionItemFor(req, res, booking, me);
  let day;
  if (forItem) {
    // a NEW VERSION of a video she is credited on: its credit decides, not the booking's team today — the Creative Director may have
    // credited someone not on the booking, she may have been moved off it, or the booking cancelled since (2026-12-17)
    const days = workDaysOf(booking);
    const asked = String(req.body?.day ?? '').trim();
    day = forItem.workDay || (days.includes(asked) ? asked : days[0] || todayIst());
  } else {
    if (!isWorkArtist(booking, me) || !isPortfolioWork(booking)) bad(res, 'That is not one of your works.', 403);
    const days = myWorkDays(booking, me, { today: todayIst() });
    day = String(req.body?.day ?? days[days.length - 1] ?? '');
    if (!days.includes(day)) bad(res, 'That day is not one of your days on this work (videos go in once the day has come).');
  }
  const file = cleanUploadFile(kind, req.body);
  if (!file.ok) bad(res, file.message, file.status);
  if (!dropboxEnabled()) bad(res, NO_DROPBOX, 409);
  await roomForAnother(res, req.user);
  const rec = await footageRecordFor(booking, day);
  const fullName = (await Employee.findById(me).select('name').lean())?.name ?? req.user.name ?? '';
  const who = firstName(fullName);
  // her own folder (a Marketing shoot's makeup: its shoot's folder); a folder made before 2026-12-23 is read, not written to
  const f = await folderOnRecord(rec, booking, day, { id: me, name: fullName });
  // (the folder is made by the finished file — a video never finished leaves no folder)
  if (rec.isNew || rec.isModified('folders')) await rec.save();
  return { booking, day, file: file.value, folder: f.path, who };
};

// @route POST /api/artist-portfolio/works/:bookingId/videos { day, fileName, size } — an artist starts sending a raw video of her work
// day (a day that has come) → { id, chunkBytes, offset: 0, … }
export const startRawVideo = asyncHandler(async (req, res) => {
  const { booking, day, file, folder, who } = await artistUploadDay(req, res, 'raw', 'Only the artists send raw videos of their works.');
  const up = await openUpload(res, {
    user: req.user, kind: 'raw', bookingId: booking._id, day, file, path: `${folder}/${fileLabel(booking, day, who)}.${file.ext}`, extra: { numbered: true },
  });
  res.status(201).json(uploadView(up));
});

// @route POST /api/artist-portfolio/works/:bookingId/submission-video { day, fileName, size } — an artist starts sending her EDITED video
// of a work day for the Creative Director (utils/portfolioSubmission.js) → the day's "Edited" folder; it goes on the work only when she
// submits it with its raw clips (controllers/portfolioSubmissionController.js) → { id, chunkBytes, offset: 0, … }
export const startSubmissionVideo = asyncHandler(async (req, res) => {
  const { booking, day, file, folder, who } = await artistUploadDay(req, res, 'submission', 'Only the artists send their videos to the Creative Director.');
  const up = await openUpload(res, {
    user: req.user, kind: 'submission', bookingId: booking._id, day, file, path: `${editedFolderOf(folder)}/${fileLabel(booking, day, who)} edited.${file.ext}`, extra: { numbered: true },
  });
  res.status(201).json(uploadView(up));
});

// @route POST /api/artist-portfolio/manage/uploads { bookingId, day?, fileName, size, title?, outcome?, reasons?, note?, credits? } — the
// Creative Director (admin) starts sending a finished photo / video of a work; outcome 'rejected' (with the reasons) keeps it out of the
// gallery, for training. credits = who did which part (none = each person's guessed part, when it is put in the gallery).
export const startEditedUpload = asyncHandler(async (req, res) => {
  if (!mayManageGallery(req.user)) bad(res, 'Only the Creative Director or admin can add works to the gallery.', 403);
  const work = await workFor(res, req.body?.bookingId);
  const on = workDayFor(res, work, req.body?.day);
  const outcome = cleanOutcome(req.body);
  if (!outcome.ok) bad(res, outcome.message, outcome.status);
  const credits = req.body?.credits == null ? null : await creditsFor(res, on, req.body.credits);
  // never her own work (a Creative Director who is an artist too): credited as asked, else the day's team
  notOwnWork(req, res, credits ? credits.map((c) => c.employeeId) : (on.team ?? []).map((m) => m.id), 'add it to the gallery');
  const file = cleanUploadFile('edited', req.body);
  if (!file.ok) bad(res, file.message, file.status);
  if (!dropboxEnabled()) bad(res, NO_DROPBOX, 409);
  await roomForAnother(res, req.user);
  // the work day's MAIN folder — the lead artist's (the booking's first day for a whole-booking film) → its "Edited" folder
  const folderDay = on.day || workDaysOf(work)[0] || todayIst();
  const rec = await footageRecordFor(work, folderDay);
  const main = await folderOnRecord(rec, work, folderDay);
  if (rec.isNew || rec.isModified('folders')) await rec.save();
  const folder = editedFolderOf(main.path);
  const up = await openUpload(res, {
    user: req.user,
    kind: 'edited',
    bookingId: work._id,
    day: on.day,
    file: file.value,
    path: `${folder}/${labelledName(fileLabel(work, folderDay), file.value.name)}`,
    extra: {
      title: String(req.body?.title ?? '').trim().slice(0, 120),
      ...outcome.value,
      ...(credits ? { credits: credits.map((c) => ({ employeeId: new mongoose.Types.ObjectId(c.employeeId), part: c.part })) } : {}),
    },
  });
  res.status(201).json(uploadView(up));
});

// @route POST /api/work-footage/edits/:editId/upload { fileName, size, note } — a Marketing editor starts sending the finished file of an
// edit job (or the head, for them) → { id, chunkBytes, offset: 0, … }. It goes in the work day's folder of the first artist ticked for
// it — Artist → Month → Bride → "Edited/Amina K 10 Dec 27 · Reel 1 v2 · Shahala.mp4" — (the lead's when none is ticked); finished, it is the job's new
// version, waiting for the head (controllers/workEditController.js finishWorkEditUpload).
export const startWorkEditUpload = asyncHandler(async (req, res) => {
  const edit = await editForUpload(req, res);
  const file = cleanUploadFile('work_edit', req.body);
  if (!file.ok) bad(res, file.message, file.status);
  if (!mediaFits(edit.output, file.value.mediaType)) bad(res, WORK_OUTPUTS[edit.output]?.media === 'image' ? 'A photo goes here, not a video.' : 'A video goes here, not a photo.', 415);
  const note = String(req.body?.note ?? '').trim();
  if (note.length > 500) bad(res, 'Keep the note under 500 characters.');
  if (!dropboxEnabled()) bad(res, 'Dropbox is not connected on this server yet — put the file in Dropbox yourself and paste its link.', 409);
  await roomForAnother(res, req.user);
  const booking = await Booking.findById(edit.bookingId).select(PORTFOLIO_BOOKING_FIELDS).lean();
  if (!booking) bad(res, 'That work was not found.', 404);
  const rec = await footageRecordFor(booking, edit.day);
  const first = (edit.credits ?? [])[0];
  const f = await folderOnRecord(rec, booking, edit.day, first ? { id: idOf(first.employeeId), name: first.name ?? '' } : null);
  if (rec.isNew || rec.isModified('folders')) await rec.save();
  const name = versionFileName({ work: fileLabel(booking, edit.day), title: edit.title, version: (edit.versions ?? []).length + 1, editor: firstName(req.user?.name), ext: file.value.ext });
  const up = await openUpload(res, {
    user: req.user,
    kind: 'work_edit',
    bookingId: booking._id,
    day: edit.day,
    file: file.value,
    path: `${editedFolderOf(f.path)}/${name}`,
    extra: { workEditId: edit._id, title: edit.title, note },
  });
  res.status(201).json(uploadView(up));
});

/** The upload in the address — only its own sender's. Runs BEFORE the piece is read, so nobody else can make the server take bytes. */
export const ownUpload = asyncHandler(async (req, res, next) => {
  if (!mongoose.isValidObjectId(req.params.id)) bad(res, 'That upload was not found.', 404);
  const up = await PortfolioUpload.findOne({ _id: req.params.id, userId: req.user._id }).lean();
  if (!up) bad(res, 'That upload was not found.', 404);
  req.upload = up;
  next();
});

export const PIECE_LIMIT_BYTES = CHUNK_BYTES;

// @route PUT /api/artist-portfolio/uploads/:id?offset=N (body: the piece's bytes) — the next piece; 409 { offset } = carry on from there
export const putUploadPiece = asyncHandler(async (req, res) => {
  const up = req.upload;
  const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const offset = Number(req.query.offset);
  const refusal = pieceRefusal(up, { offset, length: bytes.length, firstBytes: bytes.subarray(0, 64) });
  if (refusal) {
    if (refusal.fatal) await PortfolioUpload.updateOne({ _id: up._id, state: 'open' }, { $set: { state: 'failed' } });
    return res.status(refusal.status).json({ message: refusal.message, ...(refusal.offset !== undefined ? { offset: refusal.offset } : {}) });
  }
  try {
    await appendUploadSession(up.sessionId, offset, bytes);
  } catch (e) {
    if (e instanceof DropboxProblem && e.code === 'offset' && Number.isSafeInteger(e.correctOffset)) {
      // Dropbox has more (or less) than we thought: carry on from where it says
      await PortfolioUpload.updateOne({ _id: up._id, state: 'open' }, { $set: { offset: e.correctOffset } });
      return res.status(409).json({ message: 'That piece does not follow the last one.', offset: e.correctOffset });
    }
    if (e instanceof DropboxProblem && e.code === 'session') await PortfolioUpload.updateOne({ _id: up._id }, { $set: { state: 'failed' } });
    dropboxFailed(res, e);
  }
  const saved = await PortfolioUpload.findOneAndUpdate({ _id: up._id, state: 'open', offset }, { $inc: { offset: bytes.length }, $set: { expiresAt: expiry() } }, { new: true }).lean();
  if (!saved) {
    const now = await PortfolioUpload.findById(up._id).select('offset').lean();
    return res.status(409).json({ message: 'That piece does not follow the last one.', offset: now?.offset ?? 0 });
  }
  res.json(uploadView(saved));
});

// @route POST /api/artist-portfolio/uploads/:id/finish — every byte is in: saved in Dropbox, then a raw video → the day's folder is read
// again (Marketing sees it); an edited file → in the gallery (or kept out as Rejected). → { kind, … }
export const finishUpload = asyncHandler(async (req, res) => {
  const refusal = finishRefusal(req.upload);
  if (refusal) return res.status(refusal.status).json({ message: refusal.message, ...(refusal.offset !== undefined ? { offset: refusal.offset } : {}) });
  // claimed once: a second tap finds it no longer open
  const up = await PortfolioUpload.findOneAndUpdate({ _id: req.upload._id, state: 'open', offset: req.upload.size }, { $set: { state: 'finishing' } }, { new: true }).lean();
  if (!up) bad(res, 'That file is being saved already.', 409);
  const at = {};
  try {
    return await finishClaimed(req, res, up, at);
  } catch (e) {
    // anything that went wrong once it was claimed (the work cancelled or its team changed during an upload of up to 2 days, …): it
    // ends Failed, never stuck "finishing" — that could not be tried again nor cancelled (audit 2026-12-15). Where it was saved is kept.
    await PortfolioUpload.updateOne({ _id: up._id, state: 'finishing' }, { $set: { state: 'failed', ...(at.savedPath ? { savedPath: at.savedPath } : {}) } });
    throw e;
  }
});

/** Where [up] is saved: its path, with the next number of its folder when it is a numbered one. */
const finalPath = async (up) => {
  if (!up.numbered) return up.path;
  const cut = up.path.lastIndexOf('/');
  const [, label, ext] = /^(.+)(\.[^.]+)$/.exec(up.path.slice(cut + 1));
  return `${up.path.slice(0, cut)}/${label} ${nextFileNumber(label, (await listFolder(up.path.slice(0, cut))).map((e) => e.name))}${ext}`;
};

/** finishUpload once THIS request holds it ("finishing"); [at].savedPath = where Dropbox saved it. */
const finishClaimed = async (req, res, up, at) => {
  let saved;
  try {
    saved = await finishUploadSession(up.sessionId, up.size, await finalPath(up));
  } catch (e) {
    const gone = e instanceof DropboxProblem && e.code === 'session';
    await PortfolioUpload.updateOne({ _id: up._id }, { $set: { state: gone ? 'failed' : 'open' } });
    dropboxFailed(res, e);
  }
  at.savedPath = saved.path;
  // an artist's story / profile photo (controllers/artistStoryController.js)
  if (up.kind === 'story' || up.kind === 'profile') return finishStoryUpload(req, res, up, saved);
  // a Marketing editor's file for an edit job (controllers/workEditController.js)
  if (up.kind === 'work_edit') return finishWorkEditUpload(req, res, up, saved);
  if (up.kind === 'raw') {
    const booking = await Booking.findById(up.bookingId).select(PORTFOLIO_BOOKING_FIELDS).lean();
    let synced = true;
    try {
      if (booking) await syncWorkFolder(booking, up.day, req.user);
    } catch (e) {
      // the video is saved; the folder is read again on the next "Check the upload"
      synced = false;
      console.warn('[portfolio-upload] folder not read again:', e?.message ?? e);
    }
    await PortfolioUpload.updateOne({ _id: up._id }, { $set: { state: 'done', savedPath: saved.path } });
    return res.status(201).json({ kind: 'raw', uploadId: idOf(up), day: up.day, name: saved.name, size: saved.size, synced });
  }
  if (up.kind === 'submission') {
    // an artist's edited video: shared now (the Creative Director plays it), put on the work when she submits it with its raw clips
    let media;
    try {
      media = parseDropboxMedia(await sharedLinkFor(saved.path));
    } catch (e) {
      await PortfolioUpload.updateOne({ _id: up._id }, { $set: { state: 'failed', savedPath: saved.path } });
      dropboxFailed(res, e);
    }
    if (media.error || media.mediaType !== 'video') {
      await PortfolioUpload.updateOne({ _id: up._id }, { $set: { state: 'failed', savedPath: saved.path } });
      // the file's name only: the folder path is the team's Dropbox layout, not for the artist's screen (audit 2026-12-17)
      bad(res, `The video "${String(saved.path).split('/').pop()}" is in Dropbox but could not be shared: ${media.error || 'not a video'}`, 502);
    }
    await PortfolioUpload.updateOne(
      { _id: up._id },
      { $set: { state: 'done', savedPath: saved.path, media: { link: media.link, fileUrl: media.fileUrl, fileName: media.fileName, mediaType: media.mediaType } } },
    );
    return res.status(201).json({ kind: 'submission', uploadId: idOf(up), day: up.day, name: saved.name, size: saved.size });
  }
  // an edited file: shared, then in the gallery like a pasted link
  let item;
  try {
    item = parseDropboxMedia(await sharedLinkFor(saved.path));
  } catch (e) {
    await PortfolioUpload.updateOne({ _id: up._id }, { $set: { state: 'failed', savedPath: saved.path } });
    dropboxFailed(res, e);
  }
  if (item.error) {
    await PortfolioUpload.updateOne({ _id: up._id }, { $set: { state: 'failed', savedPath: saved.path } });
    bad(res, `The file "${String(saved.path).split('/').pop()}" is in Dropbox but could not be added: ${item.error}`, 502);
  }
  // still the Creative Director / admin? (it may have taken days to send)
  if (!mayManageGallery(req.user)) bad(res, 'Only the Creative Director or admin can add works to the gallery.', 403);
  const work = await workFor(res, up.bookingId);
  const on = workDayFor(res, work, up.day);
  const { added, skipped } = await addItemsToWork({
    work, on, entries: [{ item, title: up.title }], outcome: { rejected: up.rejected, reasons: up.reasons, note: up.note }, user: req.user, origin: 'upload', dropboxPath: saved.path,
    // who did which part, as picked when it started (people no longer on the work are dropped), else each person's guessed part
    credits: up.credits?.length ? await creditsFor(res, on, up.credits.map((c) => ({ employeeId: String(c.employeeId), part: c.part ?? '' })), { alsoAllowed: up.credits.map((c) => c.employeeId) }) : null,
  });
  await PortfolioUpload.updateOne({ _id: up._id }, { $set: { state: 'done', savedPath: saved.path, itemId: added[0]?._id ?? null } });
  return res.status(201).json({ kind: 'edited', added: added.map(itemView), skipped });
};

// @route DELETE /api/artist-portfolio/uploads/:id — stop sending a file (what reached Dropbox is dropped with its session)
export const cancelUpload = asyncHandler(async (req, res) => {
  await PortfolioUpload.updateOne({ _id: req.upload._id, state: 'open' }, { $set: { state: 'cancelled' } });
  res.json({ cancelled: true });
});
