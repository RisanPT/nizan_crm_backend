// The ARTIST GALLERY's two ways in (2026-12-03), for the Creative Director and admin / management ONLY (the user's rule, 2026-12-03;
// Marketing sees the gallery but does not add to it) — /api/artist-portfolio/manage/*:
//   1. Meta — pick one of Team N's Instagram posts (brought in by the Instagram sync) and credit it to the work it shows: its artists,
//      look and district then come from the work (utils/postCredit.js manualCredit), exactly as the post editor's "Whose work this is".
//   2. Dropbox — paste the links of photos / videos of a work (one link = one file; utils/portfolioLinks.js); each becomes a finished
//      work in the gallery of the work's artists (models/PortfolioItem.js), next to the Instagram posts (services/portfolioPosts.js).
// Both pick the work with the WORK FINDER (GET /manage/works): one row per work DAY — a bride with two events is two works, each
// credited to that day's artists (utils/galleryWorks.js) — found by the bride's name / phone / booking number, an artist, dates.
// A work can hold several videos and photos (a bride's "Full film" and "Reel"): each link may carry its own name.
// And for anyone who may see the gallery: GET /items/:id/media — a Dropbox work, shown or played inside the app through the media relay
// (a signed, short-lived stream address; a direct Dropbox link first when the file is in the connected account).
import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import ContentItem from '../models/ContentItem.js';
import Employee from '../models/Employee.js';
import PortfolioItem from '../models/PortfolioItem.js';
import { WORK_BOOKING_FIELDS } from '../services/workQuality.js';
import { manualCredit } from '../utils/postCredit.js';
import { isPortfolioWork } from '../utils/artistPortfolio.js';
import { canOpenPortfolio, isGalleryViewer, mayManageGallery } from '../utils/portfolioAccess.js';
import { teamOfBooking } from '../utils/workReview.js';
import { eventDaysOf } from '../utils/crmCare.js';
import { parseDropboxLinks } from '../utils/portfolioLinks.js';
import { signMediaToken } from '../utils/mediaProxy.js';
import { keepPicture } from '../services/portfolioThumbs.js';
import { directLinkFor } from '../services/mediaDirect.js';
import { queueVideoThumbs } from '../services/videoThumbs.js';
import { canEnterCreative } from './contentController.js';
import { istDayKey } from '../utils/istDate.js';
import {
  addDays,
  dayTeamOf,
  galleryWorkRows,
  itemDayOf,
  linkEntries,
  workArtistFilter,
  workDaysOf,
  workOnDay,
  workRangeFilter,
  workSearchFilter,
} from '../utils/galleryWorks.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const lc = (v) => String(v ?? '').trim().toLowerCase();
const bad = (res, message, status = 400) => {
  res.status(status);
  throw new Error(message);
};
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const dayOf = (d) => {
  const t = d ? new Date(d) : null;
  return t && !Number.isNaN(t.getTime()) ? new Date(t.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10) : '';
};
export const IG_PAGE_SIZE = 24;
export const WORKS_PAGE_SIZE = 30;
const MAX_FINDER_BOOKINGS = 800;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// a work's fields for the finder and the credit (WORK_BOOKING_FIELDS + what splits it into days and names its packages)
const GALLERY_WORK_FIELDS = `${WORK_BOOKING_FIELDS} serviceStart bookingItems.packageName`;

export { mayManageGallery };
const managerOnly = async (req, res) => {
  if (!mayManageGallery(req.user)) bad(res, 'Only the Creative Director or admin can add works to the gallery.', 403);
};

/** The work (booking) a finished work is tied to: it must be a real work with artists on it. */
const workFor = async (res, bookingId) => {
  if (!mongoose.isValidObjectId(bookingId)) bad(res, 'Choose the work (booking).');
  const work = await Booking.findById(bookingId).select(GALLERY_WORK_FIELDS).lean();
  if (!work) bad(res, 'That booking was not found.', 404);
  if (!isPortfolioWork(work)) bad(res, 'That booking is cancelled or postponed, so it is not in the gallery.', 409);
  if (!teamOfBooking(work).some((m) => m.id)) bad(res, 'Nobody is on that work yet. Add its artists to the booking first.', 409);
  return work;
};
const workLabel = (b) => [b?.bookingNumber ? `#${b.bookingNumber}` : '', b?.customerName ?? ''].filter(Boolean).join(' · ');

