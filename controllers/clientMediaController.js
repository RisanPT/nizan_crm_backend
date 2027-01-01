// THE BRIDE'S OWN PHOTOS AND VIDEOS of her day, straight into the CRM (the user, 2026-12-15). The booking team sends her a Dropbox
// upload link (a file request: Dropbox's own page, no Dropbox account needed) — from Manage Booking, and with the completion WhatsApp
// message. Her files go to "Client uploads" in the bride's Dropbox folder (made by her first file — services/uploadPages.js); the CRM
// fetches them (when someone looks, and from the notifications sweep — no cron) and tells Marketing once per new batch, with her "OK to post".
//
// Under /api/bookings (routes/bookingRoutes.js):
//   GET  /client-media?page=             the bookings whose bride sent files, newest first (Marketing's Client photos)
//   GET  /:id/client-media[?fresh=1]     her link and files (read again from Dropbox now and then; fresh=1 = now)
//   POST /:id/client-media { sent }      the link (made once); sent:true = the team is sending it to her now
//   GET  /:id/client-media/file?name=    a 4-hour link to open one of her files
// Who: the booking team sends the link (mayRecordConsent); they, the Creative Director, Marketing and leadership see the files
// (mayReadConsent) — the same people as her "OK to post".
import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import ClientMedia from '../models/ClientMedia.js';
import { mayReadConsent, mayRecordConsent } from './postConsentController.js';
import { dropboxEnabled, dropboxRoot, DropboxProblem, listFolder, temporaryLink } from '../services/dropbox.js';
import { collectUploads, openUploadPage } from '../services/uploadPages.js';
import { consentForBookings } from '../services/postConsent.js';
import { PORTFOLIO_BOOKING_FIELDS } from '../services/artistPortfolio.js';
import { workDaysOf } from '../utils/galleryWorks.js';
import { workFolderOf } from '../services/shootDropbox.js';
import { istDayKey, todayIst } from '../utils/istDate.js';
import { clientFolderPath, countKinds, fileView, filesOf, newSince, receivedNotice, uploadPageTitle } from '../utils/clientMedia.js';
import { getUserIdsByRoles, notify, NOTIFICATION_TYPES } from '../utils/notify.js';

const BOOKING_FIELDS = `${PORTFOLIO_BOOKING_FIELDS} createdAt`;
const NO_DROPBOX = 'Dropbox is not connected on this server yet, so there is no upload link to send.';
// her folder is read again at most this often when someone looks (Check again reads it at once)
const READ_EVERY_MS = 60 * 1000;
const PAGE = 20;
const REVIEW_PAGE_WAIT_MS = 4000;

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const bad = (res, message, status = 400) => {
  res.status(status);
  throw new Error(message);
};

const bookingOr404 = async (res, id) => {
  if (!mongoose.isValidObjectId(id)) bad(res, 'That booking was not found.', 404);
  const b = await Booking.findById(id).select(BOOKING_FIELDS).lean();
  if (!b) bad(res, 'That booking was not found.', 404);
  return b;
};

/** The work's first event day (its folder is filed under it); a booking with no day yet: the day it was made. */
const firstDayOf = (booking) => workDaysOf(booking)[0] || (booking?.createdAt ? istDayKey(booking.createdAt) : '') || todayIst();

/**
 * The booking's upload link: its folder and Dropbox file request, made once (a second call reuses it). Throws DropboxProblem when
 * Dropbox refuses. → the ClientMedia record.
 */
export const ensureClientMediaLink = async (booking, user) => {
  const doc = await ClientMedia.findOneAndUpdate(
    { bookingId: booking._id },
    { $setOnInsert: { bookingId: booking._id, createdBy: user?._id ?? null, createdByName: user?.name ?? '' } },
    { upsert: true, new: true }
  ).lean();
  if (doc.url) return doc;
  const first = firstDayOf(booking);
  const main = await workFolderOf(booking, first);
  const path = clientFolderPath(dropboxRoot(), booking, first, main.owner, { nth: main.nth });
  const page = await openUploadPage({ name: path.split('/').slice(-2).join(' · '), key: idOf(booking), title: uploadPageTitle(booking) });
  // two at the same moment: the first one's link stays (the other request only sits unused in Dropbox)
  await ClientMedia.updateOne({ _id: doc._id, url: '' }, { $set: { url: page.url, fileRequestId: page.id, folderPath: path, uploadPath: page.uploadPath } });
  return ClientMedia.findById(doc._id).lean();
};

/** The completion message's link (bookingController.updateBooking) — '' when Dropbox is off or refuses; never fails the save. */
export const clientMediaUrlFor = async (booking, user) => {
  if (!dropboxEnabled()) return '';
  try {
    return (await ensureClientMediaLink(booking, user)).url ?? '';
  } catch (e) {
    console.error('[client media] no upload link:', e?.message ?? e);
    return '';
  }
};

