// Ready to post — SHOOT OUTPUTS (2026-12-17, Portfolio automation Phase 3): every approved final output of a shoot (an approved edit,
// services/shootEdits.js keepAsset) waits here until Marketing posts it on Instagram (its link) or marks it "Not posting". Posting makes
// (or finds) the Socials post of that Instagram link — the Instagram sync then fills its views and reach — and the shoot moves on by
// itself (services/shootProgress.js: every output posted → Completed). Rules: utils/shootPosting.js; the link rules: utils/readyToPost.js.
import mongoose from 'mongoose';
import MarketingAsset from '../models/MarketingAsset.js';
import MarketingShoot from '../models/MarketingShoot.js';
import MarketingCelebrity from '../models/MarketingCelebrity.js';
import ContentItem from '../models/ContentItem.js';
import Employee from '../models/Employee.js';
import User from '../models/User.js';
import ShootEdit from '../models/ShootEdit.js';
import { MarketingTeamMember } from '../models/MarketingEod.js';
import { cleanPosted, cleanSkip } from '../utils/readyToPost.js';
import { handlesInCaption, parseInstagramHandle } from '../utils/instagramHandle.js';
import { OUTPUT_PAGE_SIZE, FOUND_SLACK_DAYS, contentTypeOfAsset, shootCaption } from '../utils/shootPosting.js';
import { recentHashtags } from './readyToPost.js';
import { syncShootProgress } from './shootProgress.js';
import { consentsOf, todayIst } from './talent.js';
import { postingCheck, cleanOverride } from '../utils/talent.js';
import { igShortcode } from '../utils/metaIg.js';
import { notify, NOTIFICATION_TYPES } from '../utils/notify.js';
import { reviewerIds } from './shootEdits.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const valid = (ids) => [...new Set(ids.map(idOf).filter((x) => mongoose.isValidObjectId(x)))];
const istDayOf = (d) => (d ? new Date(new Date(d).getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10) : '');
const escapeRx = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The approved final outputs of shoots (not the raw-footage stand-in). */
export const OUTPUT_BASE = { shootId: { $ne: null }, isFinal: true, stage: 'approved', tags: { $ne: 'raw-folder' } };

/** The people of [shoots] with their Instagram handles: crew (by their employee record) and the talent list's people. */
const peopleOf = async (shoots) => {
  const memberIds = valid(shoots.flatMap((s) => (s.crew ?? []).map((c) => c.memberId).filter(Boolean)));
  const members = memberIds.length ? await MarketingTeamMember.find({ _id: { $in: memberIds } }).select('employeeId userId').lean() : [];
  // a member made by hand may have only a login: their employee record through it
  const noEmp = members.filter((m) => !m.employeeId && m.userId);
  const users = noEmp.length ? await User.find({ _id: { $in: noEmp.map((m) => m.userId) } }).select('employeeId').lean() : [];
  const empOfUser = new Map(users.map((u) => [idOf(u), idOf(u.employeeId)]));
  for (const m of noEmp) m.employeeId = empOfUser.get(idOf(m.userId)) || null;
  const empOfMember = new Map(members.map((m) => [idOf(m), idOf(m.employeeId)]));
  const empIds = valid([...shoots.flatMap((s) => (s.crew ?? []).map((c) => c.employeeId).filter(Boolean)), ...members.map((m) => m.employeeId).filter(Boolean)]);
  const emps = empIds.length ? await Employee.find({ _id: { $in: empIds } }).select('name instagram').lean() : [];
  const empById = new Map(emps.map((e) => [idOf(e), e]));
  const celebIds = valid(shoots.flatMap((s) => [...(s.celebrityIds ?? []), ...(s.talent ?? []).map((t) => t.talentId).filter(Boolean)]));
  const celebs = celebIds.length ? await MarketingCelebrity.find({ _id: { $in: celebIds } }).select('name instagram kind').lean() : [];
  const celebById = new Map(celebs.map((c) => [idOf(c), c]));
  return { empOfMember, empById, celebById };
};

