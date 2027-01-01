// The artists' portfolio, against the database (the rules: utils/artistPortfolio.js, utils/workReviewRules.js, utils/postCredit.js).
import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import Employee from '../models/Employee.js';
import Review from '../models/Review.js';
import WorkFootage from '../models/WorkFootage.js';
import ArtistWorkReview from '../models/ArtistWorkReview.js';
import PortfolioRejection from '../models/PortfolioRejection.js';
import { WORK_BOOKING_FIELDS, reviewsOfBookings } from './workQuality.js';
import { reviewView, workScore, teamOfBooking } from '../utils/workReview.js';
import { myWorkDays, photosDue, artistSafeReview, myPostView } from '../utils/artistPortfolio.js';
import { fileLabel, folderLabel, footageState, footageFiles, sizeLabel } from '../utils/workFootage.js';
import { keptFolder, recordFolders, workFolderNow, workFolderOf } from './shootDropbox.js';
import { collectUploads } from './uploadPages.js';
import { reviewOut } from '../utils/workReviewRules.js';
import { OPEN_REJECTION_STATES, itemRejectionView, rejectionView } from '../utils/portfolioRejection.js';
import { SUBMISSION_STATES, lookView, sentBackView } from '../utils/portfolioSubmission.js';
import { guessParts } from '../utils/workParts.js';
import PortfolioItem from '../models/PortfolioItem.js';
import { eventDaysOf } from '../utils/crmCare.js';
import { istStart, istEnd } from '../utils/istDate.js';
import { dropboxEnabled, dropboxRoot, listFolder, temporaryLink } from './dropbox.js';
import { countPortfolioPosts, findPortfolioPosts } from './portfolioPosts.js';
import { isOwnProfilePhoto } from '../utils/storyRules.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
export const oid = (v) => new mongoose.Types.ObjectId(String(v));

/**
 * Where a video sent from her work stands, for her (utils/portfolioSubmission.js): waiting for the Creative Director, or sent back — and
 * why; what it shows (the full look / one part); byMe = she sent it (only the sender takes it back). [me] = her employee id.
 */
export const submissionReviewView = (p, me = '') => ({
  state: p.status,
  version: p.version ?? 1,
  title: p.title ?? '',
  sentBack: sentBackView(p.status === 'returned' ? p.sentBack : null),
  submittedAt: p.submittedAt ?? null,
  submittedByName: p.submittedBy?.name ?? '',
  byMe: !!me && idOf(p.submittedBy?.employeeId) === idOf(me),
  ...lookView(p),
  note: p.submitNote ?? '',
  rawClips: (p.raw ?? []).length,
});

export const PORTFOLIO_BOOKING_FIELDS = `${WORK_BOOKING_FIELDS} serviceStart contentCreationRequired workType shootId`; // workType + shootId: a Marketing shoot's makeup files in its shoot's folder

/** The IST time window of the days [from]..[to]. */
export const dayRange = (from, to) => ({ $gte: istStart(from), $lte: istEnd(to) });

/** The bookings [employeeId] is on (the booking, or one of its packages) with a day in [from]..[to] — or, with no [from], any day
 * (her latest 500). */
export const bookingsOf = (employeeId, { from, to }) =>
  Booking.find({
    $and: [
      { $or: [{ 'assignedStaff.employeeId': oid(employeeId) }, { 'bookingItems.assignedStaff.employeeId': oid(employeeId) }] },
      ...(from
        ? [
            {
              $or: [
                { selectedDates: { $elemMatch: { $gte: from, $lte: `${to}￿` } } },
                { 'bookingItems.selectedDates': { $elemMatch: { $gte: from, $lte: `${to}￿` } } },
                { selectedDates: { $size: 0 }, bookingDate: dayRange(from, to) },
              ],
            },
          ]
        : []),
    ],
  })
    .select(PORTFOLIO_BOOKING_FIELDS)
    .sort({ serviceStart: -1, bookingDate: -1, _id: -1 })
    .limit(500)
    .lean();

const servicesOf = (b) => [...new Set([b.service, ...(b.bookingItems ?? []).map((i) => i?.service)].map((s) => String(s ?? '').trim()).filter(Boolean))].slice(0, 4);

/** Her own folder of the day (Artist → Month → Bride) and its upload page, when made; [me] = { id, name } or null. */
const herFolder = (booking, day, rec, me) => {
  const folder = workFolderNow(booking, day, me);
  const kept = keptFolder(rec, folder, booking);
  return { folderName: kept ? folderLabel(kept.path, dropboxRoot()) : folder.name, uploadPage: kept?.fileRequestUrl ?? '' };
};