/**
 * The day of [work] a finished work shows → { day, team } (who gets it). [rawDay] must be one of the work's days, and someone must be
 * on it; '' = the whole booking (everyone on it).
 */
const workDayFor = (res, work, rawDay) => {
  const day = String(rawDay ?? '').trim();
  if (!day) return { day: '', team: teamOfBooking(work) };
  if (!DAY.test(day) || !workDaysOf(work).includes(day)) bad(res, 'That day is not one of the work\'s days.');
  const team = dayTeamOf(work, day);
  if (!team.some((m) => m.id)) bad(res, 'Nobody is on that day of the work yet. Add its artists to the booking first.', 409);
  return { day, team };
};
const creditFor = (post, work, { day, team }) => manualCredit(post, { work: day ? workOnDay(work, day) : work, artistIds: team.map((m) => m.id).filter(Boolean) });

// ── the work finder ─────────────────────────────────────────────────────────

/** A finder row as the app shows it, with what the gallery already holds for that work day. */
const finderRowView = (r, files, instagram) => ({
  bookingId: idOf(r.booking._id),
  day: r.day,
  bookingNumber: String(r.booking.bookingNumber ?? ''),
  client: String(r.booking.customerName ?? ''),
  packages: r.packages,
  district: String(r.booking.district ?? ''),
  dayIndex: r.dayIndex,
  dayCount: r.dayCount,
  otherDays: r.otherDays,
  artists: r.team.filter((m) => m.id || m.name).map((m) => ({ id: m.id, name: m.name, role: m.role })),
  gallery: {
    videos: files.filter((f) => f.mediaType === 'video').length,
    photos: files.filter((f) => f.mediaType === 'image').length,
    instagram,
    files: files.slice(0, 12).map((f) => ({ id: idOf(f), fileName: f.fileName ?? '', title: f.title ?? '', mediaType: f.mediaType })),
  },
});

// @route GET /api/artist-portfolio/manage/works?q=&artist=&from=&to=&empty=1&page= — the works to add a finished work to: one row per
// work day, the newest first, each with its packages, its artists and what the gallery holds for it already. q = the bride's name,
// her phone or the booking number (any date); artist = only the days she was on; from / to = the days; empty=1 = only the works with
// nothing in the gallery yet. Nothing asked → the last 45 days (the videos come after the work); never past today unless asked.
export const getGalleryWorks = asyncHandler(async (req, res) => {
  await managerOnly(req, res);
  const q = String(req.query.q ?? '').trim().slice(0, 60);
  let from = String(req.query.from ?? '').trim();
  let to = String(req.query.to ?? '').trim();
  if ((from && !DAY.test(from)) || (to && !DAY.test(to))) bad(res, 'Pick the dates as YYYY-MM-DD.');
  if (from && to && from > to) [from, to] = [to, from];
  const artist = String(req.query.artist ?? '').trim();
  if (artist && !mongoose.isValidObjectId(artist)) bad(res, 'That artist was not found.');
  const today = istDayKey(new Date());
  if (!q && !from && !to && !artist) from = addDays(today, -44);
  // a work still to come has no finished work yet: up to today, unless later dates are asked for
  if (!to && (!from || from <= today)) to = today;
  const page = Math.max(1, Math.min(200, Number.parseInt(req.query.page, 10) || 1));
  const and = [{ status: { $nin: ['cancelled', 'canceled', 'rejected', 'lost', 'draft', 'pending', 'postponed'] } }];
  for (const f of [workSearchFilter(q), workRangeFilter(from, to), artist ? workArtistFilter(new mongoose.Types.ObjectId(artist)) : null]) if (f) and.push(f);
  const bookings = await Booking.find({ $and: and }).select(GALLERY_WORK_FIELDS).sort({ serviceStart: -1, _id: -1 }).limit(MAX_FINDER_BOOKINGS).lean();
  let rows = galleryWorkRows(bookings, { from, to, artistId: artist });
  const oids = [...new Set(rows.map((r) => idOf(r.booking._id)))].map((id) => new mongoose.Types.ObjectId(id));
  const [items, ig] = await Promise.all([
    oids.length ? PortfolioItem.find({ bookingId: { $in: oids }, status: 'published' }).select('bookingId workDay publishedDate mediaType fileName title').sort({ createdAt: 1 }).lean() : [],
    // aggregate() does not cast: the ids are ObjectIds already
    oids.length ? ContentItem.aggregate([{ $match: { bookingId: { $in: oids }, platform: 'instagram', status: 'published' } }, { $group: { _id: '$bookingId', n: { $sum: 1 } } }]) : [],
  ]);
  const filesBy = new Map();
  for (const it of items) {
    const k = `${idOf(it.bookingId)}|${itemDayOf(it)}`;
    filesBy.set(k, [...(filesBy.get(k) ?? []), it]);
  }
  const igBy = new Map(ig.map((x) => [idOf(x._id), x.n]));
  const filesOf = (r) => filesBy.get(`${idOf(r.booking._id)}|${r.day}`) ?? [];
  if (req.query.empty === '1') rows = rows.filter((r) => !filesOf(r).length && !igBy.get(idOf(r.booking._id)));
  res.json({
    page,
    pageSize: WORKS_PAGE_SIZE,
    total: rows.length,
    from,
    to,
    // more bookings matched than the finder reads: narrow the search
    capped: bookings.length >= MAX_FINDER_BOOKINGS,
    works: rows.slice((page - 1) * WORKS_PAGE_SIZE, page * WORKS_PAGE_SIZE).map((r) => finderRowView(r, filesOf(r), igBy.get(idOf(r.booking._id)) ?? 0)),
  });
});

