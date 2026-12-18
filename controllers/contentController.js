import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import ContentItem from '../models/ContentItem.js';
import MarketingAsset from '../models/MarketingAsset.js';
import MarketingShoot from '../models/MarketingShoot.js';
import { isUsableAsset, platformOf } from '../utils/marketingSocialsInput.js';
import Booking from '../models/Booking.js';
import Employee from '../models/Employee.js';
import { manualCredit, MAX_CREDITED } from '../utils/postCredit.js';
import { creditQuietly } from '../services/postCredit.js';
import { checkSocialsPost, markOutputsPostedElsewhere, unmarkOutputPost } from '../services/shootPosting.js';
import { canManageCreative } from './marketingEodController.js';
import { WORK_BOOKING_FIELDS } from '../services/workQuality.js';

// Marketing access — the one shared rule (utils/marketingAccess.js): role fast-path, the `marketing` permission, or the Marketing
// Manager through the team. Re-exported under its old name for the screens that import it from here.
export { canManageMarketing } from '../utils/marketingAccess.js';
import { canManageMarketing } from '../utils/marketingAccess.js';

// The creative screens (Socials posts and assets, the Creative Portfolio, the gallery, work footage) also open for the Creative Director
// (User.creativeDirector), whose own role may have no Marketing permission at all (an artist). Campaigns, Meta, reports and
// strategies keep canManageMarketing.
export const canEnterCreative = async (u) => u?.creativeDirector === true || (await canManageMarketing(u));

const STATUSES = ['idea', 'planned', 'in-progress', 'in-review', 'scheduled', 'published', 'cancelled'];
const BRANDS = ['main', 'kerala'];
const METRIC_KEYS = ['reach', 'impressions', 'views', 'likes', 'comments', 'reposts', 'shares', 'saves', 'linkClicks'];
/** A metrics object from a request body: only the known counts, each a whole number ≥ 0. */
export const cleanMetrics = (m) => {
  const out = {};
  if (!m || typeof m !== 'object') return out;
  for (const k of METRIC_KEYS) {
    if (m[k] === undefined || m[k] === null || m[k] === '') continue;
    const n = Number(m[k]);
    if (Number.isFinite(n) && n >= 0) out[k] = Math.round(n);
  }
  return out;
};
const TYPES = ['reel', 'trial_reel', 'post', 'story', 'carousel', 'collab', 'video', 'image', 'blog', 'other'];

const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

const bad = (res, message, status = 400) => {
  res.status(status);
  throw new Error(message);
};

/**
 * The asset and shoot a post is linked to, checked. A post can only be made from an APPROVED or FINAL asset, and it then belongs to
 * that asset's shoot (the server decides — what the app sends as the shoot is ignored while there is an asset). A post with no asset
 * can name the shoot it was planned for. A post already on an asset keeps it even if the asset was later sent back for changes; only
 * a new link is checked. → {} (nothing sent) | { assetId, shootId } | { error }
 */
const postLinks = async (b, current = null) => {
  const sentAsset = b.assetId !== undefined;
  const sentShoot = b.shootId !== undefined;
  if (!sentAsset && !sentShoot) return {};
  const curAsset = current?.assetId ? String(current.assetId) : '';
  const assetId = sentAsset ? (b.assetId ? String(b.assetId) : '') : curAsset;
  if (assetId) {
    if (!mongoose.isValidObjectId(assetId)) return { error: 'That asset was not found.' };
    const asset = await MarketingAsset.findById(assetId).select('stage isFinal shootId').lean();
    if (!asset && assetId === curAsset) return { assetId: current.assetId, shootId: current.shootId ?? null }; // its own link: never blocks an edit
    if (!asset) return { error: 'That asset was not found.' };
    if (assetId !== curAsset && !isUsableAsset(asset)) return { error: 'Only an approved or final asset can be posted. Approve it in Content & Assets first.' };
    return { assetId: asset._id, shootId: asset.shootId ?? null };
  }
  // no asset: the shoot it was planned for, when one is named (taking the asset off a post also takes off the shoot it brought)
  const shootId = sentShoot ? (b.shootId ? String(b.shootId) : '') : '';
  if (!shootId) return { assetId: null, shootId: null };
  if (!mongoose.isValidObjectId(shootId) || !(await MarketingShoot.exists({ _id: shootId }))) return { error: 'That shoot was not found.' };
  return { assetId: null, shootId: new mongoose.Types.ObjectId(shootId) };
};