const rawOf = (booking, day, rec, today, me = null) => {
  const { folderName, uploadPage } = herFolder(booking, day, rec, me);
  return {
    day,
    folderName,
    state: footageState(rec),
    photosDue: photosDue({ day, today, rec }),
    files: (rec?.files ?? []).length,
    size: sizeLabel(rec?.totalBytes),
    links: (rec?.links ?? []).length,
    uploadPage,
  };
};

/**
 * Her works with a day in [from]..[to] (up to [today]), newest first: each with its days' raw files, the posts credited to her, the
 * client's review (without the team's notes), the head's review of it, and — while it is open — its rejection.
 */
export const myWorks = async (employeeId, { from, to, today, bookingId = '' }) => {
  // [bookingId]: that one work only — another of hers on the same days (a morning and an evening work) is not it
  const bookings = (await bookingsOf(employeeId, { from, to }))
    .filter((b) => !bookingId || idOf(b._id) === String(bookingId))
    .map((b) => ({ b, days: myWorkDays(b, employeeId, { today, from, to }) }))
    .filter((w) => w.days.length);
  if (!bookings.length) return [];
  const ids = bookings.map((w) => w.b._id);
  const [posts, keptOut, footage, reviews, mine, rejected, emp] = await Promise.all([
    findPortfolioPosts({ bookingId: { $in: ids }, artistIds: oid(employeeId), status: 'published' }, { limit: 2000 }), // Instagram posts and Dropbox works
    // her photos / videos kept out of the gallery as Rejected (training): she sees them, marked, with why — nobody else but the heads
    // …and her videos waiting for the Creative Director or sent back to her to re-edit (utils/portfolioSubmission.js): hers only
    PortfolioItem.find({ bookingId: { $in: ids }, artistIds: oid(employeeId), status: { $in: ['rejected', ...SUBMISSION_STATES] } }).sort({ publishedDate: -1 }).limit(500).lean(),
    WorkFootage.find({ bookingId: { $in: ids } }).select('bookingId day folderName links files totalBytes status fileRequestUrl folders').lean(),
    reviewsOfBookings(ids.map(String)),
    // the newest first: two heads may each have reviewed her on a work — she sees the latest (2026-12-17)
    ArtistWorkReview.find({ artistId: oid(employeeId), bookingId: { $in: ids }, kind: 'head' }).sort({ updatedAt: -1 }).lean(),
    // her works rejected for the portfolio and not yet accepted again
    PortfolioRejection.find({ artistId: oid(employeeId), bookingId: { $in: ids }, state: { $in: OPEN_REJECTION_STATES } }).lean(),
    Employee.findById(employeeId).select('skills').lean(),
  ]);
  // the part(s) she did on each (utils/workParts.js)
  const as = { me: String(employeeId), skills: new Map([[String(employeeId), emp?.skills ?? []]]) };
  const postsBy = new Map();
  for (const p of posts) postsBy.set(idOf(p.bookingId), [...(postsBy.get(idOf(p.bookingId)) ?? []), myPostView(p, as)]);
  for (const p of keptOut) {
    const view = myPostView({ ...p, source: 'dropbox' }, as);
    const out = p.status === 'rejected' ? { ...view, rejected: true, rejection: itemRejectionView(p) } : { ...view, review: submissionReviewView(p, employeeId) };
    postsBy.set(idOf(p.bookingId), [...(postsBy.get(idOf(p.bookingId)) ?? []), out]);
  }
  const footageBy = new Map(footage.map((f) => [`${idOf(f.bookingId)}|${f.day}`, f]));
  const reviewBy = (bid, kind) => mine.find((r) => idOf(r.bookingId) === bid && r.kind === kind) ?? null;
  return bookings
    .map(({ b, days }) => {
      const bid = idOf(b);
      const team = teamOfBooking(b);
      return {
        bookingId: bid,
        client: b.customerName ?? '',
        services: servicesOf(b),
        place: [b.district, b.address].map((x) => String(x ?? '').trim()).find(Boolean) ?? '',
        status: b.status ?? '',
        days: [...days].reverse().map((d) => rawOf(b, d, footageBy.get(`${bid}|${d}`), today, { id: String(employeeId), name: '' })),
        team: team.map(({ id, name, role }) => ({ id, name, role })),
        // the part(s) she did on it, as far as the booking / her skills say — what her "just my part" video starts on
        myParts: guessParts(team.find((m) => m.id === String(employeeId)), emp?.skills ?? []),
        posts: postsBy.get(bid) ?? [],
        clientReview: artistSafeReview(reviewView(reviews.get(bid) ?? null)),
        headReview: reviewBy(bid, 'head') ? reviewOut(reviewBy(bid, 'head')) : null,
        rejection: rejectionView(rejected.find((r) => idOf(r.bookingId) === bid) ?? null),
      };
    })
    .sort((x, y) => (y.days[0]?.day ?? '').localeCompare(x.days[0]?.day ?? ''));
};

