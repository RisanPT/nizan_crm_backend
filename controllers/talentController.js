import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import MarketingShoot from '../models/MarketingShoot.js';
import MarketingAsset from '../models/MarketingAsset.js';
import MarketingCelebrity from '../models/MarketingCelebrity.js';
import MarketingVendor from '../models/MarketingVendor.js';
import TalentRelease from '../models/TalentRelease.js';
import TalentAgreement from '../models/TalentAgreement.js';
import Booking from '../models/Booking.js';
import Lead from '../models/Lead.js';
import { canManageCreative } from './marketingEodController.js';
import { isLeadership } from '../utils/leadership.js';
import * as T from '../utils/talent.js';
import { RELEASE_PLATFORMS } from '../models/TalentRelease.js';
import { agreementView, consentsOf, finalsLink, maySeeTalentPrivate, refreshRightsOfPerson, refreshShootRights, releaseFor, releaseView, syncTalent, talentPageUrl, todayIst } from '../services/talent.js';
import { consentForBookings } from '../services/postConsent.js';

// TALENT on a shoot and the Talent list's private parts (2026-12-17, Portfolio automation Phases 4–5): the shoot's people (brides from
// bookings, models, celebrities, influencers, others), their releases and agreements, the "see it first" and finals links, ratings of
// models and vendors after a shoot. Behind the Portfolio guard (routes/marketingPortfolioRoutes.js). Rules: utils/talent.js.

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const bad = (res, message, status = 400) => {
  res.status(status);
  throw new Error(message);
};
const canSee = (u) => maySeeTalentPrivate(u, canManageCreative);

const loadShoot = async (res, id) => {
  if (!mongoose.isValidObjectId(id)) bad(res, 'That shoot was not found.', 404);
  const s = await MarketingShoot.findById(id).lean();
  if (!s) bad(res, 'That shoot was not found.', 404);
  return s;
};

/** May [user] send this shoot's links (releases, finals) — the private side — or is it its own planner? */
const maySend = (user, shoot) => canSee(user) || idOf(shoot.createdBy) === idOf(user?._id);

/** The shoot's people as the app reads them. */
const linesView = async (shoot, req) => {
  const today = todayIst();
  const consents = await consentsOf(shoot, today);
  const releases = await TalentRelease.find({ shootId: shoot._id, status: { $ne: 'revoked' } }).sort({ createdAt: -1 }).lean();
  const people = await MarketingCelebrity.find({ _id: { $in: (shoot.talent ?? []).map((l) => l.talentId).filter(Boolean) } }).select('name instagram kind isMinor status photoUrl').lean();
  const personOf = new Map(people.map((p) => [idOf(p), p]));
  const see = canSee(req.user);
  const send = maySend(req.user, shoot);
  // the same people on another shoot that day; the same vendors too (Phase 5)
  const sameDay = await MarketingShoot.find({ _id: { $ne: shoot._id }, shootDate: shoot.shootDate, status: { $ne: 'cancelled' } }).select('title shootDate status talent vendors').lean();
  const clashes = T.talentClashes({ ...shoot, id: idOf(shoot) }, sameDay.map((o) => ({ ...o, id: idOf(o) })));
  const vendorClashes = (shoot.vendors ?? []).map((v) => ({ vendorId: idOf(v.vendorId), shoots: sameDay.filter((o) => (o.vendors ?? []).some((x) => idOf(x.vendorId) === idOf(v.vendorId))).map((o) => o.title) })).filter((v) => v.shoots.length);
  const vendorNames = new Map((await MarketingVendor.find({ _id: { $in: vendorClashes.map((v) => v.vendorId) } }).select('name').lean()).map((v) => [idOf(v), v.name]));
  return {
    canSeePrivate: see,
    canSend: send,
    platforms: RELEASE_PLATFORMS,
    items: (shoot.talent ?? []).map((l) => {
      const p = personOf.get(idOf(l.talentId));
      const mine = releases.filter((r) => r.talentKey === l.key);
      const release = mine.find((r) => r.status === 'signed') ?? mine[0] ?? null;
      const c = consents.get(l.key);
      return {
        key: l.key,
        kind: l.kind,
        kindLabel: T.KIND_LABELS[l.kind] ?? 'Other',
        talentId: l.talentId ? idOf(l.talentId) : null,
        bookingId: l.bookingId ? idOf(l.bookingId) : null,
        name: l.name,
        role: l.role ?? '',
        instagram: p?.instagram ?? '',
        photoUrl: p?.photoUrl ?? '',
        isMinor: !!p?.isMinor,
        doNotContact: p?.status === 'do_not_contact',
        fee: see ? l.fee ?? null : null,
        agreementId: l.agreementId ? idOf(l.agreementId) : null,
        consent: c ? { state: c.state, label: c.label, until: c.until, platforms: c.platforms, mayTag: c.mayTag, approvalNeeded: c.approvalNeeded, needs: c.needs } : null,
        // the private side (signatures, a guardian's name) for those who may see it; the shoot's planner gets where it stands and the
        // link to send (audit TL-10); anyone else where it stands
        release: !release
          ? null
          : see
            ? { ...releaseView(release), url: release.status === 'pending' ? talentPageUrl(req, 'release', release.token) : '' }
            : send
              ? { id: idOf(release), status: releaseView(release).status, expiresAt: release.expiresAt, url: release.status === 'pending' ? talentPageUrl(req, 'release', release.token) : '' }
              : { status: releaseView(release).status },
      };
    }),
    clashes,
    vendorClashes: vendorClashes.map((v) => ({ ...v, name: vendorNames.get(v.vendorId) ?? 'A vendor' })),
  };
};