const idOf = (v) => (v == null ? '' : String(v._id ?? v));

/**
 * Marketing's own credit for a post — whose work it is, for the artists' portfolio (utils/postCredit.js). Body: `bookingId` (the
 * work; its artists are credited unless `artistIds` says who), `artistIds` (Employee ids, up to 12), or `credit: 'auto'` to give the
 * post back to the automatic credit (its work, else the @handles in its caption).
 * → {} (nothing sent) | { auto: true } | { work, artistIds } | { error }
 */
const creditFrom = async (b, current = null) => {
  if (b.credit === 'auto') return { auto: true };
  const sentWork = b.bookingId !== undefined;
  const sentArtists = b.artistIds !== undefined;
  if (!sentWork && !sentArtists) return {};
  const workId = sentWork ? (b.bookingId ? String(b.bookingId) : '') : idOf(current?.bookingId);
  let work = null;
  if (workId) {
    if (!mongoose.isValidObjectId(workId)) return { error: 'That booking was not found.' };
    work = await Booking.findById(workId).select(WORK_BOOKING_FIELDS).lean();
    if (!work) return { error: 'That booking no longer exists.' };
  }
  let artistIds = null; // null = the work's artists
  if (sentArtists) {
    if (!Array.isArray(b.artistIds)) return { error: 'Choose the artists from the list.' };
    const ids = [...new Set(b.artistIds.map((x) => String(x ?? '')))].filter(Boolean);
    if (ids.length > MAX_CREDITED) return { error: `Credit up to ${MAX_CREDITED} artists on one post.` };
    if (ids.some((x) => !mongoose.isValidObjectId(x)) || (await Employee.countDocuments({ _id: { $in: ids } })) !== ids.length) return { error: 'One of those artists was not found.' };
    artistIds = ids;
  } else if (!sentWork && current?.creditSource === 'manual') {
    artistIds = (current.artistIds ?? []).map(idOf);
  }
  return { work, artistIds };
};

/** Apply [credit] (from creditFrom) to [item] before it is saved. → true when the automatic credit should run after the save. */
const applyCredit = (item, credit) => {
  if (credit.auto) {
    item.creditSource = '';
    return true;
  }
  if (credit.work === undefined) return item.creditSource !== 'manual';
  const c = manualCredit(item, { work: credit.work, artistIds: credit.artistIds });
  item.bookingId = c.bookingId;
  item.artistIds = c.artistIds;
  item.credits = c.credits; // who did which part (utils/workParts.js)
  item.creditSource = 'manual';
  item.workTags = c.workTags;
  return false;
};

/** The post as saved, once the automatic credit (when it applies) has run on it. */
const afterSave = async (item, autoCredit) => {
  if (!autoCredit) return item;
  await creditQuietly('a post change', { _id: item._id });
  return (await ContentItem.findById(item._id)) ?? item;
};

// @route GET /api/content — list content, optionally within a [from,to] window.
export const getContentItems = asyncHandler(async (req, res) => {
  if (!(await canEnterCreative(req.user))) { res.status(403); throw new Error('Only marketing can view content'); }
  const { from, to, status, platform, brand } = req.query;
  const q = {};
  if (from || to) {
    q.scheduledDate = {};
    if (from) q.scheduledDate.$gte = new Date(from);
    if (to) { const e = new Date(to); e.setHours(23, 59, 59, 999); q.scheduledDate.$lte = e; }
  }
  if (status) q.status = status;
  if (platform) q.platform = platform;
  if (BRANDS.includes(brand)) q.brand = brand;
  const items = await ContentItem.find(q)
    .populate('assignedTo', 'name')
    .sort({ scheduledDate: 1 })
    .limit(3000)
    .lean();
  res.json(items);
});