/** [shoot]'s crew and talent as the caption reads them ([consents] = the talent lines' consents: a model is tagged only when her release allows it). */
const castOf = (shoot, ppl, consents = null) => {
  const crew = (shoot.crew ?? []).map((c) => {
    const emp = ppl.empById.get(idOf(c.employeeId) || ppl.empOfMember.get(idOf(c.memberId)) || '');
    return { name: c.name || emp?.name || '', handle: emp?.instagram ?? '', role: c.role ?? '' };
  });
  // Talent lines (Phase 4) when the shoot has them; else the talent-list people on it (celebrities, by default)
  const talent = (shoot.talent ?? []).length
    ? shoot.talent.filter((t) => t.kind !== 'bride').map((t) => ({ name: t.name ?? '', kind: t.kind, handle: ppl.celebById.get(idOf(t.talentId))?.instagram ?? t.handle ?? '', mayTag: consents ? consents.get(t.key)?.mayTag === true : t.mayTag !== false }))
    : (shoot.celebrityIds ?? []).map((id) => ppl.celebById.get(idOf(id))).filter(Boolean).map((c) => ({ name: c.name, kind: c.kind ?? 'celebrity', handle: c.instagram ?? '', mayTag: true }));
  return { crew, talent };
};

/** Instagram posts that may be these outputs (published, not tied to an output yet, after the approval): the same shoot, its work, or
 * a caption tagging someone in it. → Map(asset id → { id, permalink, day, views }) */
const foundOnInstagram = async (assets, shootById, ppl) => {
  const open = assets.filter((a) => !a.post?.state);
  if (!open.length) return new Map();
  const since = new Date(Math.min(...open.map((a) => new Date(a.approvedAt ?? a.createdAt).getTime())) - FOUND_SLACK_DAYS * 864e5);
  const posts = await ContentItem.find({ platform: 'instagram', status: 'published', assetId: null, dropboxItemId: null, permalink: { $gt: '' }, publishedDate: { $gte: since } })
    .select('shootId bookingId caption permalink publishedDate metrics')
    .sort({ publishedDate: -1 })
    .limit(300)
    .lean();
  const taken = new Set();
  const out = new Map();
  for (const a of open) {
    const s = shootById.get(idOf(a.shootId));
    if (!s) continue;
    const from = new Date(new Date(a.approvedAt ?? a.createdAt).getTime() - FOUND_SLACK_DAYS * 864e5);
    const cast = castOf(s, ppl);
    const handles = new Set(cast.talent.map((t) => parseInstagramHandle(t.handle)).filter((h) => h.ok && h.handle).map((h) => h.handle));
    const p = posts.find((x) => !taken.has(idOf(x)) && new Date(x.publishedDate) >= from && (idOf(x.shootId) === idOf(s) || (s.bookingId && idOf(x.bookingId) === idOf(s.bookingId)) || handlesInCaption(x.caption ?? '').some((h) => handles.has(h))));
    if (p) {
      taken.add(idOf(p));
      out.set(idOf(a), { id: idOf(p), permalink: p.permalink, day: istDayOf(p.publishedDate), views: p.metrics?.views ?? 0 });
    }
  }
  return out;
};

