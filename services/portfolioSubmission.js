// The notices of an artist's video sent to the Creative Director (utils/portfolioSubmission.js): a new video / version → the Creative
// Directors (admin when there is none); sent back → its artists, who must re-edit it; approved → the one who sent it. Best-effort: a
// notice that fails never undoes what was done.
import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import User from '../models/User.js';
import { ADMIN_ROLES, getUserIdsByRoles, notify, NOTIFICATION_TYPES } from '../utils/notify.js';
import { REELS_LINK, SUBMISSIONS_LINK, approvedNotice, sentBackNotice, submittedNotice } from '../utils/portfolioSubmission.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));

/** The Creative Directors' logins (User.creativeDirector), active ones. */
export const creativeDirectorIds = async () => (await User.find({ creativeDirector: true, active: { $ne: false } }).select('_id').lean()).map((u) => idOf(u));

/** The logins of the people credited on [item] (its artists and assistants), active ones. */
export const creditedUserIds = async (item) => {
  const ids = (item?.artistIds ?? []).map(idOf).filter((x) => mongoose.isValidObjectId(x));
  if (!ids.length) return [];
  return (await User.find({ employeeId: { $in: ids }, active: { $ne: false } }).select('_id').lean()).map((u) => idOf(u));
};

/**
 * How many of [item]'s credited people can send it a NEW VERSION — an active artist login (utils/portfolioAccess.js isPortfolioArtist).
 * None (outsource / associate artists, people who left) → a send-back would keep it out of Reels for good (2026-12-17).
 */
export const uploaderCount = async (item) => {
  const ids = (item?.artistIds ?? []).map(idOf).filter((x) => mongoose.isValidObjectId(x));
  if (!ids.length) return 0;
  return User.countDocuments({
    employeeId: { $in: ids },
    active: { $ne: false },
    role: { $regex: /^artist$/i },
    $or: [{ accessExpiresAt: null }, { accessExpiresAt: { $gt: new Date() } }],
  });
};

const workOf = async (item, work) =>
  work?.bookingNumber !== undefined || !mongoose.isValidObjectId(idOf(item?.bookingId))
    ? work
    : Booking.findById(idOf(item.bookingId)).select('bookingNumber customerName').lean();

const send = async ({ recipients, type, notice, link, item, actor }) =>
  notify({
    recipients,
    type,
    title: notice.title,
    body: notice.body,
    link,
    bookingId: item?.bookingId ?? null,
    createdBy: actor?._id ?? null,
    excludeUserId: actor?._id ?? null,
  });

/** A video (or a new version of one) came in from an artist → the Creative Directors (admin when there is none). */
export const notifySubmitted = async ({ item, work = null, actor = null }) => {
  try {
    let recipients = await creativeDirectorIds();
    if (!recipients.length) recipients = (await getUserIdsByRoles(ADMIN_ROLES)).map(idOf);
    const notice = submittedNotice({
      who: item.submittedBy?.name ?? actor?.name ?? '',
      work: await workOf(item, work),
      day: item.workDay ?? '',
      title: item.title ?? '',
      version: item.version ?? 1,
      note: item.submitNote ?? '',
    });
    await send({ recipients, type: NOTIFICATION_TYPES.PORTFOLIO_SUBMITTED, notice, link: SUBMISSIONS_LINK, item, actor });
  } catch (err) {
    console.error('[portfolio-submission] submitted notice failed:', err?.message ?? err);
  }
};

/** A video was sent back → its artists (they see it locked, with why, and send a new version). */
export const notifySentBack = async ({ item, actor = null }) => {
  try {
    const sb = item.sentBack ?? {};
    const notice = sentBackNotice({ byName: sb.byName, kind: sb.kind, note: sb.note, marks: sb.marks ?? [], title: item.title ?? '', work: await workOf(item), day: item.workDay ?? '' });
    await send({ recipients: await creditedUserIds(item), type: NOTIFICATION_TYPES.PORTFOLIO_SENT_BACK, notice, link: REELS_LINK, item, actor });
  } catch (err) {
    console.error('[portfolio-submission] sent-back notice failed:', err?.message ?? err);
  }
};

/** Approved and in Reels → everyone it is credited to (a full look: the day's team — it is in each one's portfolio now) and whoever sent it. */
export const notifyApproved = async ({ item, actor = null }) => {
  try {
    const sender = idOf(item.submittedBy?.userId);
    const recipients = [...new Set([...(sender ? [sender] : []), ...(await creditedUserIds(item))])];
    const notice = approvedNotice({ byName: item.approvedByName ?? actor?.name ?? '', title: item.title ?? '', work: await workOf(item), day: item.workDay ?? '' });
    await send({ recipients, type: NOTIFICATION_TYPES.PORTFOLIO_APPROVED, notice, link: REELS_LINK, item, actor });
  } catch (err) {
    console.error('[portfolio-submission] approved notice failed:', err?.message ?? err);
  }
};
