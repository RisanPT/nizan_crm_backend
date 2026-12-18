// Ready to post (utils/readyToPost.js): the approved videos Marketing posts on Instagram — the list (split by the bride's "OK to post"),
// the draft caption, an Instagram post of the same work that may be it, and the link between a posted video and the Instagram sync's
// post of it (ContentItem.dropboxItemId — the gallery then shows the video, not the work twice: services/portfolioPosts.js).
import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import ContentItem from '../models/ContentItem.js';
import Employee from '../models/Employee.js';
import PortfolioItem from '../models/PortfolioItem.js';
import { consentForBookings } from './postConsent.js';
import { creditedUserIds } from './portfolioSubmission.js';
import { consentOf } from '../utils/postConsent.js';
import { effectiveCredits } from '../utils/workParts.js';
import { addDays, istDayKey, istStart, todayIst } from '../utils/istDate.js';
import { notify, NOTIFICATION_TYPES } from '../utils/notify.js';
import {
  FOUND_SLACK_DAYS,
  POSTED_LINK,
  READY_PAGE_SIZE,
  READY_SCAN_MAX,
  draftCaption,
  postView,
  postedNotice,
  topHashtags,
} from '../utils/readyToPost.js';
import { itemView } from '../controllers/artistGalleryController.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const escapeRx = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const validIds = (ids) => [...new Set(ids.map(idOf).filter((x) => mongoose.isValidObjectId(x)))];
const NOBODY = consentOf({ staff: [], reviews: [] });

// approved and in the gallery since the list began (liveAt: every video that went live after 2026-12-10), a video, not answered yet
export const READY_BASE = { status: 'published', mediaType: 'video', liveAt: { $ne: null }, post: { $exists: false } };
const POST_SORT = { 'post.at': -1, _id: -1 };

/** The Instagram post (sync's) whose link is [shortcode]'s, if the sync has it. */
const instagramPostOf = (shortcode) =>
  ContentItem.findOne({ platform: 'instagram', permalink: { $regex: `/(?:p|reel|reels|tv)/${escapeRx(shortcode)}(?:[/?#]|$)` } })
    .select('_id dropboxItemId metrics')
    .lean();

/**
 * Tie each posted video in [items] to the Instagram sync's post of it (when the sync has it, and no other video took it): the post
 * leaves the gallery, the video shows its figures. Best-effort.
 */
export const linkPostedCopies = async (items) => {
  for (const it of items ?? []) {
    const code = it?.post?.state === 'posted' ? it.post.shortcode : '';
    if (!code || it.post.contentId) continue;
    const post = await instagramPostOf(code);
    if (!post || (post.dropboxItemId && idOf(post.dropboxItemId) !== idOf(it))) continue;
    const took = await ContentItem.updateOne({ _id: post._id, dropboxItemId: { $in: [null, it._id] } }, { $set: { dropboxItemId: it._id } });
    if ((took.matchedCount ?? 0) === 0) continue;
    await PortfolioItem.updateOne({ _id: it._id, 'post.shortcode': code }, { $set: { 'post.contentId': post._id } });
    it.post.contentId = post._id;
  }
};

/** After the Instagram sync wrote posts: tie the posted videos still waiting for theirs. Never throws. */
export const linkPostedQuietly = async (why = 'the Instagram sync') => {
  try {
    // a video in the gallery only: one sent back / taken out / rejected leaves its Instagram post in the gallery (untieOnLeave)
    const waiting = await PortfolioItem.find({ status: 'published', 'post.state': 'posted', 'post.shortcode': { $gt: '' }, 'post.contentId': null }).select('_id post').limit(200).lean();
    await linkPostedCopies(waiting);
  } catch (err) {
    console.error(`[ready-to-post] linking after ${why} failed:`, err?.message ?? err);
  }
};

/** A video taken back to "to post": its Instagram post (if it was tied to it) comes back into the gallery. */
export const unlinkPostedCopy = (item) =>
  item?.post?.contentId ? ContentItem.updateOne({ _id: item.post.contentId, dropboxItemId: item._id }, { $set: { dropboxItemId: null } }) : null;