/** The views of [assets] (each with its shoot, edit, caption, answer and figures, and what may be it on Instagram). */
export const outputViews = async (assets) => {
  const shoots = await MarketingShoot.find({ _id: { $in: valid(assets.map((a) => a.shootId)) } }).select('title shootDate brand pillar category crew celebrityIds talent bookingId code').lean();
  const shootById = new Map(shoots.map((s) => [idOf(s), s]));
  const [ppl, hashtags, edits, posts] = await Promise.all([
    peopleOf(shoots),
    recentHashtags(),
    ShootEdit.find({ assetId: { $in: valid(assets.map((a) => a._id)) } }).select('assetId title editorName output').lean(),
    ContentItem.find({ _id: { $in: valid(assets.map((a) => a.post?.contentId).filter(Boolean)) } }).select('metrics permalink').lean(),
  ]);
  const found = await foundOnInstagram(assets, shootById, ppl);
  const consentsByShoot = new Map();
  for (const s of shoots) if ((s.talent ?? []).length) consentsByShoot.set(idOf(s), await consentsOf(s));
  const today = todayIst();
  const editOf = new Map(edits.map((e) => [idOf(e.assetId), e]));
  const postById = new Map(posts.map((p) => [idOf(p), p]));
  return assets.map((a) => {
    const s = shootById.get(idOf(a.shootId)) ?? {};
    const e = editOf.get(idOf(a));
    const cast = castOf(s, ppl, consentsByShoot.get(idOf(s)) ?? null);
    const p = postById.get(idOf(a.post?.contentId));
    return {
      id: idOf(a),
      title: e?.title ?? a.title,
      kind: a.kind,
      media: a.media,
      url: a.url,
      thumbUrl: a.thumbUrl ?? '',
      brand: a.brand ?? 'main',
      shoot: { id: idOf(s), code: s.code ?? '', title: s.title ?? '', shootDate: s.shootDate ?? '' },
      editorName: e?.editorName ?? a.ownerName ?? '',
      approvedDay: istDayOf(a.approvedAt),
      caption: shootCaption({ title: s.title, pillar: s.pillar, ...cast, hashtags }),
      talent: cast.talent.map((t) => ({ name: t.name, kind: t.kind })),
      post: a.post?.state
        ? { state: a.post.state, permalink: a.post.permalink ?? '', postedDay: istDayOf(a.post.postedAt), note: a.post.note ?? '', byName: a.post.byName ?? '', at: a.post.at ?? null, views: p?.metrics?.views ?? null, reach: p?.metrics?.reach ?? null, saves: p?.metrics?.saves ?? null }
        : null,
      found: found.get(idOf(a)) ?? null,
      // may it be posted (Phase 4): the narrowest rights of the people in it, and their "see it first" answer
      rights: a.rights?.until || a.rights?.platforms || a.rights?.missing?.length || a.rights?.brideWarn || a.rights?.expired
        ? { until: a.rights.until ?? '', platforms: a.rights.platforms ?? null, missing: a.rights.missing ?? [], brideWarn: !!a.rights.brideWarn, expired: !!a.rights.expired }
        : null,
      check: postingAllowed(a, today),
      talentApproval: a.talentApproval?.state ? { state: a.talentApproval.state, names: a.talentApproval.names ?? [], note: a.talentApproval.note ?? '', at: a.talentApproval.at ?? null } : null,
    };
  });
};

/** May [asset] be posted on Instagram now? → postingCheck + the talent's approval (waiting / changes asked = blocked). */
export const postingAllowed = (asset, today = todayIst(), platform = 'instagram') => {
  const c = postingCheck(asset.rights ?? null, { platform, today });
  const ta = asset.talentApproval;
  if (ta?.state === 'waiting') c.reasons.push(`Waiting for ${(ta.names ?? []).join(', ') || 'the talent'} to approve it.`);
  if (ta?.state === 'changes') c.reasons.push(`${(ta.names ?? []).join(', ') || 'The talent'} asked for changes.`);
  c.block = c.reasons.length > 0;
  c.ok = !c.block;
  return c;
};