// @route POST /api/content
export const createContentItem = asyncHandler(async (req, res) => {
  if (!(await canEnterCreative(req.user))) { res.status(403); throw new Error('Only marketing can add content'); }
  const b = req.body;
  if (!b.title || !String(b.title).trim()) { res.status(400); throw new Error('Title is required'); }
  if (!b.scheduledDate) { res.status(400); throw new Error('A scheduled date is required'); }
  const status = STATUSES.includes(b.status) ? b.status : 'idea';
  // a platform that is not on the list is refused — never quietly saved as Instagram
  const platform = b.platform === undefined || b.platform === null || b.platform === '' ? 'instagram' : platformOf(b.platform);
  if (!platform) bad(res, 'Choose a platform from the list.');
  const links = await postLinks(b);
  if (links.error) bad(res, links.error);
  const credit = await creditFrom(b);
  if (credit.error) bad(res, credit.error);
  // a shoot's output published from here: the people in it are checked first, as in Ready to post (audit TL-2)
  const gate = status === 'published' ? await checkSocialsPost({ assetId: links.assetId, platform, body: b, isManager: canManageCreative(req.user) }) : { ok: true, override: '' };
  if (!gate.ok) return res.status(gate.code).json({ message: gate.message, reasons: gate.reasons ?? [] });
  const item = new ContentItem({
    title: String(b.title).trim(),
    description: String(b.description ?? '').trim(),
    platform,
    contentType: TYPES.includes(b.contentType) ? b.contentType : 'reel',
    status,
    scheduledDate: new Date(b.scheduledDate),
    publishedDate: b.publishedDate ? new Date(b.publishedDate) : (status === 'published' ? new Date() : null),
    assignedTo: b.assignedTo || null,
    assignedToName: b.assignedToName || '',
    brand: BRANDS.includes(b.brand) ? b.brand : 'main',
    permalink: String(b.permalink ?? '').trim(),
    thumbUrl: String(b.thumbUrl ?? '').trim(),
    metrics: cleanMetrics(b.metrics),
    assetId: links.assetId ?? null,
    shootId: links.shootId ?? null,
    campaign: String(b.campaign ?? '').trim(),
    caption: String(b.caption ?? ''),
    hashtags: Array.isArray(b.hashtags) ? b.hashtags.filter((h) => String(h ?? '').trim()) : [],
    mediaUrls: Array.isArray(b.mediaUrls) ? b.mediaUrls.filter((u) => String(u ?? '').trim()) : [],
    notes: String(b.notes ?? ''),
    createdBy: req.user._id,
  });
  const autoCredit = applyCredit(item, credit);
  await item.save();
  if (item.status === 'published' && item.assetId) await markOutputsPostedElsewhere({ _id: item._id }, { via: 'socials', actor: req.user, override: gate.override });
  res.status(201).json(await afterSave(item, autoCredit));
});