/**
 * [item] leaves the gallery (sent back to its artist, taken out, rejected for training): its Instagram post, if tied to it, comes back
 * into the gallery as the Instagram work it is — the video no longer shows it (2026-12-17: the work vanished while live on Instagram).
 * Its `post` stays on record (the lists show only videos in the gallery); tied again if it comes back as it was. Never throws.
 */
export const untieOnLeave = async (item) => {
  try {
    if (!item?.post?.contentId) return;
    await unlinkPostedCopy(item);
    await PortfolioItem.updateOne({ _id: item._id, 'post.contentId': item.post.contentId }, { $set: { 'post.contentId': null } });
  } catch (err) {
    console.error('[ready-to-post] untying a video that left the gallery failed:', err?.message ?? err);
  }
};

/** [item] is in the gallery again as it was (put back): tied to its Instagram post again. Never throws. */
export const tieOnReturn = async (item) => {
  try {
    if (item?.status === 'published' && item?.post?.state === 'posted') await linkPostedCopies([{ ...item, post: { ...item.post } }]);
  } catch (err) {
    console.error('[ready-to-post] tying a video put back failed:', err?.message ?? err);
  }
};

/** The hashtags Team N used most on Instagram in the last 90 days (for the draft caption). */
export const recentHashtags = async () => {
  const since = istStart(addDays(todayIst(), -90));
  const posts = await ContentItem.find({ platform: 'instagram', status: 'published', publishedDate: { $gte: since }, 'hashtags.0': { $exists: true } })
    .select('hashtags')
    .sort({ publishedDate: -1 })
    .limit(300)
    .lean();
  return topHashtags(posts.map((p) => p.hashtags));
};

/**
 * Instagram posts of the same works that may be these videos (the sync credited them to the work, around or after the approval, and
 * no video took them yet) → Map(item id → { id, permalink, day, picture, views }) — the newest each.
 */
const foundOnInstagram = async (items) => {
  const open = items.filter((it) => !it.post && it.bookingId);
  if (!open.length) return new Map();
  const posts = await ContentItem.find({ platform: 'instagram', status: 'published', dropboxItemId: null, bookingId: { $in: validIds(open.map((i) => i.bookingId)) }, permalink: { $gt: '' } })
    .select('bookingId permalink publishedDate igPictureUrl thumbUrl portfolioThumbUrl metrics mediaType contentType')
    .sort({ publishedDate: -1 })
    .limit(200)
    .lean();
  const out = new Map();
  for (const it of open) {
    const from = addDays(istDayKey(it.approvedAt ?? it.liveAt ?? it.createdAt ?? new Date()), -FOUND_SLACK_DAYS);
    const p = posts.find((x) => idOf(x.bookingId) === idOf(it.bookingId) && x.mediaType !== 'image' && istDayKey(x.publishedDate ?? 0) >= from);
    if (p) out.set(idOf(it), { id: idOf(p), permalink: p.permalink, day: istDayKey(p.publishedDate), picture: p.portfolioThumbUrl || p.igPictureUrl || p.thumbUrl || '', views: p.metrics?.views ?? 0 });
  }
  return out;
};

/** One video of the list: the work, who did which part (with her Instagram handle), the draft caption, the answer, what may be it. */
const readyView = (it, ctx) => {
  const w = ctx.works.get(idOf(it.bookingId)) ?? {};
  const people = effectiveCredits(it)
    .filter((c) => ctx.people.has(c.employeeId))
    .map((c) => ({ id: c.employeeId, name: ctx.people.get(c.employeeId).name ?? '', handle: ctx.people.get(c.employeeId).instagram ?? '', part: c.part }));
  const tags = (it.workTags ?? []).filter((t) => !/^\d{4}-\d{2}$/.test(t) && !['main', 'kerala'].includes(t));
  return {
    ...itemView(it),
    work: { bookingNumber: String(w.bookingNumber ?? ''), client: w.customerName ?? '', day: it.workDay ?? '' },
    people,
    tags,
    approvedByName: it.approvedByName ?? '',
    liveDay: it.liveAt ? istDayKey(it.liveAt) : '',
    caption: draftCaption({ tags, people, hashtags: ctx.hashtags }),
    post: postView(it.post, ctx.figures.get(idOf(it.post?.contentId)) ?? null),
    found: ctx.found.get(idOf(it)) ?? null,
    consent: ctx.consent.get(idOf(it.bookingId)) ?? NOBODY,
  };
};