/** The list → { state, page, hasMore, counts, items }. */
export const outputsList = async ({ state = 'ready', page = 1, brand = 'all' } = {}) => {
  const base = { ...OUTPUT_BASE, ...(brand === 'all' ? {} : { brand }) };
  const READY = { 'post.state': { $exists: false }, 'rights.expired': { $ne: true } };
  const q = state === 'ready' ? { ...base, ...READY } : state === 'expired' ? { ...base, 'post.state': { $exists: false }, 'rights.expired': true } : { ...base, 'post.state': state };
  const sort = state === 'ready' ? { approvedAt: -1, _id: -1 } : { 'post.at': -1, _id: -1 };
  const [rows, ready, posted, skipped, expired] = await Promise.all([
    MarketingAsset.find(q).sort(sort).skip((page - 1) * OUTPUT_PAGE_SIZE).limit(OUTPUT_PAGE_SIZE + 1).lean(),
    MarketingAsset.countDocuments({ ...base, ...READY }),
    MarketingAsset.countDocuments({ ...base, 'post.state': 'posted' }),
    MarketingAsset.countDocuments({ ...base, 'post.state': 'skipped' }),
    MarketingAsset.countDocuments({ ...base, 'post.state': { $exists: false }, 'rights.expired': true }),
  ]);
  return { state, page, hasMore: rows.length > OUTPUT_PAGE_SIZE, counts: { ready, posted, skipped, expired }, items: await outputViews(rows.slice(0, OUTPUT_PAGE_SIZE)) };
};

/** The Socials post of an Instagram link: the one already there (the sync's, or typed), else a new one made from the output. */
const postFor = async (asset, value, actor) => {
  const rx = new RegExp(`/(?:p|reel|reels|tv)/${escapeRx(value.shortcode)}(?:[/?#]|$)`);
  const existing = await ContentItem.findOne({ permalink: { $regex: rx } }).lean();
  if (existing) {
    if (existing.assetId && idOf(existing.assetId) !== idOf(asset)) return { taken: true };
    await ContentItem.updateOne({ _id: existing._id }, { $set: { assetId: asset._id, shootId: asset.shootId, status: 'published', ...(existing.publishedDate ? {} : { publishedDate: value.postedAt }) } });
    return { id: existing._id, made: false, prevShootId: existing.shootId ?? null };
  }
  const made = await ContentItem.create({
    title: asset.title,
    platform: 'instagram',
    contentType: contentTypeOfAsset(asset),
    status: 'published',
    brand: asset.brand ?? 'main',
    scheduledDate: value.postedAt,
    publishedDate: value.postedAt,
    permalink: value.permalink,
    assetId: asset._id,
    shootId: asset.shootId,
    createdBy: actor?._id ?? null,
  });
  return { id: made._id, made: true };
};

/**
 * Marketing's answer on an output: { action: 'posted', link, day? } | { action: 'skip', note? } | { action: 'undo' }
 * → { ok, view } | { ok: false, message, code }
 */