/** Which of the client's reviews are about [employeeId]'s work: she was on the team the client rated. */
export const clientReviewsFilter = (employeeId) => ({ status: 'submitted', $or: [{ 'teamMembers.employeeId': oid(employeeId) }, { artistIds: oid(employeeId) }, { primaryArtistId: oid(employeeId) }] });

/** The portfolio's header: who she is, and her figures. */
export const headerOf = async (employeeId) => {
  const [emp, works, posts, rated] = await Promise.all([
    Employee.findById(employeeId).select('name profileImage instagram artistRole skills').lean(),
    Booking.countDocuments({ $or: [{ 'assignedStaff.employeeId': oid(employeeId) }, { 'bookingItems.assignedStaff.employeeId': oid(employeeId) }], status: { $nin: ['cancelled', 'canceled', 'rejected', 'lost', 'draft', 'pending', 'postponed'] } }),
    countPortfolioPosts({ artistIds: oid(employeeId), status: 'published' }),
    Review.find(clientReviewsFilter(employeeId)).select('overall brideScore teamMemberScore').limit(2000).lean(),
  ]);
  const scores = rated.map(workScore).filter((s) => s > 0);
  return {
    employeeId: String(employeeId),
    name: emp?.name ?? '',
    photo: emp?.profileImage ?? '',
    // a photo she set herself (she may take it off; one HR set, HR changes — controllers/artistStoryController.js)
    photoMine: isOwnProfilePhoto(emp?.profileImage),
    instagram: emp?.instagram ?? '',
    artistRole: emp?.artistRole ?? '',
    skills: emp?.skills ?? [],
    totals: { works, posts, clientReviews: scores.length, avgClientScore: scores.length ? Math.round((scores.reduce((t, s) => t + s, 0) / scores.length) * 10) / 10 : null },
  };
};

const PHOTO_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif']);
const VIDEO_EXT = new Set(['mp4', 'mov', 'm4v', 'webm', 'avi', 'mkv']);
export const MAX_LINKED_FILES = 60;
export const kindOfFile = (name) => {
  const ext = String(name ?? '').split('.').pop().toLowerCase();
  return PHOTO_EXT.has(ext) ? 'photo' : VIDEO_EXT.has(ext) ? 'video' : 'other';
};

/** Map [items] through [fn] with at most [n] at a time. */
const limited = async (items, n, fn) => {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
};

/**
 * The raw files of one work day: what is in the work's Dropbox folder — each with a short-lived (4 hour) link made only for the files
 * of THIS work's folder — and the Dropbox links the artists handed in (opened in Dropbox). [booking] with PORTFOLIO_BOOKING_FIELDS.
 */
export const rawFilesOf = async (booking, day, me = null) => {
  const rec = await WorkFootage.findOne({ bookingId: booking._id, day }).lean();
  const out = {
    day,
    ...herFolder(booking, day, rec, me),
    dropbox: dropboxEnabled(),
    files: [],
    more: 0,
    links: (rec?.links ?? []).map((l) => ({ url: l.url, label: l.label ?? '', addedByName: l.addedByName ?? '', summary: l.summary ?? '', source: l.source ?? 'artist' })),
  };
  if (!out.dropbox) return out;
  // every folder of the day: the one made before 2026-12-23 and each artist's (none kept yet: the main one — nothing can be in it)
  const folders = recordFolders(rec);
  const files = [];
  for (const f of folders) await collectUploads(f.uploadPath, f.path, { label: fileLabel(booking, day, f.artist) }); // what came in through her upload page
  for (const f of folders.length ? folders : [await workFolderOf(booking, day)]) files.push(...footageFiles(await listFolder(f.path)).files);
  out.more = Math.max(0, files.length - MAX_LINKED_FILES);
  out.files = await limited(files.slice(0, MAX_LINKED_FILES), 6, async (f) => {
    let url = '';
    try {
      url = await temporaryLink(f.path);
    } catch {
      url = '';
    }
    return { name: f.name, size: f.size, kind: kindOfFile(f.name), modifiedAt: f.modifiedAt, url };
  });
  return out;
};

/** The first day of each booking (for the labels of reviews). */
export const workLabels = async (bookingIds) => {
  const ids = [...new Set(bookingIds.filter(Boolean).map(String))].filter((x) => mongoose.isValidObjectId(x));
  if (!ids.length) return new Map();
  const rows = await Booking.find({ _id: { $in: ids } }).select('customerName service selectedDates bookingDate serviceStart bookingItems.selectedDates bookingItems.service').lean();
  return new Map(rows.map((b) => [idOf(b), { client: b.customerName ?? '', services: servicesOf(b), day: eventDaysOf(b)[0] ?? '' }]));
};
