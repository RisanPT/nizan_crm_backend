// /api/artist-portfolio — the artists' portfolio (rules: utils/artistPortfolio.js, utils/workReviewRules.js, utils/postCredit.js;
// loading: services/artistPortfolio.js).
//   The ARTIST (and assistant — role `artist` with an Employee): her works (finished = the Team N posts credited to her; raw = the
//   work's Dropbox folder; the client's review), photos from her phone into the work's Dropbox, colleagues' finished work (never the
//   client), her reviews, and reviewing colleagues' posts (never her own work).
//   The ARTIST HEAD (and the Creative Director, management): the works waiting for the head's review, and one artist's reviews — and
//   rejecting an artist's work for the portfolio (utils/portfolioRejection.js): she is told why, sends it again, it is accepted.
import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import Employee from '../models/Employee.js';
import Review from '../models/Review.js';
import User from '../models/User.js';
import WorkFootage from '../models/WorkFootage.js';
import ArtistWorkReview from '../models/ArtistWorkReview.js';
import PortfolioRejection from '../models/PortfolioRejection.js';
import PortfolioItem from '../models/PortfolioItem.js';
import { sentBackView } from '../utils/portfolioSubmission.js';
import { isPortfolioArtist, isWorkArtist, canHeadReview, canOpenPortfolio, mayManageGallery, isGalleryViewer } from '../utils/portfolioAccess.js';
import { monthDays, myWorkDays, othersFilter, othersPostView, myPostView, isPortfolioWork, artistSafeReview, filterFacets, OTHERS_PAGE_SIZE, GALLERY_SOURCES } from '../utils/artistPortfolio.js';
import { PARTS } from '../utils/workParts.js';
import { cleanReviewInput, peerReviewRefusal, headReviewRefusal, reviewOut, areaAverages, visibleReviews } from '../utils/workReviewRules.js';
import { parseInstagramHandle } from '../utils/instagramHandle.js';
import { reviewView, workScore, teamOfBooking } from '../utils/workReview.js';
import { footageState } from '../utils/workFootage.js';
import { eventDaysOf } from '../utils/crmCare.js';
import { todayIst, addDays } from '../utils/istDate.js';
import { photoTypeOf, MAX_PHOTOS_PER_DAY } from '../middleware/portfolioPhotoUpload.js';
import { myWorks, headerOf, rawFilesOf, workLabels, clientReviewsFilter, dayRange, oid, PORTFOLIO_BOOKING_FIELDS } from '../services/artistPortfolio.js';
import { creditQuietly, captionFilter } from '../services/postCredit.js';
import { aggregatePortfolioPosts, countPortfolioPosts, findPortfolioPost, findPortfolioPosts } from '../services/portfolioPosts.js';
import { canEnterCreative } from './contentController.js';
import { cancelReelTasks, panelReviewsOf } from '../services/reelReview.js';
import { syncWorkFolder, footageRecordFor } from './workFootageController.js';
import { dropboxEnabled, DropboxProblem, ensureFolder, listFolder, uploadFile } from '../services/dropbox.js';
import { folderOnRecord, recordFolders } from '../services/shootDropbox.js';
import { notify, NOTIFICATION_TYPES, getUserIdsByRoles } from '../utils/notify.js';
import { cleanRejection, cleanNote, checkDecision, resubmitRefusal, rejectionView, reasonsText, hideRejectedFilter, isRejectedPost, OPEN_REJECTION_STATES } from '../utils/portfolioRejection.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const bad = (res, message, status = 400) => {
  res.status(status);
  throw new Error(message);
};
const NO_PORTFOLIO = 'The portfolio is for the artists and assistants (a login linked to an artist\'s profile).';

const artistOnly = (req, res) => {
  if (!isPortfolioArtist(req.user)) bad(res, NO_PORTFOLIO, 403);
  return idOf(req.user.employeeId);
};
const portfolioOnly = (req, res) => {
  if (!canOpenPortfolio(req.user)) bad(res, NO_PORTFOLIO, 403);
};
/**
 * The gallery of every artist's work (Other Artists, the Artist Gallery): the portfolio's people, Marketing / the Creative Director, and
 * leadership (view only).
 */
const galleryOnly = async (req, res) => {
  if (!canOpenPortfolio(req.user) && !isGalleryViewer(req.user) && !(await canEnterCreative(req.user))) bad(res, NO_PORTFOLIO, 403);
};
const headOnly = (req, res) => {
  if (!canHeadReview(req.user)) bad(res, 'Only the Artist Head, the Creative Director or management can open this.', 403);
};
const monthOf = (req, res) => {
  const month = String(req.query.month ?? todayIst().slice(0, 7));
  const days = monthDays(month);
  if (!days) bad(res, 'Choose a month (YYYY-MM).');
  return { month, ...days };
};
const monthRange = (month) => {
  const d = monthDays(month);
  return dayRange(d.from, d.to);
};
const validId = (res, id, what = 'That work') => {
  if (!mongoose.isValidObjectId(id)) bad(res, `${what} was not found.`, 404);
  return id;
};

/** A booking she worked (the booking or a package — never as its driver), or 403/404. */
const myBooking = async (req, res, employeeId) => {
  validId(res, req.params.bookingId);
  const booking = await Booking.findById(req.params.bookingId).select(PORTFOLIO_BOOKING_FIELDS).lean();
  if (!booking) bad(res, 'That work was not found.', 404);
  if (!isWorkArtist(booking, employeeId) || !isPortfolioWork(booking)) bad(res, 'That is not one of your works.', 403);
  return booking;
};

// ── her portfolio ───────────────────────────────────────────────────────────