// @route GET /shoots/:id/talent
export const getShootTalent = asyncHandler(async (req, res) => {
  let shoot = await loadShoot(res, req.params.id);
  // a shoot from before shows its bride and celebrities as lines — read only; they are written when the list is saved (audit TL-19)
  shoot = (await syncTalent(shoot, undefined, { save: false })) ?? shoot;
  res.json(await linesView(shoot, req));
});

// @route PUT /shoots/:id/talent { talent: [{ key?, kind, talentId?, bookingId?, name?, role?, fee?, agreementId? }] }
export const saveShootTalent = asyncHandler(async (req, res) => {
  if (isLeadership(req.user)) bad(res, 'Leadership sees the shoots; Marketing plans them.', 403);
  const shoot = await loadShoot(res, req.params.id);
  if (shoot.status === 'cancelled') bad(res, 'The shoot is cancelled — bring it back before changing who is in it.', 409);
  const v = T.cleanTalentLines(req.body?.talent, { old: shoot.talent ?? [], canSeeFees: canSee(req.user), seq: shoot.talentSeq ?? 0 });
  if (!v.ok) bad(res, v.message);
  // every talent-list person must exist; a new one must not be archived or marked "Do not contact"
  const ids = v.value.map((l) => l.talentId).filter(Boolean);
  const found = ids.length ? await MarketingCelebrity.find({ _id: { $in: ids } }).select('name archived status').lean() : [];
  if (found.length !== new Set(ids).size) bad(res, 'Someone on the list is no longer in Talent.', 404);
  const before = new Set((shoot.talent ?? []).map((l) => idOf(l.talentId)).filter(Boolean));
  const blocked = found.find((c) => !before.has(idOf(c)) && (c.archived || c.status === 'do_not_contact'));
  if (blocked) bad(res, blocked.archived ? `${blocked.name} is archived. Bring them back in Talent first.` : `${blocked.name} is marked "Do not contact" — change that on their Talent page first.`, 409);
  const bookingIds = v.value.map((l) => l.bookingId).filter(Boolean);
  if (bookingIds.length && (await Booking.countDocuments({ _id: { $in: bookingIds } })) !== new Set(bookingIds).size) bad(res, 'A bride\'s booking was not found.', 404);
  // an agreement on a line is that person's, and covers this shoot (names it, or names none) — audit TL-6
  for (const l of v.value) {
    if (!l.agreementId) continue;
    if (!l.talentId || !(await TalentAgreement.exists({ _id: l.agreementId, talentId: l.talentId }))) bad(res, `That agreement is not ${l.name || 'their'} agreement.`, 400);
    if (!(await TalentAgreement.exists({ _id: l.agreementId, $or: [{ shootIds: { $size: 0 } }, { shootIds: shoot._id }] }))) bad(res, `${l.name || 'Their'} agreement is for other shoots — add this shoot to it first.`, 409);
  }
  const saved = await syncTalent(shoot, v.value, { seq: v.seq });
  await refreshShootRights(shoot._id);
  res.json(await linesView(saved, req));
});