/** The review page's "Share your photos & videos" link for [bookingId] (the review form is public: its own secret link) — '' when none. */
export const clientMediaUrlForBooking = async (bookingId) => {
  if (!dropboxEnabled() || !mongoose.isValidObjectId(bookingId)) return '';
  try {
    const have = await ClientMedia.findOne({ bookingId }).select('url').lean();
    if (have?.url) return have.url;
    const booking = await Booking.findById(bookingId).select(BOOKING_FIELDS).lean();
    if (!booking) return '';
    // made now (Dropbox was off when it was completed): her form never waits on a slow Dropbox — the link is kept for next time
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(() => resolve(''), REVIEW_PAGE_WAIT_MS);
    });
    try {
      return await Promise.race([clientMediaUrlFor(booking, null), late]);
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    console.error('[client media] review page link:', e?.message ?? e);
    return '';
  }
};

/** Her folder read now: the files kept, and Marketing told once about new ones. → the record as it is now. */
const readFolder = async (doc, booking) => {
  await collectUploads(doc.uploadPath, doc.folderPath, { label: doc.folderPath.split('/').slice(-2)[0] }); // the bride's folder: "Amina K 10 Dec 27"
  const files = filesOf(await listFolder(doc.folderPath));
  const lastFileAt = files.reduce((t, f) => (f.at && (!t || f.at > t) ? f.at : t), null);
  await ClientMedia.updateOne({ _id: doc._id }, { $set: { files, checkedAt: new Date(), lastFileAt } });
  const fresh = newSince(files, doc.told);
  // claimed on the count it was: two readers at once → one notice
  if (fresh.length && (await ClientMedia.updateOne({ _id: doc._id, told: doc.told ?? 0 }, { $set: { told: files.length } })).modifiedCount) {
    const b = booking ?? (await Booking.findById(doc.bookingId).select(BOOKING_FIELDS).lean());
    const consent = (await consentForBookings([doc.bookingId])).get(idOf(doc.bookingId))?.state ?? 'unknown';
    await notify({
      recipients: await getUserIdsByRoles(['marketing_admin', 'marketing_manager']),
      type: NOTIFICATION_TYPES.CLIENT_MEDIA_RECEIVED,
      ...receivedNotice({ booking: b, fresh, consent }),
      bookingId: doc.bookingId,
      link: '/client-media',
    });
  } else if (files.length < (doc.told ?? 0)) {
    // some were taken out of the folder: the count follows, so the next new ones are told
    await ClientMedia.updateOne({ _id: doc._id, told: doc.told }, { $set: { told: files.length } });
  }
  return ClientMedia.findById(doc._id).lean();
};

const view = (doc, { maySend, consent }) => ({
  dropbox: dropboxEnabled(),
  url: doc?.url ?? '',
  files: (doc?.files ?? []).map((f) => fileView(f)),
  counts: countKinds(doc?.files ?? []),
  checkedAt: doc?.checkedAt ?? null,
  sentCount: doc?.sentCount ?? 0,
  lastSentAt: doc?.lastSentAt ?? null,
  lastSentByName: doc?.lastSentByName ?? '',
  consent: consent ?? 'unknown',
  maySend,
});

const mayRead = async (req, res) => {
  if (!(await mayReadConsent(req.user))) bad(res, 'Only the booking team, the Creative Director, Marketing and management see the client\'s photos.', 403);
};

const consentOf = async (bookingId) => (await consentForBookings([bookingId])).get(idOf(bookingId))?.state ?? 'unknown';

// @route GET /api/bookings/:id/client-media[?fresh=1]
export const getClientMedia = asyncHandler(async (req, res) => {
  await mayRead(req, res);
  const booking = await bookingOr404(res, req.params.id);
  let doc = await ClientMedia.findOne({ bookingId: booking._id }).lean();
  let problem = '';
  const stale = !doc?.checkedAt || Date.now() - new Date(doc.checkedAt).getTime() > READ_EVERY_MS;
  if (doc?.folderPath && dropboxEnabled() && (stale || req.query.fresh === '1')) {
    try {
      doc = await readFolder(doc, booking);
    } catch (e) {
      // what was read before is still shown, with why it is not new
      if (!(e instanceof DropboxProblem)) throw e;
      problem = e.message;
    }
  }
  res.json({ ...view(doc, { maySend: mayRecordConsent(req.user), consent: await consentOf(booking._id) }), problem });
});