export const answerOutput = async (assetId, body, actor, { isManager = false } = {}) => {
  const fail = (message, code = 400) => ({ ok: false, message, code });
  if (!mongoose.isValidObjectId(assetId)) return fail('That output was not found.', 404);
  const asset = await MarketingAsset.findOne({ _id: assetId, ...OUTPUT_BASE }).lean();
  if (!asset) return fail('That output was not found — only an approved output of a shoot is posted here.', 404);
  const action = String(body?.action ?? '').trim();
  const who = { at: new Date(), by: actor?._id ?? null, byName: actor?.name ?? '' };
  const was = asset.post?.state ?? null;
  const cond = { _id: asset._id, 'post.state': was ?? { $exists: false } };
  let next;
  if (action === 'posted') {
    const p = cleanPosted(body);
    if (!p.ok) return fail(p.message);
    if (was === 'posted' && asset.post.shortcode === p.value.shortcode) return { ok: true, view: (await outputViews([asset]))[0] };
    if (was === 'posted') return fail('It is marked posted with another link — undo that first.', 409);
    // the people in it (Phase 4): no release / agreement, rights ended, Instagram not allowed, or their approval pending → blocked,
    // unless a manager posts it anyway with a reason (kept on the answer)
    const check = postingAllowed(asset);
    let override = '';
    if (check.block) {
      const o = cleanOverride(body, { isManager });
      if (!o.ok) return { ok: false, message: o.message ?? `It can't be marked posted: ${check.reasons.join(' ')}`, code: o.code ?? 409, reasons: check.reasons };
      override = o.reason;
    }
    const other = await MarketingAsset.findOne({ _id: { $ne: asset._id }, 'post.state': 'posted', 'post.shortcode': p.value.shortcode }).select('title').lean();
    if (other) return fail(`That Instagram post is marked for another output ("${other.title}").`, 409);
    const post = await postFor(asset, p.value, actor);
    if (post.taken) return fail('That Instagram post already belongs to another output.', 409);
    next = await MarketingAsset.findOneAndUpdate(cond, { $set: { post: { state: 'posted', ...p.value, contentId: post.id, madePost: post.made, ...(post.prevShootId ? { prevShootId: post.prevShootId } : {}), note: override ? `Posted anyway: ${override}` : '', ...who } } }, { new: true }).lean();
    if (!next) return fail('Someone changed this output just now. Look again.', 409);
  } else if (action === 'skip') {
    if (was === 'posted') return fail('It is marked posted — undo that first.', 409);
    const s = cleanSkip(body);
    if (!s.ok) return fail(s.message);
    next = await MarketingAsset.findOneAndUpdate(cond, { $set: { post: { state: 'skipped', note: s.value.note, ...who } } }, { new: true }).lean();
    if (!next) return fail('Someone changed this output just now. Look again.', 409);
  } else if (action === 'undo') {
    if (!was) return fail('It is still to post.', 409);
    next = await MarketingAsset.findOneAndUpdate(cond, { $unset: { post: 1 } }, { new: true }).lean();
    if (!next) return fail('Someone changed this output just now. Look again.', 409);
    // the post it was tied to: one the server made (and Instagram never matched) is taken back; another is only untied
    if (was === 'posted' && asset.post.contentId) {
      const c = await ContentItem.findById(asset.post.contentId).select('igMediaId').lean();
      if (c && asset.post.madePost && !c.igMediaId) await ContentItem.updateOne({ _id: c._id }, { $set: { status: 'cancelled', assetId: null, shootId: null } });
      // untied: it goes back to the shoot it was on before (none when tying it here gave it this shoot) — else it would still count as
      // one of this shoot's outputs, and again once the output is posted (audit CP-8)
      else if (c) await ContentItem.updateOne({ _id: c._id, assetId: asset._id }, { $set: { assetId: null, shootId: asset.post.prevShootId ?? null } });
    }
  } else return fail('Choose Posted, Not posting or Undo.');
  await syncShootProgress(asset.shootId);
  return { ok: true, view: (await outputViews([next]))[0] };
};

// ── posts made elsewhere (audit CP-9 / TL-2, 2026-12-17) ─────────────────────────────────────────────────────────────────────────
// A shoot's output posted from the Socials calendar, or found on Instagram by the sync, is the same output going out: it is marked
// posted here too (so Ready to post, the reminders and the shoot's progress agree). The calendar checks the people in it before it
// publishes (checkSocialsPost); a post the Instagram sync finds was already out — it is recorded, and when its checks were not
// cleared the reviewers are told once.

/** The release platform a Socials post's platform is checked against ("instagram", "facebook", "youtube"; others as named). */
export const releasePlatformOf = (platform) => String(platform ?? 'instagram').toLowerCase();

/**
 * Before the Socials calendar publishes a post made from a shoot's output: may it? → { ok: true, override } | { ok: false, code,
 * message, reasons }. [body] may carry { override: true, overrideReason } (a manager posting it anyway).
 */