// @route PUT /api/content/:id
export const updateContentItem = asyncHandler(async (req, res) => {
  if (!(await canEnterCreative(req.user))) { res.status(403); throw new Error('Only marketing can edit content'); }
  const item = await ContentItem.findById(req.params.id);
  if (!item) { res.status(404); throw new Error('Content not found'); }
  const b = req.body;
  const wasStatus = item.status;
  const wasAsset = String(item.assetId ?? '');
  const wasPlatform = item.platform;
  if (b.platform !== undefined) {
    const platform = platformOf(b.platform);
    if (!platform) bad(res, 'Choose a platform from the list.');
    item.platform = platform;
  }
  const links = await postLinks(b, item);
  if (links.error) bad(res, links.error);
  const credit = await creditFrom(b, item);
  if (credit.error) bad(res, credit.error);
  if (links.assetId !== undefined) {
    item.assetId = links.assetId;
    item.shootId = links.shootId;
  }
  if (b.title !== undefined) item.title = String(b.title).trim();
  if (b.description !== undefined) item.description = String(b.description);
  if (b.contentType !== undefined && TYPES.includes(b.contentType)) item.contentType = b.contentType;
  if (b.scheduledDate !== undefined) item.scheduledDate = new Date(b.scheduledDate);
  if (b.assignedTo !== undefined) { item.assignedTo = b.assignedTo || null; item.assignedToName = b.assignedToName || ''; }
  if (b.brand !== undefined && BRANDS.includes(b.brand)) item.brand = b.brand;
  if (b.permalink !== undefined) item.permalink = String(b.permalink).trim();
  if (b.thumbUrl !== undefined) item.thumbUrl = String(b.thumbUrl).trim();
  if (b.metrics !== undefined) item.metrics = { ...(item.metrics?.toObject?.() ?? item.metrics ?? {}), ...cleanMetrics(b.metrics) };
  if (b.campaign !== undefined) item.campaign = String(b.campaign);
  if (b.caption !== undefined) item.caption = String(b.caption);
  if (b.hashtags !== undefined) item.hashtags = Array.isArray(b.hashtags) ? b.hashtags.filter((h) => String(h ?? '').trim()) : [];
  if (b.mediaUrls !== undefined) item.mediaUrls = Array.isArray(b.mediaUrls) ? b.mediaUrls.filter((u) => String(u ?? '').trim()) : [];
  if (b.notes !== undefined) item.notes = String(b.notes);
  if (b.status !== undefined && STATUSES.includes(b.status)) {
    item.status = b.status;
    if (b.status === 'published' && !item.publishedDate) item.publishedDate = new Date();
  }
  if (b.publishedDate !== undefined) item.publishedDate = b.publishedDate ? new Date(b.publishedDate) : null;
  // published now (or its output / platform changed while published): the people in a shoot's output are checked first (audit TL-2)
  const goesOut = item.status === 'published' && (wasStatus !== 'published' || String(item.assetId ?? '') !== wasAsset || item.platform !== wasPlatform);
  const gate = goesOut ? await checkSocialsPost({ assetId: item.assetId, platform: item.platform, body: b, isManager: canManageCreative(req.user) }) : { ok: true, override: '' };
  if (!gate.ok) return res.status(gate.code).json({ message: gate.message, reasons: gate.reasons ?? [] });
  const autoCredit = applyCredit(item, credit);
  await item.save();
  // the output follows the post: published → marked posted; taken back or re-tied → to post again
  if (wasStatus === 'published' && (item.status !== 'published' || String(item.assetId ?? '') !== wasAsset)) await unmarkOutputPost(item._id);
  if (item.status === 'published' && item.assetId) await markOutputsPostedElsewhere({ _id: item._id }, { via: 'socials', actor: req.user, override: gate.override });
  res.json(await afterSave(item, autoCredit));
});

// @route DELETE /api/content/:id
export const deleteContentItem = asyncHandler(async (req, res) => {
  if (!(await canEnterCreative(req.user))) { res.status(403); throw new Error('Only marketing can delete content'); }
  const item = await ContentItem.findByIdAndDelete(req.params.id);
  if (!item) { res.status(404); throw new Error('Content not found'); }
  await unmarkOutputPost(item._id); // the output it had marked posted is to post again
  res.json({ message: 'Content deleted' });
});