// @route GET /api/artist-portfolio/me?month=YYYY-MM|all — who she is, her figures, and her works of the month — or (all) every
// work she has done (her latest 500 bookings) — newest first
export const getMe = asyncHandler(async (req, res) => {
  const me = artistOnly(req, res);
  const today = todayIst();
  const m = req.query.month === 'all' ? { month: 'all', from: '', to: today } : monthOf(req, res);
  const [header, works] = await Promise.all([headerOf(me), myWorks(me, { from: m.from, to: m.to, today })]);
  res.json({ ...header, month: m.month, today, dropbox: dropboxEnabled(), works });
});

// @route PUT /api/artist-portfolio/me/instagram { instagram } — her Instagram handle (the posts tagging it are credited to her)
export const setMyInstagram = asyncHandler(async (req, res) => {
  const me = artistOnly(req, res);
  const ig = parseInstagramHandle(req.body?.instagram);
  if (!ig.ok) bad(res, ig.message);
  const emp = await Employee.findById(me).select('instagram');
  if (!emp) bad(res, 'Your artist profile was not found.', 404);
  if (ig.handle && (await Employee.exists({ instagram: ig.handle, _id: { $ne: emp._id } }))) bad(res, `@${ig.handle} is already on another artist's profile. Ask HR if it is yours.`, 409);
  const old = emp.instagram || '';
  emp.instagram = ig.handle;
  await emp.save();
  if (old !== ig.handle) await creditQuietly('an Instagram handle change', captionFilter([old, ig.handle]));
  res.json({ instagram: ig.handle });
});

// @route GET /api/artist-portfolio/posts?month= — every post credited to her (also the ones on no booking: studio shoots, tagged posts)
export const getMyPosts = asyncHandler(async (req, res) => {
  const me = artistOnly(req, res);
  const q = { artistIds: oid(me), status: 'published' };
  if (req.query.month) q.publishedDate = monthRange(monthOf(req, res).month);
  const [posts, emp] = await Promise.all([findPortfolioPosts(q, { limit: 300 }), Employee.findById(me).select('skills').lean()]);
  const as = { me, skills: new Map([[me, emp?.skills ?? []]]) };
  res.json({ posts: posts.map((p) => myPostView(p, as)) });
});

// @route GET /api/artist-portfolio/works/:bookingId — one of her works, all its days
export const getMyWork = asyncHandler(async (req, res) => {
  const me = artistOnly(req, res);
  const booking = await myBooking(req, res, me);
  const days = eventDaysOf(booking);
  const today = todayIst();
  const [w] = await myWorks(me, { from: days[0], to: days[days.length - 1], today, bookingId: idOf(booking._id) });
  if (!w) bad(res, 'This work\'s day has not come yet.', 409);
  res.json(w);
});

// @route GET /api/artist-portfolio/works/:bookingId/raw?day= — the raw files of one of her work days
export const getMyRaw = asyncHandler(async (req, res) => {
  const me = artistOnly(req, res);
  const booking = await myBooking(req, res, me);
  const days = myWorkDays(booking, me, { today: todayIst() });
  const day = String(req.query.day ?? days[days.length - 1] ?? '');
  if (!days.includes(day)) bad(res, 'That day is not one of your days on this work.');
  try {
    res.json(await rawFilesOf(booking, day, { id: me, name: req.user.name ?? '' }));
  } catch (e) {
    if (e instanceof DropboxProblem) bad(res, e.message, e.status === 429 ? 429 : 502);
    throw e;
  }
});