export const checkSocialsPost = async ({ assetId, platform, body = {}, isManager = false }) => {
  if (!assetId) return { ok: true, override: '' };
  const asset = await MarketingAsset.findOne({ _id: assetId, ...OUTPUT_BASE }).select('rights talentApproval post').lean();
  if (!asset || asset.post?.state === 'posted') return { ok: true, override: '' };
  const check = postingAllowed(asset, todayIst(), releasePlatformOf(platform));
  if (!check.block) return { ok: true, override: '' };
  const o = cleanOverride(body, { isManager });
  if (!o.ok) return { ok: false, code: o.code ?? 409, message: o.message ?? `It can't be published yet: ${check.reasons.join(' ')}`, reasons: check.reasons };
  return { ok: true, override: o.reason };
};

/**
 * Published Socials posts made from a shoot's output the output does not know yet → the output is marked posted ([via] 'socials' or
 * 'instagram'). [filter] narrows the posts (one post after a save; the sync's posts). → how many were marked. Never throws.
 */
export const markOutputsPostedElsewhere = async (filter = {}, { via = 'socials', actor = null, override = '' } = {}) => {
  try {
    const open = await MarketingAsset.find({ ...OUTPUT_BASE, 'post.state': { $exists: false } }).select('_id').limit(3000).lean();
    if (!open.length) return 0;
    const posts = await ContentItem.find({ ...filter, status: 'published', assetId: { $in: open.map((a) => a._id) } }).select('assetId permalink publishedDate platform title').lean();
    let n = 0;
    const blocked = [];
    for (const p of posts) {
      const asset = await MarketingAsset.findOne({ _id: p.assetId, ...OUTPUT_BASE, 'post.state': { $exists: false } }).lean();
      if (!asset) continue;
      const check = postingAllowed(asset, todayIst(), releasePlatformOf(p.platform));
      const note = override ? `Posted anyway: ${override}` : check.block ? `Posted before its checks were cleared: ${check.reasons.join(' ')}` : '';
      const code = igShortcode(p.permalink ?? '');
      const post = { state: 'posted', postedAt: p.publishedDate ?? new Date(), contentId: p._id, madePost: false, via, note: note.slice(0, 300), at: new Date(), byName: actor?.name ?? (via === 'instagram' ? 'Instagram sync' : '') };
      if (p.permalink) post.permalink = p.permalink;
      if (code) post.shortcode = code;
      if (actor?._id) post.by = actor._id;
      const r = await MarketingAsset.updateOne({ _id: asset._id, 'post.state': { $exists: false } }, { $set: { post } });
      if (!r.modifiedCount) continue;
      n += 1;
      if (check.block && !override) blocked.push({ asset, reasons: check.reasons });
      await syncShootProgress(asset.shootId);
    }
    if (blocked.length) {
      const to = await reviewerIds();
      for (const b of blocked) {
        await notify({ recipients: to, type: NOTIFICATION_TYPES.SHOOT_REMINDER, title: `Posted before its checks: ${b.asset.title}`.slice(0, 200), body: b.reasons.join(' ').slice(0, 600), link: '/marketing/portfolio?tab=ready', createdBy: actor?._id ?? null }).catch(() => null);
      }
    }
    return n;
  } catch (err) {
    console.error('markOutputsPostedElsewhere failed:', err.message);
    return 0;
  }
};

/** A Socials post taken back (not published any more, or deleted): the output it had marked posted is to post again. Never throws. */
export const unmarkOutputPost = async (contentId) => {
  try {
    const asset = await MarketingAsset.findOne({ 'post.contentId': contentId, 'post.via': { $in: ['socials', 'instagram'] } }).select('shootId').lean();
    if (!asset) return 0;
    const r = await MarketingAsset.updateOne({ _id: asset._id, 'post.contentId': contentId }, { $unset: { post: 1 } });
    if (r.modifiedCount) await syncShootProgress(asset.shootId);
    return r.modifiedCount;
  } catch (err) {
    console.error('unmarkOutputPost failed:', err.message);
    return 0;
  }
};