// ── 1. Meta (Instagram) ─────────────────────────────────────────────────────

const igPicture = (p) => p.portfolioThumbUrl || p.igPictureUrl || p.thumbUrl || '';

// @route GET /api/artist-portfolio/manage/instagram?q=&uncredited=1&page= — Team N's Instagram posts, newest first, with their credit
export const getInstagramPosts = asyncHandler(async (req, res) => {
  await managerOnly(req, res);
  const page = Math.max(1, Math.min(200, Number.parseInt(req.query.page, 10) || 1));
  const q = String(req.query.q ?? '').trim().slice(0, 60);
  const and = [{ platform: 'instagram', status: 'published', igMediaId: { $gt: '' } }];
  if (q) and.push({ $or: [{ caption: { $regex: escapeRegex(q), $options: 'i' } }, { title: { $regex: escapeRegex(q), $options: 'i' } }] });
  if (req.query.uncredited === '1') and.push({ 'artistIds.0': { $exists: false } });
  const filter = { $and: and };
  const [total, posts] = await Promise.all([
    ContentItem.countDocuments(filter),
    ContentItem.find(filter)
      .select('title caption mediaType contentType permalink igPictureUrl thumbUrl portfolioThumbUrl publishedDate bookingId artistIds creditSource')
      .sort({ publishedDate: -1, _id: -1 })
      .skip((page - 1) * IG_PAGE_SIZE)
      .limit(IG_PAGE_SIZE)
      .lean(),
  ]);
  const bookingIds = [...new Set(posts.map((p) => idOf(p.bookingId)).filter((x) => mongoose.isValidObjectId(x)))];
  const artistIds = [...new Set(posts.flatMap((p) => (p.artistIds ?? []).map(idOf)))];
  const [bookings, people] = await Promise.all([
    bookingIds.length ? Booking.find({ _id: { $in: bookingIds } }).select('bookingNumber customerName').lean() : [],
    artistIds.length ? Employee.find({ _id: { $in: artistIds } }).select('name').lean() : [],
  ]);
  const work = new Map(bookings.map((b) => [idOf(b), workLabel(b)]));
  const names = new Map(people.map((e) => [idOf(e), e.name ?? '']));
  res.json({
    page,
    pageSize: IG_PAGE_SIZE,
    total,
    posts: posts.map((p) => ({
      id: idOf(p),
      picture: igPicture(p),
      mediaType: p.mediaType || (p.contentType === 'reel' ? 'video' : ''),
      permalink: p.permalink ?? '',
      publishedDay: dayOf(p.publishedDate),
      caption: String(p.caption || p.title || '').replace(/\s+/g, ' ').trim().slice(0, 160),
      creditSource: p.creditSource ?? '',
      bookingId: p.bookingId ? idOf(p.bookingId) : null,
      work: p.bookingId ? work.get(idOf(p.bookingId)) ?? '' : '',
      artists: (p.artistIds ?? []).map(idOf).filter((id) => names.has(id)).map((id) => ({ id, name: names.get(id) })),
    })),
  });
});