// @route POST /shoots/:id/talent/:key/release { platforms, until, mayTag, approvalNeeded, renew?, isMinor? } → the link + the WhatsApp text
export const sendRelease = asyncHandler(async (req, res) => {
  const shoot = await loadShoot(res, req.params.id);
  if (!maySend(req.user, shoot)) bad(res, 'Releases are sent by a Marketing Manager, the Creative Director or the shoot\'s planner.', 403);
  if (shoot.status === 'cancelled') bad(res, 'The shoot is cancelled.', 409);
  const r = await releaseFor(shoot, String(req.params.key), req.body ?? {}, req.user);
  if (!r.ok) bad(res, r.message, r.code);
  const url = talentPageUrl(req, 'release', r.release.token);
  res.json({ release: releaseView(r.release), url, whatsappText: T.releaseMessage({ name: r.release.name, shootTitle: shoot.title, shootDate: shoot.shootDate, url }) });
});

// @route POST /shoots/:id/finals-link → the bride's private 30-day page of her finals + the WhatsApp text
export const shootFinalsLink = asyncHandler(async (req, res) => {
  const shoot = await loadShoot(res, req.params.id);
  if (!maySend(req.user, shoot)) bad(res, 'The finals are sent by a Marketing Manager, the Creative Director or the shoot\'s planner.', 403);
  if (!shoot.bookingId) bad(res, 'Only a shoot of a bride\'s booking has her finals page.', 409);
  const n = await MarketingAsset.countDocuments({ shootId: shoot._id, isFinal: true, stage: 'approved', tags: { $ne: 'raw-folder' } });
  if (!n) bad(res, 'Nothing is approved yet.', 409);
  const share = await finalsLink(shoot);
  const url = talentPageUrl(req, 'finals', share.token);
  const bride = await Booking.findById(shoot.bookingId).select('customerName').lean();
  res.json({ url, expiresAt: share.expiresAt, count: n, whatsappText: `Hi ${bride?.customerName ?? ''}! Your videos from Team N Makeovers are ready 💛 Watch and download them here (open for 30 days): ${url}`.replace(/\s+/g, ' ').trim() });
});

// @route POST /outputs/:id/watch-link → the "see it first" link again (for the person or their manager)
export const outputWatchLink = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) bad(res, 'That output was not found.', 404);
  const a = await MarketingAsset.findById(req.params.id).select('title talentApproval shootId').lean();
  if (!a?.talentApproval?.state) bad(res, 'Nobody asked to see this one first.', 404);
  if (!canSee(req.user)) bad(res, 'Only a Marketing Manager or the Creative Director sends this link.', 403);
  if (!a.talentApproval.token || a.talentApproval.state !== 'waiting') bad(res, 'They already answered. A new version, approved again, asks them again.', 409);
  // sent again: open for another week (audit TL-9 — an expired link could not be renewed)
  const expiresAt = new Date(Date.now() + T.WATCH_DAYS * 864e5);
  await MarketingAsset.updateOne({ _id: a._id, 'talentApproval.token': a.talentApproval.token }, { $set: { 'talentApproval.expiresAt': expiresAt } });
  const url = talentPageUrl(req, 'watch', a.talentApproval.token);
  res.json({ url, state: a.talentApproval.state, expiresAt, whatsappText: `Hi! Here is "${a.title}" from Team N Makeovers, before it is posted. Please watch it and tap Approve, or tell us what to change: ${url}` });
});

// ── brides (never typed — read from the bookings that have a shoot or content) ────────────────────────────────────────────────