/** Build the views of [list] (the people, the works, the caption tags, the figures, the bride's answers). */
export const readyViews = async (list, { consent = null } = {}) => {
  const [works, people, hashtags, figures, found, answers] = await Promise.all([
    Booking.find({ _id: { $in: validIds(list.map((i) => i.bookingId)) } }).select('bookingNumber customerName').lean(),
    Employee.find({ _id: { $in: validIds(list.flatMap((i) => i.artistIds ?? [])) } }).select('name instagram').lean(),
    recentHashtags(),
    ContentItem.find({ _id: { $in: validIds(list.map((i) => i.post?.contentId).filter(Boolean)) } }).select('metrics').lean(),
    foundOnInstagram(list),
    consent ?? consentForBookings(validIds(list.map((i) => i.bookingId))),
  ]);
  const ctx = {
    works: new Map(works.map((w) => [idOf(w), w])),
    people: new Map(people.map((e) => [idOf(e), e])),
    hashtags,
    figures: new Map(figures.map((c) => [idOf(c), c.metrics ?? {}])),
    found,
    consent: answers,
  };
  return list.map((it) => readyView(it, ctx));
};

/**
 * The list: [state] ready (the bride said yes) | waiting (she has not) — the approved videos still to post, newest first, split by
 * her answer — | posted | skipped (newest answer first). → { state, page, hasMore, counts, items }.
 */
export const readyList = async ({ state = 'ready', page = 1 } = {}) => {
  const open = await PortfolioItem.find(READY_BASE).sort({ liveAt: -1, _id: -1 }).limit(READY_SCAN_MAX).lean();
  const consent = await consentForBookings(validIds(open.map((i) => i.bookingId)));
  const yes = (it) => (consent.get(idOf(it.bookingId)) ?? NOBODY).state === 'yes';
  const ready = open.filter(yes);
  const waiting = open.filter((it) => !yes(it));
  const [posted, skipped] = await Promise.all([PortfolioItem.countDocuments({ status: 'published', 'post.state': 'posted' }), PortfolioItem.countDocuments({ status: 'published', 'post.state': 'skipped' })]);
  const skip = (page - 1) * READY_PAGE_SIZE;
  let rows;
  if (state === 'ready' || state === 'waiting') {
    rows = (state === 'ready' ? ready : waiting).slice(skip, skip + READY_PAGE_SIZE + 1);
  } else {
    // in the gallery now: one sent back / taken out / rejected is not Marketing's to see (its Dropbox link least of all) — 2026-12-17
    rows = await PortfolioItem.find({ status: 'published', 'post.state': state === 'posted' ? 'posted' : 'skipped' }).sort(POST_SORT).skip(skip).limit(READY_PAGE_SIZE + 1).lean();
    if (state === 'posted') await linkPostedCopies(rows);
  }
  const list = rows.slice(0, READY_PAGE_SIZE);
  return {
    state,
    page,
    hasMore: rows.length > READY_PAGE_SIZE,
    counts: { ready: ready.length, waiting: waiting.length, posted, skipped },
    items: await readyViews(list, state === 'ready' || state === 'waiting' ? { consent } : {}),
  };
};

/** Its artists: their video is on Instagram now. Best-effort. */
export const notifyPosted = async ({ item, actor = null }) => {
  try {
    const recipients = await creditedUserIds(item);
    if (!recipients.length) return;
    const work = mongoose.isValidObjectId(idOf(item.bookingId)) ? await Booking.findById(idOf(item.bookingId)).select('customerName').lean() : null;
    const notice = postedNotice({ title: item.title ?? '', work, day: item.workDay ?? '' });
    await notify({
      recipients,
      type: NOTIFICATION_TYPES.PORTFOLIO_POSTED,
      title: notice.title,
      body: notice.body,
      link: POSTED_LINK,
      bookingId: item.bookingId ?? null,
      createdBy: actor?._id ?? null,
      excludeUserId: actor?._id ?? null,
    });
  } catch (err) {
    console.error('[ready-to-post] posted notice failed:', err?.message ?? err);
  }
};