// @route POST /api/artist-portfolio/manage/instagram/:postId/credit { bookingId, day? } — this post shows that work (that day of it):
// credit its artists (that day's)
export const creditInstagramPost = asyncHandler(async (req, res) => {
  await managerOnly(req, res);
  if (!mongoose.isValidObjectId(req.params.postId)) bad(res, 'That post was not found.', 404);
  const post = await ContentItem.findById(req.params.postId).select('platform status igMediaId igPictureUrl thumbUrl portfolioThumbUrl publishedDate scheduledDate brand title hashtags').lean();
  // the Meta way in: a post the Instagram sync brought in (a post typed in by hand is credited from the post editor)
  if (!post || post.platform !== 'instagram' || post.status !== 'published' || !post.igMediaId) bad(res, 'That is not a published Instagram post from the sync.', 404);
  const work = await workFor(res, req.body?.bookingId);
  const on = workDayFor(res, work, req.body?.day);
  const credit = creditFor(post, work, on);
  await ContentItem.updateOne({ _id: post._id }, { $set: { bookingId: credit.bookingId ? new mongoose.Types.ObjectId(credit.bookingId) : null, artistIds: credit.artistIds.map((id) => new mongoose.Types.ObjectId(id)), creditSource: credit.creditSource, workTags: credit.workTags } });
  // its picture kept, as for every credited post (Instagram's own links expire) — a failure leaves Instagram's link for the next sync
  if (!post.portfolioThumbUrl) {
    keepPicture(post)
      .then((url) => (url ? ContentItem.updateOne({ _id: post._id, portfolioThumbUrl: { $in: ['', null] } }, { $set: { portfolioThumbUrl: url } }) : null))
      .catch((err) => console.warn('[artist-gallery] picture not kept:', err?.message ?? err));
  }
  res.json({ id: idOf(post), bookingId: credit.bookingId, work: workLabel(work), day: on.day, artists: on.team.map((m) => m.name), artistIds: credit.artistIds, workTags: credit.workTags });
});

// ── 2. Dropbox ──────────────────────────────────────────────────────────────

/** The work's first event day at IST noon — where its Dropbox works sit in the gallery's months. */
const workDate = (work) => {
  const day = eventDaysOf(work)[0];
  return day ? new Date(`${day}T12:00:00+05:30`) : new Date();
};

/** Copy each photo's picture into Cloudinary once (as Instagram pictures are); a failure leaves the Dropbox address in place. */
const keepDropboxPictures = async (items) => {
  for (const it of items) {
    if (it.mediaType !== 'image' || it.portfolioThumbUrl) continue;
    try {
      const url = await keepPicture({ thumbUrl: it.fileUrl, igMediaId: `dbx_${idOf(it)}` });
      if (url) await PortfolioItem.updateOne({ _id: it._id, portfolioThumbUrl: { $in: ['', null] } }, { $set: { portfolioThumbUrl: url } });
    } catch (err) {
      console.warn('[artist-gallery] picture not kept:', err?.message ?? err);
    }
  }
};

export const itemView = (it) => ({
  id: idOf(it),
  source: 'dropbox',
  mediaType: it.mediaType,
  fileName: it.fileName ?? '',
  title: it.title ?? '',
  workDay: itemDayOf(it),
  picture: it.portfolioThumbUrl || (it.mediaType === 'image' ? it.thumbUrl : '') || '',
  link: it.link,
  bookingId: idOf(it.bookingId),
  artistIds: (it.artistIds ?? []).map(idOf),
  publishedDay: dayOf(it.publishedDate),
  status: it.status,
});