// @route POST /api/bookings/:id/client-media { sent } — the link (made once); sent:true when the team sends it to her now
export const postClientMediaLink = asyncHandler(async (req, res) => {
  if (!mayRecordConsent(req.user)) bad(res, 'Only the booking team and management send the client the upload link.', 403);
  const booking = await bookingOr404(res, req.params.id);
  if (!dropboxEnabled()) bad(res, NO_DROPBOX, 409);
  let doc;
  try {
    doc = await ensureClientMediaLink(booking, req.user);
  } catch (e) {
    if (e instanceof DropboxProblem) bad(res, e.message, e.status === 429 ? 429 : 502);
    throw e;
  }
  if (req.body?.sent === true) {
    doc = await ClientMedia.findOneAndUpdate(
      { _id: doc._id },
      { $inc: { sentCount: 1 }, $set: { lastSentAt: new Date(), lastSentByName: req.user?.name ?? '' } },
      { new: true }
    ).lean();
  }
  res.json(view(doc, { maySend: true, consent: await consentOf(booking._id) }));
});

// @route GET /api/bookings/:id/client-media/file?name= — a 4-hour link to one of her files (photo shown / video played / downloaded);
// only a file the list holds (by its name — one folder, so one of each), never a path the caller makes up
export const getClientMediaFile = asyncHandler(async (req, res) => {
  await mayRead(req, res);
  const booking = await bookingOr404(res, req.params.id);
  const name = typeof req.query.name === 'string' ? req.query.name : '';
  const doc = await ClientMedia.findOne({ bookingId: booking._id }).select('files').lean();
  const f = name ? (doc?.files ?? []).find((x) => x.name === name) : null;
  if (!f) bad(res, 'That file was not found. Check again — it may have been moved.', 404);
  if (!dropboxEnabled()) bad(res, NO_DROPBOX, 409);
  const url = await temporaryLink(f.path);
  if (!url) bad(res, 'Dropbox could not open that file just now — it may have been moved. Check again.', 502);
  res.json({ ...fileView(f), url });
});

// @route GET /api/bookings/client-media?page= — every booking whose bride sent files, newest first
export const getRecentClientMedia = asyncHandler(async (req, res) => {
  await mayRead(req, res);
  sweepClientMedia().catch(() => {});
  const page = Math.min(Math.max(1, Number.parseInt(req.query.page, 10) || 1), 500);
  const filter = { 'files.0': { $exists: true } };
  const [docs, total] = await Promise.all([
    ClientMedia.find(filter).sort({ lastFileAt: -1, _id: -1 }).skip((page - 1) * PAGE).limit(PAGE).select('bookingId files lastFileAt').lean(),
    ClientMedia.countDocuments(filter),
  ]);
  const ids = docs.map((d) => d.bookingId);
  const [bookings, consent] = await Promise.all([Booking.find({ _id: { $in: ids } }).select(BOOKING_FIELDS).lean(), consentForBookings(ids)]);
  const byId = new Map(bookings.map((b) => [idOf(b), b]));
  res.json({
    page,
    total,
    hasMore: page * PAGE < total,
    items: docs
      .filter((d) => byId.has(idOf(d.bookingId)))
      .map((d) => {
        const b = byId.get(idOf(d.bookingId));
        return {
          bookingId: idOf(d.bookingId),
          bookingNumber: b.bookingNumber ?? '',
          client: b.customerName ?? '',
          service: b.service ?? '',
          day: firstDayOf(b),
          counts: countKinds(d.files),
          lastFileAt: d.lastFileAt ?? null,
          consent: consent.get(idOf(d.bookingId))?.state ?? 'unknown',
        };
      }),
  });
});

// ── the sweep (from the notifications poll — no cron) ───────────────────────

const SWEEP_EVERY_MS = 10 * 60 * 1000;
const SWEEP_LINKS_DAYS = 60; // a link older than this is not read by the sweep (looking at the booking still reads it)
const SWEEP_MAX = 20;
let lastSweep = 0;
let sweeping = false;

/** Reads the folders of the links sent lately (the oldest read first), at most every 10 minutes, so Marketing hears of new files. */
export const sweepClientMedia = async ({ force = false } = {}) => {
  if (!dropboxEnabled() || sweeping || (!force && Date.now() - lastSweep < SWEEP_EVERY_MS)) return 0;
  sweeping = true;
  lastSweep = Date.now();
  let read = 0;
  try {
    const since = new Date(Date.now() - SWEEP_LINKS_DAYS * 24 * 3600 * 1000);
    const due = new Date(Date.now() - SWEEP_EVERY_MS);
    const docs = await ClientMedia.find({ url: { $ne: '' }, folderPath: { $ne: '' }, createdAt: { $gte: since }, $or: [{ checkedAt: null }, { checkedAt: { $lte: due } }] })
      .sort({ checkedAt: 1 })
      .limit(SWEEP_MAX)
      .lean();
    for (const doc of docs) {
      try {
        await readFolder(doc, null);
        read += 1;
      } catch (e) {
        console.error('[client media] sweep:', e?.message ?? e);
        if (e instanceof DropboxProblem && e.code === 'rate') break;
      }
    }
  } finally {
    sweeping = false;
  }
  return read;
};

/** For tests: the next sweep runs at once. */
export const _resetClientMediaSweep = () => {
  lastSweep = 0;
};