// @route GET /talent/brides?q=
export const listBrides = asyncHandler(async (req, res) => {
  const q = String(req.query.q ?? '').trim().slice(0, 80);
  const shoots = await MarketingShoot.find({ bookingId: { $ne: null }, status: { $ne: 'cancelled' } }).select('bookingId title shootDate').sort({ shootDate: -1 }).limit(500).lean();
  const ids = [...new Set(shoots.map((s) => idOf(s.bookingId)))];
  const rx = q ? new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') : null;
  const bookings = ids.length ? await Booking.find({ _id: { $in: ids }, ...(rx ? { customerName: rx } : {}) }).select('customerName selectedDates district status').lean() : [];
  const consent = await consentForBookings(bookings.map((b) => idOf(b)));
  const outputs = ids.length ? await MarketingAsset.aggregate([{ $match: { shootId: { $in: shoots.map((s) => s._id) }, isFinal: true, stage: 'approved' } }, { $group: { _id: '$shootId', n: { $sum: 1 } } }]) : [];
  const outOf = new Map(outputs.map((o) => [idOf(o._id), o.n]));
  res.json({
    items: bookings.map((b) => {
      const mine = shoots.filter((s) => idOf(s.bookingId) === idOf(b));
      const c = consent.get(idOf(b));
      return { bookingId: idOf(b), name: b.customerName ?? '', day: (b.selectedDates ?? [])[0] ?? '', place: b.district ?? '', shoots: mine.map((s) => ({ id: idOf(s), title: s.title, shootDate: s.shootDate })), outputs: mine.reduce((t, s) => t + (outOf.get(idOf(s)) ?? 0), 0), consent: c ? { state: c.state, label: c.label ?? '' } : null };
    }),
  });
});

// ── agreements (celebrities; influencers may have one too) ────────────────────────────────────────────────────────────────────

