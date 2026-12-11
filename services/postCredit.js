// Crediting posts to artists, against the database (the rules are in utils/postCredit.js). Runs:
//   - after every Instagram sync, for the posts it touched (services/metaIgSync.js);
//   - when Marketing adds or links an Instagram post, or changes a post's asset, shoot or caption (controllers/contentController.js);
//   - when a gallery asset's or a shoot's work changes, for the posts that use it;
//   - when an artist's Instagram handle changes, for the posts that tag the old or the new one;
//   - once for the posts already there (scripts/creditInstagramPosts.mjs).
// A post Marketing credited by hand (creditSource 'manual') is never touched here. Crediting never fails the thing that triggered it:
// callers use creditQuietly.
import mongoose from 'mongoose';
import ContentItem from '../models/ContentItem.js';
import PortfolioItem from '../models/PortfolioItem.js';
import MarketingAsset from '../models/MarketingAsset.js';
import MarketingShoot from '../models/MarketingShoot.js';
import Booking from '../models/Booking.js';
import Employee from '../models/Employee.js';
import { creditOf, creditChanged, workIdOfPost } from '../utils/postCredit.js';
import { teamOfBooking } from '../utils/workReview.js';
import { handlesInCaption } from '../utils/instagramHandle.js';
import { WORK_BOOKING_FIELDS } from './workQuality.js';
import { keepPictures } from './portfolioThumbs.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const escapeRx = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const POST_FIELDS = 'title caption hashtags brand publishedDate scheduledDate assetId shootId bookingId artistIds credits creditSource workTags';
export const MAX_POSTS_PER_RUN = 5000;

/** What the posts need to be credited: their assets, the shoots, the works, and the artists their captions tag. */
const contextOf = async (posts) => {
  const assetIds = [...new Set(posts.map((p) => idOf(p.assetId)).filter(Boolean))];
  const assets = new Map(
    (assetIds.length ? await MarketingAsset.find({ _id: { $in: assetIds } }).select('bookingId shootId').lean() : []).map((a) => [idOf(a), { bookingId: a.bookingId, shootId: a.shootId }]),
  );
  const shootIds = [...new Set([...posts.map((p) => idOf(p.shootId)), ...[...assets.values()].map((a) => idOf(a.shootId))].filter(Boolean))];
  const shoots = new Map(
    (shootIds.length ? await MarketingShoot.find({ _id: { $in: shootIds }, bookingId: { $ne: null } }).select('bookingId').lean() : []).map((s) => [idOf(s), idOf(s.bookingId)]),
  );
  const workIds = [...new Set(posts.map((p) => workIdOfPost(p, { assets, shoots })).filter((x) => x && mongoose.isValidObjectId(x)))];
  const works = new Map((workIds.length ? await Booking.find({ _id: { $in: workIds } }).select(WORK_BOOKING_FIELDS).lean() : []).map((b) => [idOf(b), b]));
  const handles = [...new Set(posts.flatMap((p) => handlesInCaption(p.caption)))];
  const tagged = handles.length ? await Employee.find({ instagram: { $in: handles } }).select('instagram skills').lean() : [];
  const artistsByHandle = new Map(tagged.map((e) => [e.instagram, idOf(e)]));
  // each one's skills: the part she did (utils/workParts.js)
  const teamIds = [...new Set([...works.values()].flatMap((b) => teamOfBooking(b).map((m) => m.id)).filter(Boolean))];
  const skillsById = new Map([
    ...tagged.map((e) => [idOf(e), e.skills ?? []]),
    ...(teamIds.length ? await Employee.find({ _id: { $in: teamIds } }).select('skills').lean() : []).map((e) => [idOf(e), e.skills ?? []]),
  ]);
  return { assets, shoots, works, artistsByHandle, skillsById };
};

/** What crediting the posts matching [filter] would change (Marketing's own credits left alone). → { checked, changes: [{ post, next }] } */
export const planCredits = async (filter, { limit = MAX_POSTS_PER_RUN, skip = 0 } = {}) => {
  const posts = await ContentItem.find({ $and: [filter, { creditSource: { $ne: 'manual' } }] }).select(POST_FIELDS).sort({ _id: 1 }).skip(skip).limit(limit).lean();
  if (!posts.length) return { checked: 0, changes: [] };
  const ctx = await contextOf(posts);
  const changes = [];
  for (const p of posts) {
    const work = ctx.works.get(workIdOfPost(p, ctx)) ?? null;
    const next = creditOf(p, { work, artistsByHandle: ctx.artistsByHandle, skillsById: ctx.skillsById });
    if (creditChanged(p, next)) changes.push({ post: p, next });
  }
  return { checked: posts.length, changes };
};

/** Credit the posts matching [filter] (Marketing's own credits left alone). → { checked, changed } */
export const recreditPosts = async (filter, { limit = MAX_POSTS_PER_RUN, skip = 0 } = {}) => {
  const { checked, changes } = await planCredits(filter, { limit, skip });
  const ops = [];
  for (const { post: p, next } of changes) {
    ops.push({
      updateOne: {
        // only while nobody credited it by hand in between
        filter: { _id: p._id, creditSource: { $ne: 'manual' } },
        update: { $set: { bookingId: next.bookingId ? oid(next.bookingId) : null, artistIds: next.artistIds.map(oid), credits: next.credits.map((c) => ({ employeeId: oid(c.employeeId), part: c.part })), creditSource: next.creditSource, workTags: next.workTags } },
      },
    });
  }
  if (ops.length) await ContentItem.bulkWrite(ops, { ordered: false });
  return { checked, changed: ops.length };
};

/** Credit, then keep the pictures of the posts now credited. → { checked, changed, pictures } */
export const creditAndKeepPictures = async (filter) => {
  const r = await recreditPosts(filter);
  const pictures = await keepPictures(filter);
  return { ...r, pictures };
};

/** The posts whose caption tags any of [handles] (an artist's old or new handle). */
export const captionFilter = (handles) => {
  const hs = [...new Set((handles ?? []).filter(Boolean))];
  return hs.length ? { $or: hs.map((h) => ({ caption: { $regex: `@${escapeRx(h)}(?![A-Za-z0-9_]|\\.[A-Za-z0-9_])`, $options: 'i' } })) } : { _id: { $exists: false } };
};

/** Never fails what triggered it: a crediting problem is logged and the next trigger tries again. */
export const creditQuietly = async (what, filter, { pictures = true } = {}) => {
  try {
    return pictures ? await creditAndKeepPictures(filter) : await recreditPosts(filter);
  } catch (err) {
    console.error(`[portfolio] crediting after ${what} failed:`, err?.message ?? err);
    return null;
  }
};

/**
 * Her credits whose part was not set take her skill, now that she has exactly one (so the Skill filter finds them). A part set by hand
 * is never changed.
 */
export const fillUnsetParts = async (employeeId, skills) => {
  if ((skills ?? []).length !== 1) return;
  const id = oid(idOf(employeeId));
  const op = [{ credits: { $elemMatch: { employeeId: id, part: '' } } }, { $set: { 'credits.$[c].part': skills[0] } }, { arrayFilters: [{ 'c.employeeId': id, 'c.part': '' }] }];
  await Promise.all([PortfolioItem.updateMany(...op), ContentItem.updateMany(...op)]);
};
