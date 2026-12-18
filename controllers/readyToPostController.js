// Ready to post (the user, 2026-12-10): the videos the Creative Director approved, for Marketing to post on Instagram — with the credits,
// the bride, her "OK to post" and a draft caption; Marketing marks one posted (its Instagram link, which then attaches back to the video)
// or not posting. Rules: utils/readyToPost.js; the list: services/readyToPost.js. Under /api/artist-portfolio. Who: Marketing (the
// creative screens' gate), the Creative Director, admin / management — never leadership (they see the gallery, they post nothing).
import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import PortfolioItem from '../models/PortfolioItem.js';
import { mayManageGallery } from '../utils/portfolioAccess.js';
import { isLeadership } from '../utils/leadership.js';
import { canEnterCreative } from './contentController.js';
import { READY_STATES, cleanPosted, cleanSkip } from '../utils/readyToPost.js';
import { linkPostedCopies, notifyPosted, readyList, readyViews, unlinkPostedCopy } from '../services/readyToPost.js';

const bad = (res, message, status = 400) => {
  res.status(status);
  throw new Error(message);
};

/** Marketing, the Creative Director, admin / management. */
export const mayPostWork = async (u) => !isLeadership(u) && (mayManageGallery(u) || (await canEnterCreative(u)));

const postersOnly = async (req, res) => {
  if (!(await mayPostWork(req.user))) bad(res, 'Only Marketing, the Creative Director and admin post the artists\' videos.', 403);
};

// @route GET /api/artist-portfolio/manage/ready?state=ready|waiting|posted|skipped&page= — the approved videos to post (the bride said
// yes / has not), the posted ones and the ones not being posted, with how many of each.
export const getReadyToPost = asyncHandler(async (req, res) => {
  await postersOnly(req, res);
  const state = String(req.query.state ?? 'ready').trim();
  if (!READY_STATES.includes(state)) bad(res, 'Choose Ready, Waiting for her OK, Posted or Not posting.');
  const page = Math.max(1, Math.min(200, Number.parseInt(String(req.query.page ?? '1'), 10) || 1));
  res.json(await readyList({ state, page }));
});

// @route PUT /api/artist-portfolio/manage/items/:id/post { action: 'posted', link, day? } | { action: 'skip', note? } | { action: 'undo' }
// — Marketing's answer on an approved video: POSTED on Instagram (its link; its artists are told), NOT POSTING (why, optional), or
// back to "to post". The bride's answer is not checked here: the app warns (the user's choice, 2026-12-10: warn, never block).
export const setPosted = asyncHandler(async (req, res) => {
  await postersOnly(req, res);
  const action = String(req.body?.action ?? '').trim();
  if (!['posted', 'skip', 'undo'].includes(action)) bad(res, 'Choose Posted, Not posting or Undo.');
  if (!mongoose.isValidObjectId(req.params.id)) bad(res, 'That video was not found.', 404);
  const item = await PortfolioItem.findById(req.params.id).lean();
  if (!item || item.mediaType !== 'video' || item.status === 'removed') bad(res, 'That video was not found.', 404);
  const now = new Date();
  const who = { at: now, by: req.user?._id ?? null, byName: req.user?.name ?? '' };
  let it;
  if (action === 'posted') {
    if (item.status !== 'published') bad(res, 'Only a video in the gallery can be posted — this one is not approved now.', 409);
    const p = cleanPosted(req.body);
    if (!p.ok) bad(res, p.message);
    const other = await PortfolioItem.findOne({ _id: { $ne: item._id }, 'post.state': 'posted', 'post.shortcode': p.value.shortcode }).select('title').lean();
    if (other) bad(res, `That Instagram post is marked for another video${other.title ? ` ("${other.title}")` : ''}.`, 409);
    const was = item.post?.state ?? '';
    const sameLink = was === 'posted' && item.post.shortcode === p.value.shortcode;
    // a changed link: the old Instagram post (if tied) comes back into the gallery
    if (was === 'posted' && !sameLink) await unlinkPostedCopy(item);
    it = await PortfolioItem.findOneAndUpdate(
      { _id: item._id, status: 'published', 'post.state': was ? was : { $exists: false } },
      { $set: { post: { state: 'posted', ...p.value, contentId: sameLink ? item.post.contentId ?? null : null, note: '', ...who } } },
      { new: true },
    ).lean();
    if (!it) bad(res, 'Someone changed this video just now. Look again.', 409);
    await linkPostedCopies([it]);
    if (was !== 'posted') await notifyPosted({ item: it, actor: req.user });
  } else if (action === 'skip') {
    // a video in the gallery only: one still waiting for the Creative Director is not decided on yet (2026-12-17)
    if (item.status !== 'published') bad(res, 'Only a video in the gallery can be marked — this one is not approved now.', 409);
    if (item.post?.state === 'posted') bad(res, 'It is marked posted — undo that first.', 409);
    const s = cleanSkip(req.body);
    if (!s.ok) bad(res, s.message);
    it = await PortfolioItem.findOneAndUpdate(
      { _id: item._id, 'post.state': item.post?.state ? item.post.state : { $exists: false } },
      { $set: { post: { state: 'skipped', note: s.value.note, ...who } } },
      { new: true },
    ).lean();
    if (!it) bad(res, 'Someone changed this video just now. Look again.', 409);
  } else {
    if (item.status !== 'published') bad(res, 'Only a video in the gallery can be marked — this one is not approved now.', 409);
    if (!item.post?.state) bad(res, 'It is still to post.', 409);
    it = await PortfolioItem.findOneAndUpdate({ _id: item._id, 'post.state': item.post.state }, { $unset: { post: 1 } }, { new: true }).lean();
    if (!it) bad(res, 'Someone changed this video just now. Look again.', 409);
    await unlinkPostedCopy(item);
  }
  const [view] = await readyViews([it]);
  res.json(view);
});
