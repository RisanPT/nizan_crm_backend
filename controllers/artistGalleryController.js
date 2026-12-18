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
import ReelReviewTask from '../models/ReelReviewTask.js';
import User from '../models/User.js';
import { WORK_BOOKING_FIELDS } from '../services/workQuality.js';
import { manualCredit } from '../utils/postCredit.js';
import { isPortfolioWork } from '../utils/artistPortfolio.js';
import { canHeadReview, canOpenPortfolio, isGalleryViewer, isPortfolioArtist, mayManageGallery, maySetSkills } from '../utils/portfolioAccess.js';
import { cleanCredits, cleanSkills, creditIds, creditsFromTeam, effectiveCredits } from '../utils/workParts.js';
import { fillUnsetParts } from '../services/postCredit.js';
import { ITEM_REJECTION_REASONS, cleanOutcome, itemRejectionView } from '../utils/portfolioRejection.js';
import { SUBMISSION_STATES, WAITING_PLAY_MESSAGE, artistMayPlay, isCreditedOn, sentBackView, versionMatch } from '../utils/portfolioSubmission.js';
import { tieOnReturn, untieOnLeave } from '../services/readyToPost.js';
import { notifyTrainingNeeded } from '../services/trainingNeedNotify.js';
import { teamOfBooking } from '../utils/workReview.js';
import { eventDaysOf } from '../utils/crmCare.js';
import { parseDropboxLinks, parseDropboxMedia } from '../utils/portfolioLinks.js';
import { dropboxEnabled, dropboxRpc, sharedLinkFor } from '../services/dropbox.js';
import { PORTFOLIO_TOKEN_TTL_MS, fromPhoneApp, signMediaToken } from '../utils/mediaProxy.js';
import { keepPicture } from '../services/portfolioThumbs.js';
import { directLinkFor } from '../services/mediaDirect.js';
import { queueVideoThumbs } from '../services/videoThumbs.js';
import { canEnterCreative } from './contentController.js';
import { attachRolePermissions } from '../middleware/authMiddleware.js';
import { mayOpenArtistTraining, seesAnyOf } from '../utils/artistTrainingAccess.js';
import { istDayKey } from '../utils/istDate.js';
import { cancelReelTasks, onReelCreditsChanged, queueReelReviews, reviewerMayPlay, reviewerMediaOf, taskPlayCheck } from '../services/reelReview.js';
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

/**
 * The Creative Director never decides on her OWN work — a CD who is an artist too (or an admin on the team) does not add, credit, remove,
 * approve or send back a work she is on; an admin or another Creative Director does. [ids]: the people the work is (or would be)
 * credited to → 403 when one is her.
 */