const cleanAgreement = (b = {}, today, stored = null) => {
  const out = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
  if (has('title')) out.title = String(b.title ?? '').trim().slice(0, 160);
  if (has('fee')) {
    const n = Number(b.fee);
    if (!Number.isFinite(n) || n < 0 || n > 1e8) return { ok: false, message: 'The fee must be an amount in rupees.' };
    out.fee = Math.round(n);
  }
  if (has('deliverables')) {
    if (!Array.isArray(b.deliverables) || b.deliverables.length > 20) return { ok: false, message: 'Up to 20 deliverables.' };
    out.deliverables = b.deliverables.map((d, i) => ({
      key: String(d?.key ?? `d${i + 1}`).slice(0, 12),
      label: String(d?.label ?? '').trim().slice(0, 120) || 'Post',
      count: Math.max(1, Math.min(50, Number.parseInt(d?.count, 10) || 1)),
      links: (Array.isArray(d?.links) ? d.links : []).map((x) => String(x ?? '').trim()).filter((x) => /^https:\/\//i.test(x)).slice(0, 50),
    }));
  }
  if (has('platforms') || has('until') || has('approvalNeeded') || has('mayTag')) {
    // one term changed keeps the others as stored (audit TL-8: an edit had reset the end day, tagging, "see it first", platforms)
    const keep = (k, dflt) => (has(k) ? b[k] : stored ? stored[k] : dflt);
    const until = keep('until', '') ?? '';
    // the end day is checked against today only when it is the one being changed (an old one stays as it is)
    const checkDay = has('until') && b.status !== 'signed' ? today : '';
    const t = T.cleanReleaseTerms({ platforms: keep('platforms', ['instagram']) ?? ['instagram'], until, mayTag: keep('mayTag', true), approvalNeeded: keep('approvalNeeded', true) !== false }, RELEASE_PLATFORMS, checkDay);
    if (!t.ok) return t;
    Object.assign(out, t.value);
  }
  if (has('status')) {
    if (!['draft', 'signed', 'ended'].includes(b.status)) return { ok: false, message: 'Choose draft, signed or ended.' };
    out.status = b.status;
  }
  if (has('signedOn')) {
    const d = String(b.signedOn ?? '').trim();
    if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) return { ok: false, message: 'The signing day must be YYYY-MM-DD.' };
    out.signedOn = d;
  }
  if (has('pdfUrl')) {
    const u = String(b.pdfUrl ?? '').trim();
    if (u && !/^https:\/\//i.test(u)) return { ok: false, message: 'The signed copy must be a link starting with https://.' };
    out.pdfUrl = u;
  }
  if (has('notes')) out.notes = String(b.notes ?? '').trim().slice(0, 1000);
  if (has('shootIds')) out.shootIds = (Array.isArray(b.shootIds) ? b.shootIds : []).filter((x) => mongoose.isValidObjectId(x)).slice(0, 50);
  return { ok: true, value: out };
};

// @route GET /talent/:id/agreements
export const listAgreements = asyncHandler(async (req, res) => {
  if (!canSee(req.user)) bad(res, 'Agreements are seen by Marketing managers, the Creative Director, Finance and admins.', 403);
  if (!mongoose.isValidObjectId(req.params.id)) bad(res, 'Not found.', 404);
  res.json({ items: (await TalentAgreement.find({ talentId: req.params.id }).sort({ createdAt: -1 }).lean()).map(agreementView) });
});

// @route POST /talent/:id/agreements
export const createAgreement = asyncHandler(async (req, res) => {
  if (!canManageCreative(req.user)) bad(res, 'Agreements are made by a Marketing Manager or the Creative Director.', 403);
  if (!mongoose.isValidObjectId(req.params.id) || !(await MarketingCelebrity.exists({ _id: req.params.id }))) bad(res, 'That person is not in Talent.', 404);
  const v = cleanAgreement({ platforms: ['instagram'], ...req.body }, todayIst());
  if (!v.ok) bad(res, v.message);
  const a = await TalentAgreement.create({ ...v.value, talentId: req.params.id, createdByName: req.user?.name ?? '' });
  // made already signed: their shoots' outputs read their rights again (audit TL-7)
  await refreshRightsOfPerson(a.talentId, a.shootIds ?? []);
  res.status(201).json(agreementView(a.toObject()));
});

// @route PUT /agreements/:id — the terms, signed (with its day and copy), a deliverable's links, ended
export const updateAgreement = asyncHandler(async (req, res) => {
  if (!canManageCreative(req.user)) bad(res, 'Agreements are changed by a Marketing Manager or the Creative Director.', 403);
  if (!mongoose.isValidObjectId(req.params.id)) bad(res, 'That agreement was not found.', 404);
  const a = await TalentAgreement.findById(req.params.id);
  if (!a) bad(res, 'That agreement was not found.', 404);
  const v = cleanAgreement(req.body ?? {}, todayIst(), a.toObject());
  if (!v.ok) bad(res, v.message);
  if (v.value.status === 'signed' && !(v.value.signedOn || a.signedOn)) v.value.signedOn = todayIst();
  const oldShoots = (a.shootIds ?? []).map(idOf);
  Object.assign(a, v.value);
  await a.save();
  // the shoots it covers — and covered before (a shoot taken off it), and the person's other shoots (a standing one) — read their
  // outputs' rights again (audit TL-7)
  const pinnedOn = await MarketingShoot.find({ 'talent.agreementId': a._id }).select('_id').lean();
  await refreshRightsOfPerson(a.talentId, [...oldShoots, ...(a.shootIds ?? []).map(idOf), ...pinnedOn.map(idOf)]);
  res.json(agreementView(a.toObject()));
});

// ── ratings after a shoot (models: punctuality + on camera; vendors: one score) ─────────────────────────────────────────────

const score = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
};

const ratedShoot = async (res, shootId) => {
  const s = await loadShoot(res, shootId);
  if (!['completed', 'post_production', 'in_production'].includes(s.status) && s.shootDate > todayIst()) bad(res, 'Rate them after the shoot day.', 409);
  return s;
};

// @route POST /talent/:id/rate { shootId, punctuality, onCamera, note }
export const rateTalent = asyncHandler(async (req, res) => {
  if (isLeadership(req.user)) bad(res, 'Leadership sees ratings; Marketing gives them.', 403);
  const s = await ratedShoot(res, req.body?.shootId);
  if (!(s.talent ?? []).some((l) => idOf(l.talentId) === String(req.params.id))) bad(res, 'They are not on that shoot.', 409);
  const punctuality = score(req.body?.punctuality);
  const onCamera = score(req.body?.onCamera);
  if (!punctuality || !onCamera) bad(res, 'Give 1 to 5 for punctuality and on camera.');
  const entry = { shootId: s._id, punctuality, onCamera, note: String(req.body?.note ?? '').trim().slice(0, 300), byName: req.user?.name ?? '', at: new Date() };
  await MarketingCelebrity.updateOne({ _id: req.params.id }, { $pull: { ratings: { shootId: s._id } } });
  await MarketingCelebrity.updateOne({ _id: req.params.id }, { $push: { ratings: { $each: [entry], $slice: -100 } } });
  const c = await MarketingCelebrity.findById(req.params.id).select('ratings').lean();
  res.json({ rating: T.averageRating(c?.ratings ?? []), ratingCount: (c?.ratings ?? []).length });
});