// @route GET /api/content/:id/credit — whose work a post is, with names (the post editor's "Work" and "Credit artists").
export const getContentCredit = asyncHandler(async (req, res) => {
  if (!(await canEnterCreative(req.user))) { res.status(403); throw new Error('Only marketing can view content'); }
  if (!mongoose.isValidObjectId(req.params.id)) { res.status(404); throw new Error('Content not found'); }
  const item = await ContentItem.findById(req.params.id).select('bookingId artistIds creditSource workTags').lean();
  if (!item) { res.status(404); throw new Error('Content not found'); }
  const [work, artists] = await Promise.all([
    item.bookingId ? Booking.findById(item.bookingId).select('bookingNumber customerName service selectedDates').lean() : null,
    (item.artistIds ?? []).length ? Employee.find({ _id: { $in: item.artistIds } }).select('name artistRole instagram').lean() : [],
  ]);
  const byId = new Map(artists.map((e) => [idOf(e), e]));
  res.json({
    creditSource: item.creditSource ?? '',
    workTags: item.workTags ?? [],
    work: work ? { id: idOf(work), bookingNumber: work.bookingNumber ?? '', customerName: work.customerName ?? '', service: work.service ?? '', eventDay: String(work.selectedDates?.[0] ?? '').slice(0, 10) } : null,
    artists: (item.artistIds ?? []).map(idOf).filter((id) => byId.has(id)).map((id) => ({ id, name: byId.get(id).name, artistRole: byId.get(id).artistRole ?? '', instagram: byId.get(id).instagram ?? '' })),
  });
});

// @route GET /api/content/credit-artists?q= — the artists a post can be credited to (artists and assistants; a narrow list: no pay,
// bank or contact fields).
export const getCreditArtists = asyncHandler(async (req, res) => {
  if (!(await canEnterCreative(req.user))) { res.status(403); throw new Error('Only marketing can view content'); }
  const q = String(req.query.q ?? '').trim().slice(0, 60);
  const filter = { artistRole: { $in: ['artist', 'assistant'] }, status: { $ne: 'inactive' } };
  if (q) {
    const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ name: rx }, { instagram: rx }];
  }
  const rows = await Employee.find(filter).select('name artistRole instagram profileImage isAssociate').sort({ name: 1 }).limit(200).lean();
  res.json(rows.map((e) => ({ id: idOf(e), name: e.name, artistRole: e.artistRole ?? '', instagram: e.instagram ?? '', profileImage: e.profileImage ?? '', associate: !!e.isAssociate })));
});

// @route GET /api/content/stats — dashboard counters.
export const getContentStats = asyncHandler(async (req, res) => {
  if (!(await canEnterCreative(req.user))) { res.status(403); throw new Error('Only marketing can view content stats'); }
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
  const weekStart = new Date(now);
  weekStart.setDate(now.getDate() - ((now.getDay() + 6) % 7)); // Monday
  weekStart.setHours(0, 0, 0, 0);
  const weekEnd = new Date(weekStart);
  weekEnd.setDate(weekStart.getDate() + 6);
  weekEnd.setHours(23, 59, 59, 999);

  const [total, byStatusAgg, byPlatformAgg, scheduledThisMonth, publishedThisMonth, dueThisWeek, overdue] =
    await Promise.all([
      ContentItem.countDocuments({}),
      ContentItem.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
      ContentItem.aggregate([{ $group: { _id: '$platform', n: { $sum: 1 } } }]),
      ContentItem.countDocuments({ scheduledDate: { $gte: monthStart, $lte: monthEnd } }),
      ContentItem.countDocuments({ status: 'published', scheduledDate: { $gte: monthStart, $lte: monthEnd } }),
      ContentItem.countDocuments({ scheduledDate: { $gte: weekStart, $lte: weekEnd }, status: { $nin: ['published', 'cancelled'] } }),
      ContentItem.countDocuments({ scheduledDate: { $lt: dayStart(now) }, status: { $nin: ['published', 'cancelled'] } }),
    ]);

  res.json({
    total,
    byStatus: Object.fromEntries(byStatusAgg.map((x) => [x._id, x.n])),
    byPlatform: Object.fromEntries(byPlatformAgg.map((x) => [x._id, x.n])),
    scheduledThisMonth,
    publishedThisMonth,
    dueThisWeek,
    overdue,
  });
});
