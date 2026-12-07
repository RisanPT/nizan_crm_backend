// The artists' portfolio, against the database (the rules: utils/artistPortfolio.js, utils/workReviewRules.js, utils/postCredit.js).
import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import Employee from '../models/Employee.js';
import Review from '../models/Review.js';
import WorkFootage from '../models/WorkFootage.js';
import ArtistWorkReview from '../models/ArtistWorkReview.js';
import { WORK_BOOKING_FIELDS, reviewsOfBookings } from './workQuality.js';
import { reviewView, workScore, teamOfBooking } from '../utils/workReview.js';
import { myWorkDays, photosDue, artistSafeReview, myPostView } from '../utils/artistPortfolio.js';
import { footageState, footageFiles, footageFolderName, footageFolderPath, sizeLabel } from '../utils/workFootage.js';
import { reviewOut } from '../utils/workReviewRules.js';
import { eventDaysOf } from '../utils/crmCare.js';
import { istStart, istEnd } from '../utils/istDate.js';
import { dropboxEnabled, dropboxRoot, listFolder, temporaryLink } from './dropbox.js';
import { countPortfolioPosts, findPortfolioPosts } from './portfolioPosts.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
export const oid = (v) => new mongoose.Types.ObjectId(String(v));

export const PORTFOLIO_BOOKING_FIELDS = `${WORK_BOOKING_FIELDS} serviceStart contentCreationRequired`;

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

const rawOf = (booking, day, rec, today) => ({
  day,
  folderName: rec?.folderName || footageFolderName(booking, day),
  state: footageState(rec),
  photosDue: photosDue({ day, today, rec }),
  files: (rec?.files ?? []).length,
  size: sizeLabel(rec?.totalBytes),
  links: (rec?.links ?? []).length,
  uploadPage: rec?.fileRequestUrl ?? '',
});

/**
 * Her works with a day in [from]..[to] (up to [today]), newest first: each with its days' raw files, the posts credited to her, the
 * client's review (without the team's notes), and the head's review of it.
 */
export const myWorks = async (employeeId, { from, to, today }) => {
  const bookings = (await bookingsOf(employeeId, { from, to })).map((b) => ({ b, days: myWorkDays(b, employeeId, { today, from, to }) })).filter((w) => w.days.length);
  if (!bookings.length) return [];
  const ids = bookings.map((w) => w.b._id);
  const [posts, footage, reviews, mine] = await Promise.all([
    findPortfolioPosts({ bookingId: { $in: ids }, artistIds: oid(employeeId), status: 'published' }, { limit: 2000 }), // Instagram posts and Dropbox works
    WorkFootage.find({ bookingId: { $in: ids } }).select('bookingId day folderName links files totalBytes status fileRequestUrl').lean(),
    reviewsOfBookings(ids.map(String)),
    ArtistWorkReview.find({ artistId: oid(employeeId), bookingId: { $in: ids }, kind: 'head' }).lean(),
  ]);
  const postsBy = new Map();
  for (const p of posts) postsBy.set(idOf(p.bookingId), [...(postsBy.get(idOf(p.bookingId)) ?? []), myPostView(p)]);
  const footageBy = new Map(footage.map((f) => [`${idOf(f.bookingId)}|${f.day}`, f]));
  const reviewBy = (bid, kind) => mine.find((r) => idOf(r.bookingId) === bid && r.kind === kind) ?? null;
  return bookings
    .map(({ b, days }) => {
      const bid = idOf(b);
      return {
        bookingId: bid,
        client: b.customerName ?? '',
        services: servicesOf(b),
        place: [b.district, b.address].map((x) => String(x ?? '').trim()).find(Boolean) ?? '',
        status: b.status ?? '',
        days: [...days].reverse().map((d) => rawOf(b, d, footageBy.get(`${bid}|${d}`), today)),
        team: teamOfBooking(b).map(({ id, name, role }) => ({ id, name, role })),
        posts: postsBy.get(bid) ?? [],
        clientReview: artistSafeReview(reviewView(reviews.get(bid) ?? null)),
        headReview: reviewBy(bid, 'head') ? reviewOut(reviewBy(bid, 'head')) : null,
      };
    })
    .sort((x, y) => (y.days[0]?.day ?? '').localeCompare(x.days[0]?.day ?? ''));
};

/** Which of the client's reviews are about [employeeId]'s work: she was on the team the client rated. */
export const clientReviewsFilter = (employeeId) => ({ status: 'submitted', $or: [{ 'teamMembers.employeeId': oid(employeeId) }, { artistIds: oid(employeeId) }, { primaryArtistId: oid(employeeId) }] });

/** The portfolio's header: who she is, and her figures. */
export const headerOf = async (employeeId) => {
  const [emp, works, posts, rated] = await Promise.all([
    Employee.findById(employeeId).select('name profileImage instagram artistRole').lean(),
    Booking.countDocuments({ $or: [{ 'assignedStaff.employeeId': oid(employeeId) }, { 'bookingItems.assignedStaff.employeeId': oid(employeeId) }], status: { $nin: ['cancelled', 'canceled', 'rejected', 'lost', 'draft', 'pending', 'postponed'] } }),
    countPortfolioPosts({ artistIds: oid(employeeId), status: 'published' }),
    Review.find(clientReviewsFilter(employeeId)).select('overall brideScore teamMemberScore').limit(2000).lean(),
  ]);
  const scores = rated.map(workScore).filter((s) => s > 0);
  return {
    employeeId: String(employeeId),
    name: emp?.name ?? '',
    photo: emp?.profileImage ?? '',
    instagram: emp?.instagram ?? '',
    artistRole: emp?.artistRole ?? '',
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
export const rawFilesOf = async (booking, day) => {
  const rec = await WorkFootage.findOne({ bookingId: booking._id, day }).lean();
  const out = {
    day,
    folderName: rec?.folderName || footageFolderName(booking, day),
    dropbox: dropboxEnabled(),
    uploadPage: rec?.fileRequestUrl ?? '',
    files: [],
    more: 0,
    links: (rec?.links ?? []).map((l) => ({ url: l.url, label: l.label ?? '', addedByName: l.addedByName ?? '', summary: l.summary ?? '', source: l.source ?? 'artist' })),
  };
  if (!out.dropbox) return out;
  const path = rec?.folderPath || footageFolderPath(dropboxRoot(), booking, day);
  const { files } = footageFiles(await listFolder(path));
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