// @route POST /api/artist-portfolio/manage/dropbox { bookingId, day?, links, title? } — photos / videos of a work (that day of it), from
// Dropbox. links = text, a list of links, or a list of { link, title } (each its own name: a bride's "Full film" and "Reel").
export const addDropboxWorks = asyncHandler(async (req, res) => {
  await managerOnly(req, res);
  const work = await workFor(res, req.body?.bookingId);
  const on = workDayFor(res, work, req.body?.day);
  const entries = linkEntries(req.body?.links);
  const nameOf = new Map(entries.map((e) => [e.link, e.title]));
  const { items, refused } = parseDropboxLinks(entries.map((e) => e.link));
  if (!items.length && !refused.length) bad(res, 'Paste the Dropbox links of the photos or videos.');
  const title = String(req.body?.title ?? '').trim().slice(0, 120);
  const publishedDate = on.day ? new Date(`${on.day}T12:00:00+05:30`) : workDate(work);
  const credit = creditFor({ publishedDate }, work, on);
  const existing = new Map(
    (await PortfolioItem.find({ bookingId: work._id, status: 'published', fileUrl: { $in: items.map((i) => i.fileUrl) } }).select('fileUrl workDay publishedDate').lean()).map((x) => [x.fileUrl, itemDayOf(x)]),
  );
  const already = (fileUrl) => {
    const d = existing.get(fileUrl);
    return d && on.day && d !== on.day ? `Already added to this booking, for ${d}.` : 'Already in this work\'s gallery.';
  };
  const skipped = [...refused];
  const added = [];
  for (const it of items) {
    if (existing.has(it.fileUrl)) {
      skipped.push({ link: it.link, reason: already(it.fileUrl) });
      continue;
    }
    try {
      const doc = await PortfolioItem.create({
        title: nameOf.get(it.raw) || title,
        workDay: on.day,
        link: it.link,
        permalink: it.link,
        fileUrl: it.fileUrl,
        fileName: it.fileName,
        mediaType: it.mediaType,
        contentType: it.mediaType,
        thumbUrl: it.mediaType === 'image' ? it.fileUrl : '',
        bookingId: work._id,
        artistIds: credit.artistIds.map((id) => new mongoose.Types.ObjectId(id)),
        workTags: credit.workTags,
        publishedDate,
        addedBy: req.user?._id ?? null,
        addedByName: req.user?.name ?? '',
      });
      added.push(doc.toObject());
    } catch (err) {
      if (err?.code === 11000) skipped.push({ link: it.link, reason: 'Already in this work\'s gallery.' });
      else throw err;
    }
  }
  if (added.length) {
    keepDropboxPictures(added).catch(() => {});
    queueVideoThumbs(added); // a video's own picture: a frame grabbed in the background (services/videoThumbs.js)
  }
  res.status(added.length ? 201 : 200).json({ work: workLabel(work), day: on.day, artists: on.team.map((m) => m.name), added: added.map(itemView), skipped });
});

// @route DELETE /api/artist-portfolio/manage/items/:id — take a Dropbox work out of the gallery (kept on record as removed)
export const removeDropboxWork = asyncHandler(async (req, res) => {
  await managerOnly(req, res);
  if (!mongoose.isValidObjectId(req.params.id)) bad(res, 'That work was not found.', 404);
  const it = await PortfolioItem.findOneAndUpdate(
    { _id: req.params.id, status: 'published' },
    { $set: { status: 'removed', removedAt: new Date(), removedByName: req.user?.name ?? '' } },
    { new: true },
  ).lean();
  if (!it) bad(res, 'That work is not in the gallery (already removed?).', 404);
  res.json(itemView(it));
});

// ── showing a Dropbox work ──────────────────────────────────────────────────

const secret = () => process.env.MEDIA_STREAM_SECRET || process.env.JWT_SECRET || '';

// @route GET /api/artist-portfolio/items/:id/media — where the app shows / plays a Dropbox work: a signed stream address through our
// server (pictures and videos), a 4-hour direct Dropbox link first when the file is in the connected account, and the link to open it
// in Dropbox. Anyone who may see the gallery (the artists, the reviewers, Marketing, the Creative Director).
export const getItemMedia = asyncHandler(async (req, res) => {
  if (!canOpenPortfolio(req.user) && !isGalleryViewer(req.user) && !(await canEnterCreative(req.user))) {
    bad(res, 'The gallery is for the artists, the reviewers, Marketing and leadership.', 403);
  }
  if (!mongoose.isValidObjectId(req.params.id)) bad(res, 'That work was not found.', 404);
  const it = await PortfolioItem.findOne({ _id: req.params.id, status: 'published' }).lean();
  if (!it) bad(res, 'That work is not in the gallery.', 404);
  if (it.mediaType === 'video' && !it.portfolioThumbUrl) queueVideoThumbs([it]); // one that has none yet (it failed earlier, or is older)
  const out = { ...itemView(it), stream: null, direct: null };
  if (secret()) {
    const token = signMediaToken(it.fileUrl, { secret: secret() });
    out.stream = `/marketing/media/stream/${token}`;
    out.direct = await directLinkFor(it.link, null, it.fileName).catch(() => null);
  }
  res.json(out);
});