export const notOwnWork = (req, res, ids, what) => {
  const me = idOf(req.user?.employeeId);
  if (me && (ids ?? []).some((a) => idOf(a?.employeeId ?? a) === me)) {
    bad(res, `You are on this work, so you cannot ${what} — an admin or another Creative Director does.`, 403);
  }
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
const GALLERY_WORK_FIELDS = `${WORK_BOOKING_FIELDS} serviceStart bookingItems.packageName workType shootId`; // a Marketing shoot's makeup files in its shoot's folder

export { mayManageGallery };
const managerOnly = async (req, res) => {
  if (!mayManageGallery(req.user)) bad(res, 'Only the Creative Director or admin can add works to the gallery.', 403);
};

/** The work (booking) a finished work is tied to: it must be a real work with artists on it. */
export const workFor = async (res, bookingId) => {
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
export const workDayFor = (res, work, rawDay) => {
  const day = String(rawDay ?? '').trim();
  if (!day) return { day: '', team: teamOfBooking(work) };
  if (!DAY.test(day) || !workDaysOf(work).includes(day)) bad(res, 'That day is not one of the work\'s days.');
  const team = dayTeamOf(work, day);
  if (!team.some((m) => m.id)) bad(res, 'Nobody is on that day of the work yet. Add its artists to the booking first.', 409);
  return { day, team };
};
const creditFor = (post, work, { day }, credits) => manualCredit(post, { work: day ? workOnDay(work, day) : work, credits });

/** Each person's skills (Employee.skills), by employee id. */
export const skillsOf = async (ids) => {
  const list = [...new Set((ids ?? []).map(idOf).filter((id) => mongoose.isValidObjectId(id)))];
  if (!list.length) return new Map();
  return new Map((await Employee.find({ _id: { $in: list } }).select('skills').lean()).map((e) => [idOf(e), e.skills ?? []]));
};

/**
 * Who did which part of a finished work on [on] (a work day and its team): [raw] as the Creative Director picked it, else each person's
 * guessed part (utils/workParts.js). Someone not on the day's team may be credited ([alsoAllowed], or an active artist / assistant —
 * a hair stylist who came for that look only — whose login, if she has one, is an artist's: an Employee record says 'artist' unless
 * told otherwise, so an office login is never taken for one).
 */
export const creditsFor = async (res, on, raw, { alsoAllowed = [] } = {}) => {
  const teamIds = [...new Set([...on.team.map((m) => m.id).filter(Boolean), ...alsoAllowed.map(idOf)])];
  if (raw == null) return creditsFromTeam(on.team, await skillsOf(teamIds));
  const extra = (Array.isArray(raw) ? raw : []).map((c) => idOf(c?.employeeId ?? c?.id)).filter((id) => mongoose.isValidObjectId(id) && !teamIds.includes(id));
  let extraAllowed = [];
  if (extra.length) {
    const [people, office] = await Promise.all([
      Employee.find({ _id: { $in: extra }, artistRole: { $in: ['artist', 'assistant'] }, status: { $ne: 'inactive' } }).select('_id').lean(),
      User.find({ employeeId: { $in: extra }, role: { $ne: 'artist' } }).select('employeeId').lean(),
    ]);
    const notArtist = new Set(office.map((u) => idOf(u.employeeId)));
    extraAllowed = people.map(idOf).filter((id) => !notArtist.has(id));
  }
  const c = cleanCredits(raw, { teamIds, extraAllowed });
  if (!c.ok) bad(res, c.message);
  return c.value;
};
const creditDocs = (credits) => credits.map((c) => ({ employeeId: new mongoose.Types.ObjectId(c.employeeId), part: c.part }));

// ── the work finder ─────────────────────────────────────────────────────────

/** A finder row as the app shows it, with what the gallery already holds for that work day. */
const finderRowView = (r, files, instagram, skillsBy = new Map()) => ({
  bookingId: idOf(r.booking._id),
  day: r.day,
  bookingNumber: String(r.booking.bookingNumber ?? ''),
  client: String(r.booking.customerName ?? ''),
  packages: r.packages,
  district: String(r.booking.district ?? ''),
  dayIndex: r.dayIndex,
  dayCount: r.dayCount,
  otherDays: r.otherDays,
  artists: r.team.filter((m) => m.id || m.name).map((m) => {
    const skills = skillsBy.get(m.id) ?? [];
    const parts = m.id ? creditsFromTeam([m], skillsBy).map((c) => c.part).filter(Boolean) : [];
    return { id: m.id, name: m.name, role: m.role, parts, skills };
  }),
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
  const shown = rows.slice((page - 1) * WORKS_PAGE_SIZE, page * WORKS_PAGE_SIZE);
  const skillsBy = await skillsOf(shown.flatMap((r) => r.team.map((m) => m.id)));
  res.json({
    page,
    pageSize: WORKS_PAGE_SIZE,
    total: rows.length,
    from,
    to,
    // more bookings matched than the finder reads: narrow the search
    capped: bookings.length >= MAX_FINDER_BOOKINGS,
    works: shown.map((r) => finderRowView(r, filesOf(r), igBy.get(idOf(r.booking._id)) ?? 0, skillsBy)),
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

// @route POST /api/artist-portfolio/manage/instagram/:postId/credit { bookingId, day?, credits? } — this post shows that work (that day
// of it): credit its artists (that day's), each with the part she did (credits [{ employeeId, part }]; none = each one's guessed part)
export const creditInstagramPost = asyncHandler(async (req, res) => {
  await managerOnly(req, res);
  if (!mongoose.isValidObjectId(req.params.postId)) bad(res, 'That post was not found.', 404);
  const post = await ContentItem.findById(req.params.postId).select('platform status igMediaId igPictureUrl thumbUrl portfolioThumbUrl publishedDate scheduledDate brand title hashtags artistIds').lean();
  // the Meta way in: a post the Instagram sync brought in (a post typed in by hand is credited from the post editor)
  if (!post || post.platform !== 'instagram' || post.status !== 'published' || !post.igMediaId) bad(res, 'That is not a published Instagram post from the sync.', 404);
  const work = await workFor(res, req.body?.bookingId);
  const on = workDayFor(res, work, req.body?.day);
  const credits = await creditsFor(res, on, req.body?.credits);
  notOwnWork(req, res, [...(post.artistIds ?? []), ...creditIds(credits)], 'credit it');
  const credit = creditFor(post, work, on, credits);
  await ContentItem.updateOne({ _id: post._id }, { $set: { bookingId: credit.bookingId ? new mongoose.Types.ObjectId(credit.bookingId) : null, artistIds: credit.artistIds.map((id) => new mongoose.Types.ObjectId(id)), credits: creditDocs(credits), creditSource: credit.creditSource, workTags: credit.workTags } });
  // its picture kept, as for every credited post (Instagram's own links expire) — a failure leaves Instagram's link for the next sync
  if (!post.portfolioThumbUrl) {
    keepPicture(post)
      .then((url) => (url ? ContentItem.updateOne({ _id: post._id, portfolioThumbUrl: { $in: ['', null] } }, { $set: { portfolioThumbUrl: url } }) : null))
      .catch((err) => console.warn('[artist-gallery] picture not kept:', err?.message ?? err));
  }
  res.json({ id: idOf(post), bookingId: credit.bookingId, work: workLabel(work), day: on.day, artists: on.team.map((m) => m.name), artistIds: credit.artistIds, credits, workTags: credit.workTags });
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
  credits: effectiveCredits(it),
  publishedDay: dayOf(it.publishedDate),
  status: it.status,
  rejected: it.status === 'rejected',
  rejection: itemRejectionView(it),
  origin: it.origin ?? 'link',
  // sent by an artist / sent back to her (utils/portfolioSubmission.js)
  version: it.version ?? 1,
  sentBack: sentBackView(it.status === 'returned' ? it.sentBack : null),
  // posted on Instagram by Marketing: the post's link (utils/readyToPost.js)
  instagram: it.post?.state === 'posted' ? it.post.permalink ?? '' : '',
});

/**
 * Put [entries] ({ item: { link, fileUrl, fileName, mediaType }, title }) on [work] (that day of it: [on]) — published, or kept out of
 * the gallery for training when [outcome].rejected → { added: [docs], skipped: [{ link, reason }] }. Pasted links and files uploaded
 * from the app (origin 'upload', [dropboxPath]) both come through here. [submission] ({ by, note, raw }) = an ARTIST's video for the
 * Creative Director: 'submitted', out of the gallery till approved (controllers/portfolioSubmissionController.js).
 */
export const addItemsToWork = async ({ work, on, entries, outcome = { rejected: false }, user, origin = 'link', dropboxPath = '', credits = null, submission = null }) => {
  const items = entries.map((e) => e.item);
  const publishedDate = on.day ? new Date(`${on.day}T12:00:00+05:30`) : workDate(work);
  // who did which part: as picked, else each person's guessed part
  const parts = credits ?? creditsFromTeam(on.team, await skillsOf(on.team.map((m) => m.id)));
  const credit = creditFor({ publishedDate }, work, on, parts);
  const existing = new Map(
    (await PortfolioItem.find({ bookingId: work._id, status: { $in: ['published', 'rejected', 'submitted', 'returned'] }, fileUrl: { $in: items.map((i) => i.fileUrl) } }).select('fileUrl workDay publishedDate status').lean()).map((x) => [x.fileUrl, x]),
  );
  const already = (x) => {
    if (x.status === 'rejected') return 'Already on this work, kept out as Rejected (training).';
    if (x.status === 'submitted') return 'Already on this work, waiting for the Creative Director.';
    if (x.status === 'returned') return 'Already on this work, sent back to the artist.';
    const d = itemDayOf(x);
    return d && on.day && d !== on.day ? `Already added to this booking, for ${d}.` : 'Already in this work\'s gallery.';
  };
  const skipped = [];
  const added = [];
  const now = new Date();
  for (const { item: it, title } of entries) {
    if (existing.has(it.fileUrl)) {
      skipped.push({ link: it.link, reason: already(existing.get(it.fileUrl)) });
      continue;
    }
    try {
      const doc = await PortfolioItem.create({
        title,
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
        credits: creditDocs(parts),
        workTags: credit.workTags,
        publishedDate,
        origin,
        dropboxPath,
        ...(outcome.rejected
          ? { status: 'rejected', rejection: { reasons: outcome.reasons, note: outcome.note, at: now, by: user?._id ?? null, byName: user?.name ?? '' } }
          : submission
            ? // an artist's video for the Creative Director (utils/portfolioSubmission.js): out of the gallery till approved
              { status: 'submitted', submittedBy: submission.by, submittedAt: now, submitNote: submission.note ?? '', raw: submission.raw ?? [], look: submission.look ?? 'full' }
            : { liveAt: now }),
        addedBy: user?._id ?? null,
        addedByName: user?.name ?? '',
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
    // a new video in the gallery goes to the review panel by itself, when the Creative Director has that on (services/reelReview.js)
    if (!outcome.rejected && !submission) queueReelReviews(added, { by: user?._id ?? null });
    // HR is told someone on it needs a training; the artists are NOT told here — they hear of it when HR assigns the training
    // (user, 2026-12-08: "notification to the artist only when HR assigns the training").
    if (outcome.rejected) await notifyTrainingNeeded({ items: added, work, actor: user });
  }
  return { added, skipped };
};

/**
 * Links to ONE file inside a shared folder (utils/portfolioLinks.js folderFileOf): Dropbox is asked which file it is, and when it is in
 * the company's own Dropbox the file gets its own link (it then plays and shows like any other); a file in someone else's folder keeps
 * its link in the folder. A folder's page opened on a file is only taken this way. Dropbox not connected, or not answering: as pasted.
 * → { items, refused } (the same shape as parseDropboxLinks).
 */
const resolveFolderFiles = async ({ items, refused }) => {
  const plain = (x) => ({ link: x.link, reason: x.reason });
  if (!dropboxEnabled() || ![...items, ...refused].some((x) => x.folderFile)) return { items, refused: refused.map(plain) };
  const own = async (f, link) => {
    try {
      const meta = await dropboxRpc('sharing/get_shared_link_metadata', f.inPath ? { url: link } : { url: f.folderUrl, path: f.path });
      if (meta.error || meta['.tag'] !== 'file') return null;
      if (!meta.path_lower) return { foreign: true };
      const p = parseDropboxMedia(await sharedLinkFor(meta.path_lower));
      // the name as it shows in Dropbox (its place is in small letters)
      return p.error ? null : { ...p, fileName: String(meta.name ?? '') || p.fileName };
    } catch {
      return null; // not connected, a permission the app lacks, Dropbox down: as pasted
    }
  };
  const outItems = [];
  for (const it of items) {
    const r = it.folderFile ? await own(it.folderFile, it.link) : null;
    outItems.push(r && !r.foreign ? { ...r, raw: it.raw } : it);
  }
  const outRefused = [];
  for (const x of refused) {
    const r = x.folderFile ? await own(x.folderFile, x.link) : null;
    if (r && !r.foreign) {
      if (outItems.some((i) => i.fileUrl === r.fileUrl)) outRefused.push({ link: x.link, reason: 'The same file twice.' });
      else outItems.push({ ...r, raw: x.link });
    } else outRefused.push(plain(x));
  }
  return { items: outItems, refused: outRefused };
};

// @route POST /api/artist-portfolio/manage/dropbox { bookingId, day?, links, title?, credits? } — photos / videos of a work (that day of
// it), from Dropbox. links = text, a list of links, or a list of { link, title } (each its own name: a bride's "Full film" and "Reel").
// credits = who did which part ([{ employeeId, part }]); none = each person's guessed part.
export const addDropboxWorks = asyncHandler(async (req, res) => {
  await managerOnly(req, res);
  const work = await workFor(res, req.body?.bookingId);
  const on = workDayFor(res, work, req.body?.day);
  const outcome = cleanOutcome(req.body);
  if (!outcome.ok) bad(res, outcome.message, outcome.status);
  const entries = linkEntries(req.body?.links);
  const nameOf = new Map(entries.map((e) => [e.link, e.title]));
  const { items, refused } = await resolveFolderFiles(parseDropboxLinks(entries.map((e) => e.link)));
  if (!items.length && !refused.length) bad(res, 'Paste the Dropbox links of the photos or videos.');
  const title = String(req.body?.title ?? '').trim().slice(0, 120);
  const credits = await creditsFor(res, on, req.body?.credits);
  notOwnWork(req, res, creditIds(credits), 'add it to the gallery');
  const { added, skipped } = await addItemsToWork({ work, on, entries: items.map((it) => ({ item: it, title: nameOf.get(it.raw) || title })), outcome: outcome.value, user: req.user, credits });
  // who it went to: the people credited (someone not on the booking too)
  const artists = [...new Set((await namedCredits(credits)).map((c) => c.name).filter(Boolean))];
  res.status(added.length ? 201 : 200).json({ work: workLabel(work), day: on.day, artists, added: added.map(itemView), skipped: [...refused, ...skipped] });
});

// @route DELETE /api/artist-portfolio/manage/items/:id — take a Dropbox work out of the gallery (kept on record as removed)
export const removeDropboxWork = asyncHandler(async (req, res) => {
  await managerOnly(req, res);
  if (!mongoose.isValidObjectId(req.params.id)) bad(res, 'That work was not found.', 404);
  const on = await PortfolioItem.findById(req.params.id).select('artistIds').lean();
  if (on) notOwnWork(req, res, on.artistIds, 'take it out of the gallery');
  const it = await PortfolioItem.findOneAndUpdate(
    { _id: req.params.id, status: { $in: ['published', 'rejected', ...SUBMISSION_STATES] } },
    { $set: { status: 'removed', removedAt: new Date(), removedByName: req.user?.name ?? '' } },
    { new: true },
  ).lean();
  if (!it) bad(res, 'That work is not in the gallery (already removed?).', 404);
  await cancelReelTasks(it._id, 'taken out of the gallery').catch(() => {}); // its open panel reviews stop
  await untieOnLeave(it); // posted on Instagram: that post shows in the gallery again
  res.json(itemView(it));
});

// ── who did which part ──────────────────────────────────────────────────────

/** [credits] with each person's name → [{ id, name, part }]. */
const namedCredits = async (credits) => {
  const names = new Map((await Employee.find({ _id: { $in: creditIds(credits) } }).select('name').lean()).map((e) => [idOf(e), e.name ?? '']));
  return credits.map((c) => ({ id: c.employeeId, name: names.get(c.employeeId) ?? '', part: c.part }));
};

// @route PUT /api/artist-portfolio/manage/items/:id/credits { credits: [{ employeeId, part }] } — who did which part of a finished work
// (a Dropbox photo / video, or an Instagram post credited to a work): the Creative Director changes it. Anyone on it already, on the
// work's (day's) team, or an active artist / assistant.
export const setItemCredits = asyncHandler(async (req, res) => {
  await managerOnly(req, res);
  if (!mongoose.isValidObjectId(req.params.id)) bad(res, 'That work was not found.', 404);
  let Model = PortfolioItem;
  let it = await PortfolioItem.findOne({ _id: req.params.id, status: { $in: ['published', 'rejected', ...SUBMISSION_STATES] } }).lean();
  if (!it) {
    Model = ContentItem;
    it = await ContentItem.findOne({ _id: req.params.id, platform: 'instagram', status: 'published' }).lean();
  }
  if (!it) bad(res, 'That work is not in the gallery.', 404);
  notOwnWork(req, res, it.artistIds, 'change who did it');
  const work = it.bookingId ? await Booking.findById(it.bookingId).select(GALLERY_WORK_FIELDS).lean() : null;
  const day = Model === PortfolioItem ? String(it.workDay ?? '') : '';
  const team = work ? (day && workDaysOf(work).includes(day) ? dayTeamOf(work, day) : teamOfBooking(work)) : [];
  const credits = await creditsFor(res, { day, team }, req.body?.credits, { alsoAllowed: it.artistIds ?? [] });
  notOwnWork(req, res, creditIds(credits), 'credit yourself on it');
  const before = new Set((it.artistIds ?? []).map(idOf));
  const set = { credits: creditDocs(credits), artistIds: creditIds(credits).map((id) => new mongoose.Types.ObjectId(id)) };
  if (Model === ContentItem) set.creditSource = 'manual'; // the automatic credit never changes it back
  // a "just my part" video credited to more people (or not to the one who sent it) is a team's video now: its artists see it so
  // (2026-12-17 — it kept saying "only your portfolio")
  const sender = idOf(it.submittedBy?.employeeId);
  if (Model === PortfolioItem && it.look === 'part' && (creditIds(credits).length > 1 || (sender && creditIds(credits)[0] !== sender))) set.look = 'full';
  await Model.updateOne({ _id: it._id }, { $set: set });
  const added = creditIds(credits).filter((id) => !before.has(id));
  if (Model === PortfolioItem && added.length) await creditsChanged(it._id, added);
  res.json({ id: idOf(it), artistIds: creditIds(credits), credits: await namedCredits(credits) });
});

/** Someone was newly credited on a gallery item: a panel reviewer now credited on it stops (services/reelReview.js). */
let creditsChanged = async (itemId) => onReelCreditsChanged(await PortfolioItem.findById(itemId).lean());
export const _onCreditsChanged = (fn) => {
  creditsChanged = fn;
};

// @route PUT /api/artist-portfolio/manage/people/:employeeId/skills { skills: ['makeup' | 'hair' | 'draping'] } — what an artist /
// assistant does on a work (the parts her portfolio is credited by): the Creative Director, the Artist Head, HR or management.
export const setPersonSkills = asyncHandler(async (req, res) => {
  if (!maySetSkills(req.user)) bad(res, 'Only the Creative Director, the Artist Head, HR or management can set skills.', 403);
  if (!mongoose.isValidObjectId(req.params.employeeId)) bad(res, 'That person was not found.', 404);
  const s = cleanSkills(req.body?.skills);
  if (!s.ok) bad(res, s.message);
  const e = await Employee.findOneAndUpdate(
    { _id: req.params.employeeId, artistRole: { $in: ['artist', 'assistant'] } },
    { $set: { skills: s.value } },
    { new: true },
  ).select('name skills').lean();
  if (!e) bad(res, 'That artist or assistant was not found.', 404);
  await fillUnsetParts(e._id, e.skills ?? []);
  res.json({ id: idOf(e), name: e.name ?? '', skills: e.skills ?? [] });
});

// ── rejected photos / videos: kept for training ─────────────────────────────

/** The heads who see the Training list and may mark a photo / video rejected (the Artist Head, the Creative Director, management). */
const mayJudgeItems = (u) => canHeadReview(u) || mayManageGallery(u);
const mayOpenRejected = (u, it) => mayJudgeItems(u) || (!!idOf(u?.employeeId) && (it.artistIds ?? []).some((a) => idOf(a) === idOf(u.employeeId)));

// @route PUT /api/artist-portfolio/manage/items/:id/outcome { outcome: 'rejected', reasons[], note } | { outcome: 'approved' } — keep a
// photo / video of the gallery out of it for training (her portfolio still shows it, marked, with why), change why, or put it back. The
// Artist Head, the Creative Director or management — never on their own work. The artists on it are told.
export const setItemOutcome = asyncHandler(async (req, res) => {
  if (!mayJudgeItems(req.user)) bad(res, 'Only the Artist Head, the Creative Director or management can do this.', 403);
  if (!mongoose.isValidObjectId(req.params.id)) bad(res, 'That work was not found.', 404);
  const outcome = cleanOutcome(req.body);
  if (!outcome.ok) bad(res, outcome.message, outcome.status);
  const current = await PortfolioItem.findById(req.params.id).lean();
  // a video an artist sent (or one sent back to her) can be rejected for training too
  if (!current || !['published', 'rejected', ...SUBMISSION_STATES].includes(current.status)) bad(res, 'That work is not in the gallery (removed?).', 404);
  const me = idOf(req.user?.employeeId);
  if (me && (current.artistIds ?? []).some((a) => idOf(a) === me)) bad(res, 'You cannot reject or put back your own work.', 403);
  const { rejected, reasons, note } = outcome.value;
  if (!rejected && current.status !== 'rejected') bad(res, 'That one is in the gallery already.', 409);
  // where it goes back to on a put-back: where it was when rejected — an artist's video the Creative Director has not approved (waiting,
  // or sent back to her) goes back to that, never straight into the gallery
  const fromStatus = current.status === 'rejected' ? current.rejection?.fromStatus || '' : current.status;
  // a video an artist sent (waiting for / sent back by the Creative Director) is the CD's to decide on — the Artist Head cannot even
  // open it (2026-12-17)
  if (SUBMISSION_STATES.includes(fromStatus) && !mayManageGallery(req.user)) bad(res, 'A video waiting for the Creative Director is hers to decide on.', 403);
  // [version] = the file she looked at (the CD's card): a newer one came in → refused, as Approve / Send back are (2026-12-17)
  const seen = req.body?.version == null ? null : Number(req.body.version);
  if (seen != null && seen !== (current.version ?? 1)) bad(res, 'A new version just came in. Look again.', 409);
  const back = SUBMISSION_STATES.includes(fromStatus) ? fromStatus : 'published';
  const now = new Date();
  // already rejected, its reasons changed: the day it was rejected (and by whom) stays — HRMS counts the trainings given since then
  // (utils/artistTraining.js); only the change is stamped (2026-12-17)
  const was = current.status === 'rejected' ? current.rejection ?? {} : null;
  const rejection = was
    ? { reasons, note, at: was.at ?? now, by: was.by ?? null, byName: was.byName ?? '', fromStatus, editedAt: now, editedByName: req.user?.name ?? '' }
    : { reasons, note, at: now, by: req.user?._id ?? null, byName: req.user?.name ?? '', fromStatus };
  const update = rejected
    ? { $set: { status: 'rejected', rejection } }
    : { $set: { status: back, ...(back === 'published' ? { liveAt: now } : {}) }, $unset: { rejection: 1 } };
  // only from the state (and file) it was read in — two heads at once: the second is told
  const it = await PortfolioItem.findOneAndUpdate({ _id: current._id, status: current.status, version: versionMatch(current.version) }, update, { new: true }).lean();
  if (!it) bad(res, 'Someone changed this one just now. Look again.', 409);
  // posted on Instagram: while it is out, that post shows in the gallery; put back into the gallery, it is the video's again
  if (rejected && current.status === 'published') await untieOnLeave(current);
  else if (!rejected && it.status === 'published') await tieOnReturn(it);
  // HR only (rejected → needs a training); the artists are not told of a reject or a put-back — the training HR assigns tells them
  if (current.status !== it.status && rejected) await notifyTrainingNeeded({ items: [it], actor: req.user });
  // the review panel: a rejected reel's open reviews stop; one put back goes to the panel if it never went
  if (rejected) await cancelReelTasks(it._id, 'rejected').catch(() => {});
  else if (it.status === 'published') queueReelReviews([it], { by: req.user?._id ?? null });
  res.json(itemView(it));
});

export const TRAINING_PAGE_SIZE = 24;

// @route GET /api/artist-portfolio/training?artist=&reason=&type=image|video&page= — every photo / video kept out of the gallery as
// Rejected, the newest first: whose work, the client, why and who said so — for training. The heads only (the artist sees her own in her
// portfolio). With the count per reason, for the filter.
export const getTraining = asyncHandler(async (req, res) => {
  if (!mayJudgeItems(req.user)) bad(res, 'The Training list is for the Artist Head, the Creative Director and management.', 403);
  const page = Math.max(1, Math.min(500, Number.parseInt(String(req.query.page ?? '1'), 10) || 1));
  const base = { status: 'rejected' };
  const artist = String(req.query.artist ?? '').trim();
  if (artist) {
    if (!mongoose.isValidObjectId(artist)) bad(res, 'That artist was not found.');
    base.artistIds = new mongoose.Types.ObjectId(artist);
  }
  const type = String(req.query.type ?? '').trim();
  if (type) {
    if (!['image', 'video'].includes(type)) bad(res, 'Choose photos or videos.');
    base.mediaType = type;
  }
  const reason = String(req.query.reason ?? '').trim();
  if (reason && !ITEM_REJECTION_REASONS.some((r) => r.key === reason)) bad(res, 'Not a reason.');
  const filter = reason ? { ...base, 'rejection.reasons': reason } : base;
  const [total, items, counts] = await Promise.all([
    PortfolioItem.countDocuments(filter),
    PortfolioItem.find(filter).sort({ 'rejection.at': -1, _id: -1 }).skip((page - 1) * TRAINING_PAGE_SIZE).limit(TRAINING_PAGE_SIZE).lean(),
    PortfolioItem.aggregate([{ $match: base }, { $unwind: '$rejection.reasons' }, { $group: { _id: '$rejection.reasons', n: { $sum: 1 } } }]),
  ]);
  const [works, people] = await Promise.all([
    Booking.find({ _id: { $in: [...new Set(items.map((i) => idOf(i.bookingId)))] } }).select('bookingNumber customerName').lean(),
    Employee.find({ _id: { $in: [...new Set(items.flatMap((i) => (i.artistIds ?? []).map(idOf)))] } }).select('name').lean(),
  ]);
  const workBy = new Map(works.map((w) => [idOf(w), w]));
  const nameBy = new Map(people.map((e) => [idOf(e), e.name ?? '']));
  const countBy = new Map(counts.map((c) => [c._id, c.n]));
  res.json({
    page,
    pageSize: TRAINING_PAGE_SIZE,
    total,
    reasons: ITEM_REJECTION_REASONS.map((r) => ({ key: r.key, label: r.label, count: countBy.get(r.key) ?? 0 })),
    items: items.map((it) => {
      const w = workBy.get(idOf(it.bookingId));
      return {
        ...itemView(it),
        client: w?.customerName ?? '',
        bookingNumber: String(w?.bookingNumber ?? ''),
        artists: (it.artistIds ?? []).map((a) => ({ id: idOf(a), name: nameBy.get(idOf(a)) ?? '' })),
        addedByName: it.addedByName ?? '',
      };
    }),
  });
});

// ── showing a Dropbox work ──────────────────────────────────────────────────

const secret = () => process.env.MEDIA_STREAM_SECRET || process.env.JWT_SECRET || '';

/**
 * What a viewer is told about one work when it opens ([hasTask]: she has a review-panel task for it).
 * - A panel reviewer (not the Creative Director / admin, and not on the work): BLIND — no names, bride, booking or file name; only what
 *   plays. Even when she can also see the gallery (an artist, the Artist Head, Marketing): the panel never shows who did it.
 * - Its own artists, the Creative Director / admin and the gallery's wide viewers (Marketing, leadership, HR — not artists): all of it.
 * - Any other artist (a colleague's work): no file name, name or booking — they may carry the bride's name (Other Artists never shows it).
 */
export const mediaViewFor = (user, it, { hasTask = false } = {}) => {
  const full = itemView(it);
  const manager = mayManageGallery(user);
  const own = isCreditedOn(it, user?.employeeId);
  // no work day either: with the reel's look it narrows down whose it is (2026-12-17)
  if (hasTask && !manager && !own) return { id: full.id, source: 'dropbox', mediaType: it.mediaType, picture: full.picture, link: '' };
  if (manager || own || !isPortfolioArtist(user)) return full;
  return { ...full, fileName: '', title: '', bookingId: '' };
};

// @route GET /api/artist-portfolio/items/:id/media — where the app shows / plays a Dropbox work: a signed stream address through our
// server (pictures and videos), a 4-hour direct Dropbox link first when the file is in the connected account, and the link to open it
// in Dropbox. Anyone who may see the gallery (the artists, the reviewers, Marketing, the Creative Director). A photo / video kept out
// as Rejected — for training: also HR, the Artist Head and the artists' department head, for an artist / assistant whose work they see
// in HRMS → Artist Training (utils/artistTrainingAccess.js; the user, 2026-12-08).
export const getItemMedia = asyncHandler(async (req, res) => {
  // an installed app's reviewer plays by the id /reel-reviews/mine gave it — now its TASK's id (2026-12-17): blind, through the task
  // (GET /api/reel-reviews/tasks/:id/media is the new app's way)
  if (mongoose.isValidObjectId(req.params.id)) {
    const task = await ReelReviewTask.findOne({ _id: req.params.id, reviewer: req.user._id }).lean();
    if (task) {
      const { item, refusal } = await taskPlayCheck(task);
      if (refusal) bad(res, refusal.message, refusal.status);
      return res.json({ source: 'dropbox', link: '', ...reviewerMediaOf(item, req.user) });
    }
  }
  const inGallery = canOpenPortfolio(req.user) || isGalleryViewer(req.user) || (await canEnterCreative(req.user));
  // a reviewer of the review panel (any department) opens the reel given to them — that one only, and blind (services/reelReview.js)
  const hasTask =
    mongoose.isValidObjectId(req.params.id) &&
    !!(await ReelReviewTask.exists({ itemId: req.params.id, reviewer: req.user._id, status: { $in: ['open', 'done'] } }));
  // …only while it is hers to review: open, or done and still changeable; in the gallery and not rejected (2026-12-17 — it was for ever)
  const reviewing = !inGallery && hasTask && (await reviewerMayPlay(req.params.id, req.user._id));
  if (!inGallery) {
    // these routes do not load the role's permissions (routes/artistPortfolioRoutes.js) — HR's come from them
    if (!Array.isArray(req.user?.permissions)) await new Promise((next) => attachRolePermissions(req, res, next));
    if (!reviewing && !mayOpenArtistTraining(req.user)) bad(res, 'The gallery is for the artists, the reviewers, Marketing and leadership.', 403);
  }
  if (!mongoose.isValidObjectId(req.params.id)) bad(res, 'That work was not found.', 404);
  const it = await PortfolioItem.findOne({ _id: req.params.id, status: { $in: ['published', 'rejected', ...SUBMISSION_STATES] } }).lean();
  // a rejected one: only the artists on it, the heads (training) and HR for an artist they see — for everyone else it is not in the
  // gallery; HR outside the gallery opens nothing else. One an artist sent / sent back to her: only its artists and the Creative
  // Director (admin) — never a reviewer, a colleague, Marketing or leadership (utils/portfolioSubmission.js)
  const allowed =
    !!it &&
    (it.status === 'rejected'
      ? (inGallery && mayOpenRejected(req.user, it)) || (await seesAnyOf(req, it.artistIds))
      : SUBMISSION_STATES.includes(it.status)
        ? mayManageGallery(req.user) || (canOpenPortfolio(req.user) && isCreditedOn(it, req.user?.employeeId))
        : inGallery || reviewing);
  if (!allowed) bad(res, 'That work is not in the gallery.', 404);
  // hers, waiting for the Creative Director: it plays for her once approved (utils/portfolioSubmission.js)
  if (!artistMayPlay(it) && !mayManageGallery(req.user)) bad(res, WAITING_PLAY_MESSAGE, 403);
  if (it.mediaType === 'video' && !it.portfolioThumbUrl) queueVideoThumbs([it]); // one that has none yet (it failed earlier, or is older)
  const out = { ...mediaViewFor(req.user, it, { hasTask }), stream: null, direct: null };
  if (secret()) {
    // bound to this login, for 2 hours: a copied address stops when the login does (utils/mediaProxy.js)
    const token = signMediaToken(it.fileUrl, { secret: secret(), viewer: idOf(req.user), ttlMs: PORTFOLIO_TOKEN_TTL_MS });
    out.stream = `/marketing/media/stream/${token}`;
    // the phone app takes a .mov straight from Dropbox too (utils/mediaProxy.js directPlayable); a browser gets it through the relay
    // …never to a blind reviewer: a Dropbox link carries the file's name (2026-12-17)
    const blind = hasTask && !mayManageGallery(req.user) && !isCreditedOn(it, req.user?.employeeId);
    if (!blind) out.direct = await directLinkFor(it.link, null, it.fileName, { app: fromPhoneApp(req) }).catch(() => null);
  }
  res.json(out);
});

// @route GET /api/artist-portfolio/items/:id/versions/:n/media — an EARLIER file of a video an artist sent (its history, the newest
// first — utils/portfolioSubmission.js), to play next to the new one: the Creative Director (admin) and the video's own artists only
// → { version, fileName, picture, stream, direct }
export const getVersionMedia = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) bad(res, 'That video was not found.', 404);
  const it = await PortfolioItem.findOne({ _id: req.params.id, status: { $in: ['published', 'rejected', ...SUBMISSION_STATES] } }).lean();
  const mayOpen = !!it && (mayManageGallery(req.user) || (canOpenPortfolio(req.user) && isCreditedOn(it, req.user?.employeeId)));
  if (!mayOpen) bad(res, 'That video was not found.', 404);
  if (!artistMayPlay(it) && !mayManageGallery(req.user)) bad(res, WAITING_PLAY_MESSAGE, 403);
  const n = Number.parseInt(req.params.n, 10);
  const v = Number.isInteger(n) && n >= 0 ? (it.versions ?? [])[n] : null;
  if (!v?.fileUrl) bad(res, 'That version was not found.', 404);
  const out = { version: v.version ?? 1, fileName: v.fileName ?? '', picture: v.portfolioThumbUrl ?? '', stream: null, direct: null };
  if (secret()) {
    out.stream = `/marketing/media/stream/${signMediaToken(v.fileUrl, { secret: secret(), viewer: idOf(req.user), ttlMs: PORTFOLIO_TOKEN_TTL_MS })}`;
    out.direct = await directLinkFor(v.link, null, v.fileName, { app: fromPhoneApp(req) }).catch(() => null);
  }
  res.json(out);
});