// @route POST /vendors/:id/rate { shootId, score, note } — the vendor's rating becomes the average of its shoots' ratings
export const rateVendor = asyncHandler(async (req, res) => {
  if (isLeadership(req.user)) bad(res, 'Leadership sees ratings; Marketing gives them.', 403);
  const s = await ratedShoot(res, req.body?.shootId);
  if (!(s.vendors ?? []).some((v) => idOf(v.vendorId) === String(req.params.id))) bad(res, 'That vendor is not on that shoot.', 409);
  const n = score(req.body?.score);
  if (!n) bad(res, 'Give 1 to 5.');
  const entry = { shootId: s._id, score: n, note: String(req.body?.note ?? '').trim().slice(0, 300), byName: req.user?.name ?? '', at: new Date() };
  await MarketingVendor.updateOne({ _id: req.params.id }, { $pull: { ratings: { shootId: s._id } } });
  await MarketingVendor.updateOne({ _id: req.params.id }, { $push: { ratings: { $each: [entry], $slice: -200 } } });
  const v = await MarketingVendor.findById(req.params.id).select('ratings').lean();
  const xs = (v?.ratings ?? []).map((r) => r.score);
  const avg = xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : 0;
  await MarketingVendor.updateOne({ _id: req.params.id }, { $set: { rating: avg } });
  res.json({ rating: avg, ratingCount: xs.length });
});

// @route GET /shoots/:id/to-rate — after a shoot: its models and vendors not rated for it yet (the owner is asked)
export const shootToRate = asyncHandler(async (req, res) => {
  const s = await loadShoot(res, req.params.id);
  const ids = (s.talent ?? []).filter((l) => l.kind === 'model' && l.talentId).map((l) => l.talentId);
  const [models, vendors] = await Promise.all([
    ids.length ? MarketingCelebrity.find({ _id: { $in: ids } }).select('name ratings').lean() : [],
    (s.vendors ?? []).length ? MarketingVendor.find({ _id: { $in: s.vendors.map((v) => v.vendorId) } }).select('name ratings').lean() : [],
  ]);
  const notRated = (list) => list.filter((x) => !(x.ratings ?? []).some((r) => idOf(r.shootId) === idOf(s))).map((x) => ({ id: idOf(x), name: x.name }));
  res.json({ due: s.status === 'completed' || s.shootDate <= todayIst(), models: notRated(models), vendors: notRated(vendors) });
});

// ── a lead / booking tagged to a talent-list person (their Results) ───────────────────────────────────────────────────────────

// @route PUT /talent/:id/tag { leadId? | bookingId?, on: true|false }
export const tagTalent = asyncHandler(async (req, res) => {
  if (isLeadership(req.user)) bad(res, 'Leadership sees results; Marketing tags them.', 403);
  if (!mongoose.isValidObjectId(req.params.id) || !(await MarketingCelebrity.exists({ _id: req.params.id }))) bad(res, 'That person is not in Talent.', 404);
  const on = req.body?.on !== false;
  const Model = req.body?.leadId ? Lead : req.body?.bookingId ? Booking : null;
  const id = req.body?.leadId ?? req.body?.bookingId;
  if (!Model || !mongoose.isValidObjectId(id)) bad(res, 'Choose the lead or the booking.');
  const r = await Model.updateOne(on ? { _id: id } : { _id: id, talentId: req.params.id }, { $set: { talentId: on ? req.params.id : null } });
  if (!r.matchedCount) bad(res, on ? 'That lead / booking was not found.' : 'It is not tagged to them.', 404);
  res.json({ ok: true });
});