const safeName = (s) => String(s ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Artist';
const hhmmss = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(11, 19).replace(/:/g, '');

// @route POST /api/artist-portfolio/works/:bookingId/photos (multipart: photos[], day) — photos from her phone into the work's Dropbox
export const uploadMyPhotos = asyncHandler(async (req, res) => {
  const me = artistOnly(req, res);
  const booking = await myBooking(req, res, me);
  if (!dropboxEnabled()) bad(res, 'Dropbox is not connected on this server yet — put the photos in Dropbox yourself and paste the link on the work.', 409);
  const days = myWorkDays(booking, me, { today: todayIst() });
  const day = String(req.body?.day ?? days[days.length - 1] ?? '');
  if (!days.includes(day)) bad(res, 'That day is not one of your days on this work (photos go in once the day has come).');
  const files = req.files ?? [];
  if (!files.length) bad(res, 'Choose the photos to add.');
  const typed = files.map((f) => ({ f, type: photoTypeOf(f.buffer) }));
  const notPhotos = typed.filter((t) => !t.type).map((t) => t.f.originalname || 'a file');
  if (notPhotos.length) bad(res, `Not a photo: ${notPhotos.slice(0, 3).join(', ')}${notPhotos.length > 3 ? '…' : ''}. Only JPEG, PNG, WebP or HEIC photos — nothing was added.`, 415);
  const rec = await footageRecordFor(booking, day);
  const me_ = await Employee.findById(me).select('name').lean();
  const who = safeName(String(me_?.name ?? req.user.name ?? '').split(/\s+/)[0]);
  // her own folder of the day (Month → Artist → Bride; a Marketing shoot's makeup: its shoot's folder), kept on the day's record
  const { path } = await folderOnRecord(rec, booking, day, { id: me, name: me_?.name ?? req.user.name ?? '' });
  try {
    await ensureFolder(path);
    if (rec.isNew || rec.isModified('folders')) await rec.save();
    // the limit is the work DAY's: the photos in every folder of the day (each artist's, and one made before 2026-12-23)
    let already = 0;
    for (const f of recordFolders(rec)) already += (await listFolder(f.path)).filter((e) => (e['.tag'] ?? e.tag) === 'file' && /^Photo /.test(e.name ?? '')).length;
    if (already + files.length > MAX_PHOTOS_PER_DAY) bad(res, `A work day takes up to ${MAX_PHOTOS_PER_DAY} photos from the app — ${already} are in already. Put the rest in through "Upload videos".`);
    const stamp = hhmmss();
    let n = 0;
    for (const { f, type } of typed) {
      n += 1;
      await uploadFile(`${path}/Photo ${day} ${who} ${stamp}-${n}.${type}`, f.buffer);
      f.buffer = null; // let it go: one photo in memory at a time
    }
    await syncWorkFolder(booking, day, req.user);
  } catch (e) {
    if (e instanceof DropboxProblem) bad(res, e.message, e.status === 429 ? 429 : 502);
    throw e;
  }
  res.status(201).json({ added: files.length, day });
});

// @route POST /api/artist-portfolio/works/:bookingId/resubmit { note } — she sends her rejected work again: after adding better photos
// (or a link) to the work, or saying what she changed. It goes back to the Artist Head's queue; the heads are told.
export const resubmitMyWork = asyncHandler(async (req, res) => {
  const me = artistOnly(req, res);
  const booking = await myBooking(req, res, me);
  const current = await PortfolioRejection.findOne({ bookingId: booking._id, artistId: oid(me) }).lean();
  // new files in the work's Dropbox folder (her photos sync it) or a link handed in since it was rejected
  // …on HER days of it: a file that was not there when it was rejected, or a link she handed in since — not any change by anyone, as a
  // folder sync (2026-12-17). A file's own date is no guide: a photo dropped into Dropbox keeps its camera date.
  const since = current?.rejectedAt ?? null;
  let changedSince = false;
  if (since && Array.isArray(current.filesAtReject)) {
    const before = new Set(current.filesAtReject);
    const recs = await WorkFootage.find({ bookingId: booking._id, day: { $in: myWorkDays(booking, me, { today: todayIst() }) } }).select('files links').lean();
    changedSince = recs.some(
      (r) => (r.files ?? []).some((f) => f?.name && !before.has(f.name)) || (r.links ?? []).some((l) => idOf(l.addedBy) === idOf(req.user._id) && l.addedAt && new Date(l.addedAt) > since),
    );
  } else if (since) {
    changedSince = !!(await WorkFootage.exists({ bookingId: booking._id, updatedAt: { $gt: since } }));
  }
  const refusal = resubmitRefusal({ current, changedSince, note: req.body?.note ?? '' });
  if (refusal) bad(res, refusal.message, refusal.status);
  const note = String(req.body?.note ?? '').trim();
  const now = new Date();
  const saved = await PortfolioRejection.findOneAndUpdate(
    { _id: current._id, state: 'rejected' },
    {
      $set: { state: 'resubmitted', resubmittedAt: now, resubmitNote: note },
      $push: { history: { $each: [{ at: now, action: 'resubmitted', byUser: req.user._id, byName: req.user.name ?? '', note }], $slice: -50 } },
    },
    { new: true },
  ).lean();
  if (!saved) bad(res, 'This work changed meanwhile — open it again.', 409);
  try {
    // the one who rejected it, and the Artist Heads
    // the Artist Heads — by role, or a login marked as one (2026-12-17: those were left out)
    const flagged = (await User.find({ artistHead: true, active: { $ne: false } }).select('_id').lean()).map((u) => String(u._id));
    const heads = [...(await getUserIdsByRoles(['artist_head'])).map(String), ...flagged];
    await notify({
      recipients: [...new Set([...(saved.rejectedBy ? [String(saved.rejectedBy)] : []), ...heads])],
      type: NOTIFICATION_TYPES.ARTIST_WORK_RESUBMITTED,
      title: 'Work sent again',
      body: `${req.user.name || 'An artist'} sent her work${booking.customerName ? ` for ${booking.customerName}` : ''} again${note ? `: "${note}"` : ''}. Check it in Review Work.`,
      link: '/artist-head/reviews',
      createdBy: req.user._id,
      excludeUserId: req.user._id,
    });
  } catch (e) {
    console.error('[portfolio] could not tell the heads about a work sent again:', e?.message ?? e);
  }
  res.json({ rejection: rejectionView(saved) });
});

// ── other artists ───────────────────────────────────────────────────────────

/** The works rejected and not yet accepted again ({ bookingId, artistId } — as ObjectIds, for a query). */
const openRejections = () => PortfolioRejection.find({ state: { $in: OPEN_REJECTION_STATES } }).select('bookingId artistId').limit(5000).lean();

// @route GET /api/artist-portfolio/others?artist=&look=&district=&month=&page= — colleagues' finished work (never the client)
export const getOthers = asyncHandler(async (req, res) => {
  await galleryOnly(req, res);
  const source = String(req.query.source ?? '').trim();
  if (!GALLERY_SOURCES.includes(source)) bad(res, 'Choose Instagram or Dropbox.');
  // scope=gallery — the Artist Gallery's own view (everyone's work, with the work it shows) for those who see the whole gallery: not a
  // plain artist, whose Other Artists never shows her own posts, the booking or the title
  const wide = req.query.scope === 'gallery' && (!isPortfolioArtist(req.user) || mayManageGallery(req.user));
  const me = isPortfolioArtist(req.user) && !wide ? idOf(req.user.employeeId) : '';
  const artist = String(req.query.artist ?? '').trim();
  if (artist) validId(res, artist, 'That artist');
  const month = String(req.query.month ?? '').trim();
  if (month && !monthDays(month)) bad(res, 'Choose a month (YYYY-MM).');
  const work = wide ? String(req.query.work ?? '').trim() : '';
  if (work) validId(res, work, 'That work');
  const part = String(req.query.part ?? '').trim();
  if (part && !PARTS.includes(part)) bad(res, 'Choose Makeup, Hair or Saree draping.');
  const page = Math.max(1, Math.min(200, Number.parseInt(req.query.page, 10) || 1));
  const shown = othersFilter({ me, artist, look: String(req.query.look ?? ''), district: String(req.query.district ?? ''), month, work, part }, { oid, monthRange });
  // a rejected work is out of the portfolio for everyone but the reviewers above the artists (who see it, marked)
  const open = await openRejections();
  const seesRejected = canHeadReview(req.user) || mayManageGallery(req.user);
  const hide = seesRejected ? null : hideRejectedFilter(open);
  const filter = hide ? { $and: [shown, hide] } : shown;
  const [total, posts] = await Promise.all([
    countPortfolioPosts(filter, { source }),
    findPortfolioPosts(filter, {
      source,
      skip: (page - 1) * OTHERS_PAGE_SIZE,
      limit: OTHERS_PAGE_SIZE,
      project: { contentType: 1, mediaType: 1, permalink: 1, thumbUrl: 1, igPictureUrl: 1, portfolioThumbUrl: 1, publishedDate: 1, scheduledDate: 1, metrics: 1, workTags: 1, artistIds: 1, credits: 1, source: 1, fileName: 1, bookingId: 1, title: 1, workDay: 1, version: 1, 'post.state': 1, 'post.permalink': 1 },
    }),
  ]);
  const ids = [...new Set(posts.flatMap((p) => (p.artistIds ?? []).map(idOf)))];
  // the brides — the gallery's own view only
  const bookingIds = wide ? [...new Set(posts.map((p) => idOf(p.bookingId)).filter((id) => mongoose.isValidObjectId(id)))] : [];
  const [people, mine, brides] = await Promise.all([
    ids.length ? Employee.find({ _id: { $in: ids } }).select('name skills profileImage').lean() : [],
    posts.length ? ArtistWorkReview.find({ kind: 'peer', byUser: req.user._id, postId: { $in: posts.map((p) => p._id) } }).select('postId artistId ratings.overall').lean() : [],
    bookingIds.length ? Booking.find({ _id: { $in: bookingIds } }).select('customerName').lean() : [],
  ]);
  const names = new Map(people.map((e) => [idOf(e), e.name]));
  const skills = new Map(people.map((e) => [idOf(e), e.skills ?? []]));
  const photos = new Map(people.map((e) => [idOf(e), e.profileImage ?? '']));
  const clients = new Map(brides.map((b) => [idOf(b), String(b.customerName ?? '').trim()]));
  res.json({
    page,
    pageSize: OTHERS_PAGE_SIZE,
    total,
    posts: posts.map((p) => ({
      ...othersPostView(p, names, { withWork: wide, clients, skills, photos, myReviews: mine.filter((r) => idOf(r.postId) === idOf(p)).map((r) => ({ artistId: idOf(r.artistId), overall: r.ratings?.overall ?? null })) }),
      ...(seesRejected && isRejectedPost(p, open) ? { rejected: true } : {}),
    })),
  });
});

// @route GET /api/artist-portfolio/reels?page= — the artist login's first screen (the user, 2026-12-09): every artist's finished
// VIDEOS, full screen one after another, the LAST UPLOADED FIRST (when it was added to the gallery — not the work's day). Her own and
// her colleagues' alike (`mine` marks hers), each as Other Artists shows it: never the bride, the booking or the file's own name.
// Only the Dropbox videos (the player cannot play an Instagram post or a photo); a work under an open rejection is left out for everyone.
// "Last uploaded" = when it went into the gallery (liveAt — an approved new version comes back to the top), else (older ones, which
// have none) when it was added.
// An artist's page 1 STARTS with her own videos the Creative Director sent back to her (locked: blurred, with why, till a new version
// is approved — utils/portfolioSubmission.js); nobody else ever gets them.
export const REELS_PAGE_SIZE = 12;
export const MAX_LOCKED_REELS = 10;
export const getReels = asyncHandler(async (req, res) => {
  await galleryOnly(req, res);
  const me = isPortfolioArtist(req.user) ? idOf(req.user.employeeId) : '';
  const page = Math.max(1, Math.min(200, Number.parseInt(req.query.page, 10) || 1));
  const shown = { status: 'published', mediaType: 'video', 'artistIds.0': { $exists: true } };
  const hide = hideRejectedFilter(await openRejections());
  const posts = await findPortfolioPosts(hide ? { $and: [shown, hide] } : shown, {
    source: 'dropbox',
    addFields: { reelAt: { $ifNull: ['$liveAt', '$createdAt'] } },
    sort: { reelAt: -1, _id: -1 },
    skip: (page - 1) * REELS_PAGE_SIZE,
    limit: REELS_PAGE_SIZE + 1, // one more: is there a next page
    project: { contentType: 1, mediaType: 1, permalink: 1, thumbUrl: 1, portfolioThumbUrl: 1, publishedDate: 1, workTags: 1, artistIds: 1, credits: 1, source: 1, version: 1, 'post.state': 1, 'post.permalink': 1 },
  });
  const hasMore = posts.length > REELS_PAGE_SIZE;
  const list = posts.slice(0, REELS_PAGE_SIZE);
  const locked =
    me && page === 1
      ? await PortfolioItem.find({ status: 'returned', mediaType: 'video', artistIds: oid(me) }).sort({ 'sentBack.at': -1, _id: -1 }).limit(MAX_LOCKED_REELS).lean()
      : [];
  const ids = [...new Set([...list, ...locked].flatMap((p) => (p.artistIds ?? []).map(idOf)))];
  const people = ids.length ? await Employee.find({ _id: { $in: ids } }).select('name skills profileImage').lean() : [];
  const names = new Map(people.map((e) => [idOf(e), e.name]));
  const skills = new Map(people.map((e) => [idOf(e), e.skills ?? []]));
  const photos = new Map(people.map((e) => [idOf(e), e.profileImage ?? '']));
  res.json({
    page,
    pageSize: REELS_PAGE_SIZE,
    hasMore,
    posts: [
      ...locked.map((p) => {
        const { fileName, ...view } = othersPostView({ ...p, source: 'dropbox' }, names, { skills, photos });
        // hers: the work and the day, for her new version
        return { ...view, mine: true, locked: true, version: p.version ?? 1, title: p.title ?? '', bookingId: idOf(p.bookingId), workDay: p.workDay || '', sentBack: sentBackView(p.sentBack) };
      }),
      ...list.map((p) => {
        const { fileName, ...view } = othersPostView(p, names, { skills, photos }); // never the file's own name: it may carry the bride's
        return { ...view, mine: Boolean(me) && (p.artistIds ?? []).some((a) => idOf(a) === me) };
      }),
    ],
  });
});

// @route GET /api/artist-portfolio/artists — the artists for the filter: name, photo, handle and how many posts (nothing else)
// @route GET /api/artist-portfolio/filters — what the Other Artists filters can offer: the looks, districts and months that have posts
export const getFilters = asyncHandler(async (req, res) => {
  await galleryOnly(req, res);
  const match = { status: 'published', 'artistIds.0': { $exists: true } };
  const [tags, parts, months] = await Promise.all([
    aggregatePortfolioPosts(match, [{ $unwind: '$workTags' }, { $group: { _id: '$workTags', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 300 }]),
    // how many works have each part credited (a work counted once per part)
    aggregatePortfolioPosts(match, [{ $unwind: '$credits' }, { $group: { _id: { w: '$_id', part: '$credits.part' } } }, { $group: { _id: '$_id.part', n: { $sum: 1 } } }]),
    aggregatePortfolioPosts(match, [{ $match: { publishedDate: { $ne: null } } }, { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$publishedDate', timezone: 'Asia/Kolkata' } }, n: { $sum: 1 } } }, { $sort: { _id: -1 } }, { $limit: 36 }]),
  ]);
  res.json(filterFacets(tags, months, parts));
});

export const getArtists = asyncHandler(async (req, res) => {
  await galleryOnly(req, res);
  const [people, counts] = await Promise.all([
    Employee.find({ artistRole: { $in: ['artist', 'assistant'] }, status: { $ne: 'inactive' } }).select('name profileImage instagram artistRole skills').sort({ name: 1 }).limit(500).lean(),
    aggregatePortfolioPosts({ status: 'published', 'artistIds.0': { $exists: true } }, [{ $unwind: '$artistIds' }, { $group: { _id: '$artistIds', n: { $sum: 1 } } }]),
  ]);
  const n = new Map(counts.map((c) => [idOf(c._id), c.n]));
  res.json({ artists: people.map((e) => ({ id: idOf(e), name: e.name, photo: e.profileImage ?? '', instagram: e.instagram ?? '', artistRole: e.artistRole ?? '', skills: e.skills ?? [], posts: n.get(idOf(e)) ?? 0 })) });
});

// ── reviews ─────────────────────────────────────────────────────────────────

/** Write (or change) one review; → { review, created }. */
const saveReview = async ({ key, value, by }) => {
  const existing = await ArtistWorkReview.findOne(key);
  if (existing) {
    existing.ratings = value.ratings;
    existing.wentWell = value.wentWell;
    existing.improve = value.improve;
    existing.byName = by.name;
    await existing.save();
    return { review: existing.toObject(), created: false };
  }
  const review = await ArtistWorkReview.create({ ...key, ...value, byEmployee: by.employeeId ?? null, byName: by.name });
  return { review: review.toObject(), created: true };
};

// @route PUT /api/artist-portfolio/others/:postId/reviews/:artistId { ratings, wentWell, improve } — her review of a colleague's post
// (the colleague never sees it: only the Artist Head, the Creative Director and management)
export const putPeerReview = asyncHandler(async (req, res) => {
  const me = artistOnly(req, res);
  validId(res, req.params.postId, 'That post');
  validId(res, req.params.artistId, 'That artist');
  const post = await findPortfolioPost(req.params.postId, 'status artistIds bookingId');
  const refusal = peerReviewRefusal({ post, employeeId: me, artistId: req.params.artistId });
  if (refusal) bad(res, refusal.message, refusal.status);
  // out of the portfolio while any artist credited on it has her work of that booking rejected (nobody but the reviewers sees it)
  if (post.bookingId && (await PortfolioRejection.exists({ bookingId: post.bookingId, artistId: { $in: (post.artistIds ?? []).map(oid) }, state: { $in: OPEN_REJECTION_STATES } }))) {
    bad(res, 'This work was rejected and sent back to the artist — it is not open for reviews now.', 409);
  }
  const v = cleanReviewInput(req.body);
  if (!v.ok) bad(res, v.message);
  const key = { kind: 'peer', byUser: req.user._id, artistId: oid(req.params.artistId), bookingId: null, postId: post._id };
  const { review } = await saveReview({ key, value: v.value, by: { name: req.user.name ?? '', employeeId: me } });
  res.json(reviewOut(review));
});

/** The client's reviews of [employeeId]'s works, as she sees them (no internal notes). */
const clientReviewsOf = async (employeeId) => {
  const rows = await Review.find(clientReviewsFilter(employeeId)).select('-token -flagHistory -customerPhone -autoMessageId -autoSendError -managerComments').sort({ submittedAt: -1 }).limit(100).lean();
  return rows.map((r) => ({ bookingId: r.booking ? idOf(r.booking) : null, client: r.brideName ?? '', day: r.weddingDate ? new Date(new Date(r.weddingDate).getTime() + 5.5 * 3600e3).toISOString().slice(0, 10) : '', score: workScore(r), review: artistSafeReview(reviewView(r)) }));
};

const withLabels = async (reviews) => {
  const labels = await workLabels(reviews.map((r) => r.bookingId));
  return reviews.map((r) => ({ ...reviewOut(r), work: r.bookingId ? labels.get(idOf(r.bookingId)) ?? null : null }));
};

// @route GET /api/artist-portfolio/reviews — her Reviews tab: the clients' and the head's (never what colleagues wrote of her)
export const getMyReviews = asyncHandler(async (req, res) => {
  const me = artistOnly(req, res);
  const [client, written, panel] = await Promise.all([
    clientReviewsOf(me),
    ArtistWorkReview.find({ artistId: oid(me), kind: 'head' }).sort({ updatedAt: -1 }).limit(200).lean(),
    panelReviewsOf(me), // the review panel's — with each reviewer's full name (the user, 2026-12-09)
  ]);
  const shown = visibleReviews(written, { viewer: req.user, artistId: me });
  const head = shown.filter((r) => r.kind === 'head');
  const scores = client.map((c) => c.score).filter((s) => s > 0);
  res.json({
    client,
    head: await withLabels(head),
    panel: panel.panel,
    averages: { client: scores.length ? Math.round((scores.reduce((t, s) => t + s, 0) / scores.length) * 10) / 10 : null, head: areaAverages(head), panel: panel.average },
  });
});

// ── the Artist Head ─────────────────────────────────────────────────────────

const tellArtist = async (artistId, { byName, client, overall }) => {
  const users = await User.find({ employeeId: artistId, active: { $ne: false } }).select('_id').lean();
  if (!users.length) return;
  await notify({
    recipients: users.map((u) => u._id),
    type: NOTIFICATION_TYPES.ARTIST_WORK_REVIEWED,
    title: 'Your work was reviewed',
    body: `${byName || 'The Artist Head'} reviewed your work${client ? ` for ${client}` : ''}: ${overall}★. It is in your portfolio → Reviews.`,
    link: '/portfolio?tab=reviews',
  });
};

// @route PUT /api/artist-portfolio/head/works/:bookingId/reviews/:artistId — the head's review of one artist on a work (she sees it)
export const putHeadReview = asyncHandler(async (req, res) => {
  headOnly(req, res);
  validId(res, req.params.bookingId);
  validId(res, req.params.artistId, 'That artist');
  const booking = await Booking.findById(req.params.bookingId).select(PORTFOLIO_BOOKING_FIELDS).lean();
  if (!booking) bad(res, 'That work was not found.', 404);
  const refusal = headReviewRefusal({ user: req.user, booking, artistId: req.params.artistId });
  if (refusal) bad(res, refusal.message, refusal.status);
  // a work that happened and is in the portfolio — not a future, cancelled or postponed one (2026-12-17), as for a rejection
  if (!isPortfolioWork(booking) || !eventDaysOf(booking).some((d) => d <= todayIst())) bad(res, 'That work is not in the portfolio (it has not happened yet, or it was cancelled or postponed).', 409);
  const v = cleanReviewInput(req.body);
  if (!v.ok) bad(res, v.message);
  const key = { kind: 'head', byUser: req.user._id, artistId: oid(req.params.artistId), bookingId: booking._id, postId: null };
  const { review, created } = await saveReview({ key, value: v.value, by: { name: req.user.name ?? '', employeeId: req.user.employeeId ?? null } });
  if (created) {
    try {
      await tellArtist(req.params.artistId, { byName: req.user.name, client: booking.customerName, overall: v.value.ratings.overall });
    } catch (e) {
      console.error('[portfolio] could not tell the artist about the review:', e?.message ?? e);
    }
  }
  res.json(reviewOut(review));
});

/** Tell the artist [artistId] (her logins) about her work. */
const tellArtistAbout = async (artistId, { type, title, body, createdBy }) => {
  const users = await User.find({ employeeId: artistId, active: { $ne: false } }).select('_id').lean();
  if (!users.length) return;
  await notify({ recipients: users.map((u) => u._id), type, title, body, link: '/portfolio?tab=works', createdBy });
};

// @route PUT /api/artist-portfolio/head/works/:bookingId/rejection/:artistId { decision: 'reject', reasons[], note } | { decision:
// 'accept', note } — the Artist Head (Creative Director, management) rejects one artist's work for the portfolio — never her own — or
// accepts it again. She is told either way.
export const putRejection = asyncHandler(async (req, res) => {
  headOnly(req, res);
  validId(res, req.params.bookingId);
  validId(res, req.params.artistId, 'That artist');
  const artistId = String(req.params.artistId);
  if (idOf(req.user?.employeeId) && idOf(req.user.employeeId) === artistId) bad(res, 'You cannot reject or accept your own work.', 403);
  const booking = await Booking.findById(req.params.bookingId).select(PORTFOLIO_BOOKING_FIELDS).lean();
  if (!booking) bad(res, 'That work was not found.', 404);
  const decision = String(req.body?.decision ?? '');
  // accepting one again closes it even when she has left the booking since, or it was cancelled / postponed — else it stayed open for
  // good, keeping her videos of it hidden from everyone (2026-12-17)
  const closing = decision === 'accept';
  const refusal = headReviewRefusal({ user: req.user, booking, artistId, closing });
  if (refusal) bad(res, refusal.message, refusal.status);
  if (!closing && (!isPortfolioWork(booking) || !eventDaysOf(booking).some((d) => d <= todayIst()))) bad(res, 'That work is not in the portfolio (it has not happened yet, or it was cancelled or postponed).', 409);
  const current = await PortfolioRejection.findOne({ bookingId: booking._id, artistId: oid(artistId) }).lean();
  const allowed = checkDecision({ current, decision });
  if (!allowed.ok) bad(res, allowed.message, allowed.status);
  const now = new Date();
  const byName = req.user.name ?? '';
  let saved = null;
  if (decision === 'reject') {
    const v = cleanRejection(req.body);
    if (!v.ok) bad(res, v.message, v.status);
    const { reasons, note } = v.value;
    const entry = { at: now, action: 'rejected', byUser: req.user._id, byName, reasons, note };
    // what was in her days' folders now: her "better photos" are the files not among these (resubmitMyWork)
    const herRecs = await WorkFootage.find({ bookingId: booking._id, day: { $in: myWorkDays(booking, artistId, { today: todayIst() }) } }).select('files.name').lean();
    const filesAtReject = [...new Set(herRecs.flatMap((r) => (r.files ?? []).map((f) => f?.name).filter(Boolean)))].slice(0, 2000);
    const set = { state: 'rejected', reasons, note, rejectedAt: now, rejectedBy: req.user._id, rejectedByName: byName, resubmittedAt: null, resubmitNote: '', decidedAt: null, decidedByName: '', filesAtReject };
    if (current) {
      // only from the state it was read in: two heads at once do not both reject
      saved = await PortfolioRejection.findOneAndUpdate({ _id: current._id, state: current.state }, { $set: set, $inc: { round: 1 }, $push: { history: { $each: [entry], $slice: -50 } } }, { new: true }).lean();
    } else {
      try {
        saved = (await PortfolioRejection.create({ bookingId: booking._id, artistId: oid(artistId), ...set, round: 1, history: [entry] })).toObject();
      } catch (e) {
        if (e?.code !== 11000) throw e;
      }
    }
    if (!saved) bad(res, 'Someone changed this work meanwhile — open it again.', 409);
    // its videos leave Reels and the gallery while it is rejected: their open panel reviews stop (2026-12-17)
    const reels = await PortfolioItem.find({ bookingId: booking._id, artistIds: oid(artistId), status: 'published' }).select('_id').lean();
    for (const r of reels) await cancelReelTasks(r._id, 'work rejected').catch(() => {});
    try {
      await tellArtistAbout(artistId, {
        type: NOTIFICATION_TYPES.ARTIST_WORK_REJECTED,
        title: 'Your work was rejected',
        body: `${byName || 'The Artist Head'} rejected your work${booking.customerName ? ` for ${booking.customerName}` : ''}: ${reasonsText(reasons)}${note ? ` — "${note}"` : ''}. Add better photos and send it again from your portfolio.`,
        createdBy: req.user._id,
      });
    } catch (e) {
      console.error('[portfolio] could not tell the artist about the rejection:', e?.message ?? e);
    }
  } else {
    const n = cleanNote(req.body?.note);
    if (!n.ok) bad(res, n.message, n.status);
    saved = await PortfolioRejection.findOneAndUpdate(
      { _id: current._id, state: current.state },
      { $set: { state: 'accepted', decidedAt: now, decidedByName: byName }, $push: { history: { $each: [{ at: now, action: 'accepted', byUser: req.user._id, byName, note: n.value }], $slice: -50 } } },
      { new: true },
    ).lean();
    if (!saved) bad(res, 'Someone changed this work meanwhile — open it again.', 409);
    try {
      await tellArtistAbout(artistId, {
        type: NOTIFICATION_TYPES.ARTIST_WORK_ACCEPTED,
        title: 'Your work is back in the portfolio',
        body: `${byName || 'The Artist Head'} accepted your work${booking.customerName ? ` for ${booking.customerName}` : ''}${n.value ? `: "${n.value}"` : ''}.`,
        createdBy: req.user._id,
      });
    } catch (e) {
      console.error('[portfolio] could not tell the artist about the acceptance:', e?.message ?? e);
    }
  }
  res.json({ rejection: rejectionView(saved) });
});

// @route GET /api/artist-portfolio/head/queue?from&to — works waiting for the head's review (oldest first), with who still owes the
// raw files — and, whatever their day, the works rejected and not yet accepted again (the ones sent again first)
export const getHeadQueue = asyncHandler(async (req, res) => {
  headOnly(req, res);
  const today = todayIst();
  const to = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to ?? '')) ? String(req.query.to) : today;
  const from = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from ?? '')) ? String(req.query.from) : addDays(to, -14);
  if (to < from) bad(res, 'The end date is before the start date.');
  const open = await PortfolioRejection.find({ state: { $in: OPEN_REJECTION_STATES } }).limit(2000).lean();
  const openBookings = new Set(open.map((r) => idOf(r.bookingId)));
  const bookings = await Booking.find({
    $or: [
      { selectedDates: { $elemMatch: { $gte: from, $lte: `${to}￿` } } },
      { 'bookingItems.selectedDates': { $elemMatch: { $gte: from, $lte: `${to}￿` } } },
      { selectedDates: { $size: 0 }, bookingDate: dayRange(from, to) },
      ...(openBookings.size ? [{ _id: { $in: [...openBookings].map(oid) } }] : []),
    ],
  })
    .select(PORTFOLIO_BOOKING_FIELDS)
    .limit(1000)
    .lean();
  // a reviewer who is an artist herself (the Creative Director, an Artist Head on the team) never reviews a booking she worked: another
  // head reviews its artists (utils/workReviewRules.js headReviewRefusal) — the whole work is left out (2026-12-17)
  const meId = idOf(req.user?.employeeId);
  const daysOf = (b) => {
    const inWindow = eventDaysOf(b).filter((d) => d >= from && d <= to && d <= today);
    // a rejected work from before the window: its days so far
    return inWindow.length || !openBookings.has(idOf(b)) ? inWindow : eventDaysOf(b).filter((d) => d <= today);
  };
  // an open rejection stays here to be closed (accepted) even when its artist has left the booking, or the booking was cancelled /
  // postponed since — else her videos of it stayed hidden for good (2026-12-17)
  const rejectedOn = (bid) => new Set(open.filter((r) => idOf(r.bookingId) === bid).map((r) => idOf(r.artistId)));
  const goneIds = new Set();
  const listed = bookings
    .filter((b) => !(meId && teamOfBooking(b).some((m) => m.id === meId)) && (isPortfolioWork(b) || openBookings.has(idOf(b))))
    .map((b) => {
      const live = isPortfolioWork(b);
      const rej = rejectedOn(idOf(b));
      const team = teamOfBooking(b).filter((m) => m.id && (live || rej.has(m.id)));
      const gone = [...rej].filter((id) => !team.some((m) => m.id === id));
      for (const id of gone) goneIds.add(id);
      return { b, live, days: daysOf(b), team, gone };
    });
  const goneNames = new Map((goneIds.size ? await Employee.find({ _id: { $in: [...goneIds].map(oid) } }).select('name').lean() : []).map((e) => [idOf(e), e.name ?? '']));
  const works = listed
    .map((w) => ({ ...w, team: [...w.team, ...w.gone.map((id) => ({ id, name: goneNames.get(id) ?? '', role: 'Not on this booking now', gone: true }))] }))
    .filter((w) => w.days.length && w.team.length);
  const ids = works.map((w) => w.b._id);
  const [reviews, footage, posts] = await Promise.all([
    ids.length ? ArtistWorkReview.find({ bookingId: { $in: ids } }).lean() : [],
    ids.length ? WorkFootage.find({ bookingId: { $in: ids } }).select('bookingId day links files').lean() : [],
    ids.length ? aggregatePortfolioPosts({ bookingId: { $in: ids }, status: 'published' }, [{ $group: { _id: '$bookingId', n: { $sum: 1 } } }]) : [],
  ]);
  const postsBy = new Map(posts.map((p) => [idOf(p._id), p.n]));
  const me = idOf(req.user?._id);
  const items = works
    .map(({ b, days, team, live }) => {
      const bid = idOf(b);
      const mine = reviews.filter((r) => idOf(r.bookingId) === bid);
      const artists = team.map((m) => {
        const heads = mine.filter((x) => x.kind === 'head' && idOf(x.artistId) === m.id);
        // HER review ("Your review" / "Change review") — each head writes her own; another head's is only named (2026-12-17: the
        // Artist Head saw management's stars as hers, and saving made a second review)
        const own = heads.find((x) => idOf(x.byUser) === me) ?? null;
        return {
          id: m.id,
          name: m.name,
          role: m.role,
          ...(m.gone ? { gone: true } : {}),
          headReview: own ? reviewOut(own) : null,
          reviewedBy: [...new Set(heads.filter((x) => x !== own).map((x) => x.byName ?? '').filter(Boolean))],
          // to look at: nobody of the heads reviewed her on it yet (a work in the portfolio, she is on it)
          unreviewed: live && !m.gone && !heads.length,
          rejection: rejectionView(open.find((r) => idOf(r.bookingId) === bid && idOf(r.artistId) === m.id) ?? null),
        };
      });
      const rawOwed = days.filter((d) => footageState(footage.find((f) => idOf(f.bookingId) === bid && f.day === d)) === 'waiting');
      return {
        bookingId: bid,
        client: b.customerName ?? '',
        services: [b.service, ...(b.bookingItems ?? []).map((i) => i?.service)].filter(Boolean).slice(0, 3),
        place: b.district ?? '',
        days,
        artists,
        rawOwed,
        posts: postsBy.get(bid) ?? 0,
        // to look at: no head's review yet, or sent again after a rejection
        waiting: artists.filter((a) => a.unreviewed || a.rejection?.state === 'resubmitted').length,
        resubmitted: artists.filter((a) => a.rejection?.state === 'resubmitted').length,
        // rejected, waiting for the artist
        rejected: artists.filter((a) => a.rejection?.state === 'rejected').length,
      };
    })
    .filter((w) => w.waiting > 0 || w.rejected > 0)
    .sort((x, y) => Number(y.resubmitted > 0) - Number(x.resubmitted > 0) || (x.days[0] ?? '').localeCompare(y.days[0] ?? ''));
  res.json({ from, to, items });
});

// @route GET /api/artist-portfolio/head/artist/:employeeId — one artist's reviews: the clients', the head's and her colleagues'
export const getHeadArtist = asyncHandler(async (req, res) => {
  headOnly(req, res);
  const artistId = validId(res, req.params.employeeId, 'That artist');
  const emp = await Employee.findById(artistId).select('name profileImage instagram artistRole').lean();
  if (!emp) bad(res, 'That artist was not found.', 404);
  const [client, written, panel] = await Promise.all([clientReviewsOf(artistId), ArtistWorkReview.find({ artistId: oid(artistId) }).sort({ updatedAt: -1 }).limit(300).lean(), panelReviewsOf(artistId)]);
  // her own page, opened by a reviewer who is an artist too: what colleagues wrote of her stays hidden from her, as for every artist
  const own = !!idOf(req.user?.employeeId) && idOf(req.user.employeeId) === String(artistId);
  const by = (k) => (own && k === 'peer' ? [] : written.filter((r) => r.kind === k));
  const scores = client.map((c) => c.score).filter((s) => s > 0);
  res.json({
    artist: { id: idOf(emp), name: emp.name, photo: emp.profileImage ?? '', instagram: emp.instagram ?? '', artistRole: emp.artistRole ?? '' },
    client,
    head: await withLabels(by('head')),
    peer: await withLabels(by('peer')),
    panel: panel.panel,
    averages: { client: scores.length ? Math.round((scores.reduce((t, s) => t + s, 0) / scores.length) * 10) / 10 : null, head: areaAverages(by('head')), peer: areaAverages(by('peer')), panel: panel.average },
  });
});

