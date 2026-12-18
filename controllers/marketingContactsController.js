import asyncHandler from 'express-async-handler';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import MarketingCelebrity from '../models/MarketingCelebrity.js';
import MarketingVendor from '../models/MarketingVendor.js';
import MarketingShoot from '../models/MarketingShoot.js';
import MarketingAsset from '../models/MarketingAsset.js';
import { toDateStr, canManageCreative } from './marketingEodController.js';
import * as C from '../utils/marketingContacts.js';
import * as TL from '../utils/talent.js';
import { maySeeTalentPrivate, talentExtras } from '../services/talent.js';

// Portfolio Management → Celebrities and Vendors (routes/marketingPortfolioRoutes.js, /api/marketing/portfolio/celebrities|vendors).
// Anyone who may open Portfolio Management adds and edits them (like a shoot plan); deleting is for a Marketing Manager or the Creative
// Director, and only for someone no shoot names — otherwise they are archived, so the shoots keep their record. The rules:
// utils/marketingContacts.js.

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const bad = (res, message, status = 400) => {
  res.status(status);
  throw new Error(message);
};
const escapeRx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exactName = (name) => new RegExp(`^${escapeRx(name.trim())}$`, 'i');
const LIVE = { status: { $ne: 'cancelled' } };
const shootBrief = (s) => ({ id: idOf(s), title: s.title, shootDate: s.shootDate, status: s.status, brand: s.brand ?? 'main', category: s.category ?? '', coverUrl: s.coverUrl ?? '' });
const assetBrief = (a) => ({ id: idOf(a), title: a.title, kind: a.kind, media: a.media, stage: a.stage, url: a.url, thumbUrl: a.thumbUrl || '', isFinal: !!a.isFinal, shootId: a.shootId ? idOf(a.shootId) : null });

const findOr404 = async (res, Model, id, what) => {
  if (!mongoose.isValidObjectId(id)) bad(res, `That ${what} was not found.`, 404);
  const doc = await Model.findById(id);
  if (!doc) bad(res, `That ${what} was not found.`, 404);
  return doc;
};

/** A name already in the list (archived ones too) → refused, saying where to find it. */
const refuseDuplicate = async (res, Model, name, what, exceptId = null) => {
  const other = await Model.findOne({ name: exactName(name), ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).select('name archived').lean();
  if (other) bad(res, `${other.name} is already in the ${what} list${other.archived ? ' (archived — show archived to find them)' : ''}.`, 409);
};

const listQuery = (req) => {
  const q = String(req.query.q ?? '').trim().slice(0, 80);
  const archived = req.query.archived === '1' || req.query.archived === 'true';
  return { q, archived, rx: q ? new RegExp(escapeRx(q), 'i') : null };
};

// ── Celebrities ──────────────────────────────────────────────────────────────

// fees, phone numbers and emails: Marketing managers, the Creative Director, Finance and admins only (Phase 4) — others see '' / null
const celebrityRow = (c, totals, assets, { canSee = true } = {}) => ({
  id: idOf(c),
  name: c.name,
  kind: c.kind ?? 'celebrity',
  kindLabel: TL.KIND_LABELS[c.kind ?? 'celebrity'] ?? 'Other',
  birthday: c.birthday ?? '',
  isMinor: !!c.isMinor,
  guardianName: canSee ? c.guardianName ?? '' : '',
  rateCard: canSee ? c.rateCard ?? '' : '',
  agencyId: c.agencyId ? idOf(c.agencyId) : null,
  followUpOn: c.followUpOn ?? '',
  rating: TL.averageRating(c.ratings ?? []),
  ratingCount: (c.ratings ?? []).length,
  canSeePrivate: canSee,
  profession: c.profession,
  professionLabel: C.PROFESSION_LABELS[c.profession] ?? 'Other',
  city: c.city ?? '',
  instagram: c.instagram ?? '',
  followers: c.followers ?? null,
  photoUrl: c.photoUrl ?? '',
  managerName: c.managerName ?? '',
  managerPhone: canSee ? c.managerPhone ?? '' : '',
  managerEmail: canSee ? c.managerEmail ?? '' : '',
  feeMin: canSee ? c.feeMin ?? null : null,
  feeMax: canSee ? c.feeMax ?? null : null,
  feeText: canSee ? C.feeText(c.feeMin ?? null, c.feeMax ?? null) : '',
  status: c.status,
  statusLabel: C.STATUS_LABELS[c.status] ?? '',
  notes: c.notes ?? '',
  archived: !!c.archived,
  shoots: totals?.shoots ?? 0,
  lastShoot: totals?.lastShoot ?? null,
  portfolio: assets ?? 0,
  lastContact: C.interactionsNewestFirst(c.interactions ?? [])[0]?.date ?? null,
  interactionCount: (c.interactions ?? []).length,
});

/** Gallery items per celebrity, through the shoots that name them. */
const portfolioCounts = async (shoots) => {
  const ids = shoots.map((s) => s._id);
  if (!ids.length) return new Map();
  const rows = await MarketingAsset.aggregate([{ $match: { shootId: { $in: ids } } }, { $group: { _id: '$shootId', n: { $sum: 1 } } }]);
  const byShoot = new Map(rows.map((r) => [idOf(r._id), r.n]));
  const out = new Map();
  for (const s of shoots) for (const c of new Set((s.celebrityIds ?? []).map(idOf))) out.set(c, (out.get(c) ?? 0) + (byShoot.get(idOf(s)) ?? 0));
  return out;
};

// GET /celebrities?q=&status=&archived=1
export const listCelebrities = asyncHandler(async (req, res) => {
  const { q, archived, rx } = listQuery(req);
  const status = String(req.query.status ?? 'all');
  const kind = String(req.query.kind ?? 'all');
  const canSee = maySeeTalentPrivate(req.user, canManageCreative);
  const base = { archived: archived ? true : { $ne: true } };
  const all = await MarketingCelebrity.find(base).sort({ name: 1 }).collation({ locale: 'en', strength: 2 }).lean();
  const shoots = await MarketingShoot.find({ celebrityIds: { $exists: true, $ne: [] }, ...LIVE }).select('celebrityIds shootDate status').lean();
  const [totals, assets] = [C.celebrityTotals(shoots), await portfolioCounts(shoots)];
  const counts = { all: all.length, ...Object.fromEntries(C.CELEBRITY_STATUSES.map((s) => [s, all.filter((c) => c.status === s).length])) };
  const kinds = { all: all.length, ...Object.fromEntries(TL.LINE_KINDS.filter((k) => k !== 'bride').map((k) => [k, all.filter((c) => (c.kind ?? 'celebrity') === k).length])) };
  let items = all;
  if (kind !== 'all' && TL.LINE_KINDS.includes(kind)) items = items.filter((c) => (c.kind ?? 'celebrity') === kind);
  if (status !== 'all' && C.CELEBRITY_STATUSES.includes(status)) items = items.filter((c) => c.status === status);
  if (rx) items = items.filter((c) => rx.test(c.name) || rx.test(c.city ?? '') || rx.test(c.instagram ?? '') || rx.test(c.managerName ?? '') || rx.test(C.PROFESSION_LABELS[c.profession] ?? ''));
  res.json({ counts, kinds, canSeePrivate: canSee, items: items.map((c) => celebrityRow(c, totals.get(idOf(c)), assets.get(idOf(c)), { canSee })) });
});

// GET /celebrities/:id — with their shoots, their portfolio (the gallery items of those shoots) and every contact, newest first
export const getCelebrity = asyncHandler(async (req, res) => {
  const c = (await findOr404(res, MarketingCelebrity, req.params.id, 'celebrity')).toObject();
  const shoots = await MarketingShoot.find({ celebrityIds: c._id }).select('title shootDate status brand category coverUrl celebrityIds talent').sort({ shootDate: -1 }).lean();
  const live = shoots.filter((s) => s.status !== 'cancelled');
  const assets = live.length
    ? await MarketingAsset.find({ shootId: { $in: live.map((s) => s._id) } }).sort({ isFinal: -1, approvedAt: -1, createdAt: -1 }).limit(60).lean()
    : [];
  const total = live.length ? await MarketingAsset.countDocuments({ shootId: { $in: live.map((s) => s._id) } }) : 0;
  const canSee = maySeeTalentPrivate(req.user, canManageCreative);
  res.json({
    ...celebrityRow(c, C.celebrityTotals(live).get(idOf(c)), total, { canSee }),
    ...(await talentExtras(c, live, { canSee })),
    shootList: shoots.map(shootBrief),
    assets: assets.map(assetBrief),
    interactions: C.interactionsNewestFirst(c.interactions ?? []).map((i) => ({ key: i.key, date: i.date, kind: i.kind, kindLabel: C.INTERACTION_LABELS[i.kind] ?? 'Other', note: i.note, byName: i.byName ?? '', mine: idOf(i.byUser) === idOf(req.user?._id) })),
    canDelete: canManageCreative(req.user) && shoots.length === 0,
    canManage: canManageCreative(req.user), // may remove anyone's contact entry
  });
});

// POST /celebrities
export const createCelebrity = asyncHandler(async (req, res) => {
  const v = C.cleanCelebrityInput(req.body);
  if (!v.ok) bad(res, v.message);
  // anyone adding them may write down the fee and contacts they were given (nothing to overwrite yet); only managers, the CD, Finance
  // and admins read them back
  await refuseDuplicate(res, MarketingCelebrity, v.value.name, 'celebrities');
  // sent without a kind (the app's older form): from the profession — a model needs a release, a celebrity an agreement (TL-15)
  if (!v.value.kind) v.value.kind = TL.kindFromProfession(v.value.profession);
  const c = await MarketingCelebrity.create({ ...v.value, createdBy: req.user?._id ?? null });
  res.status(201).json(celebrityRow(c.toObject(), undefined, undefined, { canSee: maySeeTalentPrivate(req.user, canManageCreative) }));
});

// PUT /celebrities/:id — only what is sent changes (archived: true takes them out of the pickers)
export const updateCelebrity = asyncHandler(async (req, res) => {
  const c = await findOr404(res, MarketingCelebrity, req.params.id, 'celebrity');
  const v = C.cleanCelebrityInput(req.body, c.toObject());
  if (!v.ok) bad(res, v.message);
  if (v.value.name) await refuseDuplicate(res, MarketingCelebrity, v.value.name, 'celebrities', c._id);
  // fees and contacts are changed only by those who may see them (Phase 4) — a value typed by someone else is refused, never quietly
  // dropped (audit TL-14); the blanks they were shown come back blank and are left alone
  if (!maySeeTalentPrivate(req.user, canManageCreative)) {
    for (const k of ['feeMin', 'feeMax', 'managerPhone', 'managerEmail', 'rateCard', 'guardianName']) {
      const sent = v.value[k];
      const blank = sent === undefined || sent === null || sent === '' || (typeof sent === 'object' && !Object.values(sent ?? {}).some((x) => x !== null && x !== '' && x !== 0));
      if (!blank && JSON.stringify(sent) !== JSON.stringify(c[k]?.toObject?.() ?? c[k])) bad(res, 'Fees and contact details are changed by a Marketing Manager, the Creative Director or Finance.', 403);
      delete v.value[k];
    }
  }
  // "a minor" is taken off only by a Marketing Manager or the Creative Director — it decides whether a guardian signs (audit TL-23)
  if (v.value.isMinor === false && c.isMinor && !canManageCreative(req.user)) bad(res, 'Only a Marketing Manager or the Creative Director can change whether someone is a minor.', 403);
  Object.assign(c, v.value);
  await c.save();
  res.json(celebrityRow(c.toObject(), undefined, undefined, { canSee: maySeeTalentPrivate(req.user, canManageCreative) }));
});

// DELETE /celebrities/:id — a manager; never someone a shoot names (archive them instead)
export const deleteCelebrity = asyncHandler(async (req, res) => {
  if (!canManageCreative(req.user)) bad(res, 'Only a Marketing Manager or the Creative Director can delete a celebrity. Archive them instead.', 403);
  const c = await findOr404(res, MarketingCelebrity, req.params.id, 'celebrity');
  const n = await MarketingShoot.countDocuments({ celebrityIds: c._id });
  if (n) bad(res, `${c.name} is on ${n} shoot${n === 1 ? '' : 's'}. Archive them instead, so the shoots keep the record.`, 409);
  await c.deleteOne();
  res.json({ message: 'Celebrity deleted' });
});

// POST /celebrities/:id/interactions { date, kind, note }
export const addInteraction = asyncHandler(async (req, res) => {
  const c = await findOr404(res, MarketingCelebrity, req.params.id, 'celebrity');
  const v = C.cleanInteraction(req.body, toDateStr());
  if (!v.ok) bad(res, v.message);
  if ((c.interactions ?? []).length >= C.MAX_INTERACTIONS) bad(res, `A celebrity keeps at most ${C.MAX_INTERACTIONS} contacts. Remove old ones first.`);
  const entry = { key: crypto.randomUUID().slice(0, 12), ...v.value, byName: req.user?.name ?? '', byUser: req.user?._id ?? null, at: new Date() };
  await MarketingCelebrity.updateOne({ _id: c._id }, { $push: { interactions: entry } });
  res.status(201).json({ key: entry.key });
});

// DELETE /celebrities/:id/interactions/:key — the person who wrote it, or a manager
export const removeInteraction = asyncHandler(async (req, res) => {
  const c = await findOr404(res, MarketingCelebrity, req.params.id, 'celebrity');
  const entry = (c.interactions ?? []).find((i) => i.key === req.params.key);
  if (!entry) bad(res, 'That entry was already removed.', 404);
  if (idOf(entry.byUser) !== idOf(req.user?._id) && !canManageCreative(req.user)) bad(res, 'Only the person who wrote it, or a Marketing Manager, can remove it.', 403);
  await MarketingCelebrity.updateOne({ _id: c._id }, { $pull: { interactions: { key: entry.key } } });
  res.json({ message: 'Removed' });
});

// ── Vendors ──────────────────────────────────────────────────────────────────

const vendorRow = (v, totals) => ({
  id: idOf(v),
  name: v.name,
  type: v.type,
  typeLabel: C.VENDOR_TYPE_LABELS[v.type] ?? 'Other',
  contactName: v.contactName ?? '',
  phone: v.phone ?? '',
  email: v.email ?? '',
  instagram: v.instagram ?? '',
  portfolioUrl: v.portfolioUrl ?? '',
  city: v.city ?? '',
  rate: v.rate ?? null,
  rateUnit: v.rateUnit ?? 'per_day',
  rateText: v.rate == null ? '' : `₹${Number(v.rate).toLocaleString('en-IN')}${C.RATE_UNIT_LABELS[v.rateUnit] ? ` ${C.RATE_UNIT_LABELS[v.rateUnit]}` : ''}`,
  rateNote: v.rateNote ?? '',
  rating: v.rating ?? 0,
  ratingCount: (v.ratings ?? []).length, // shoots that rated them (Phase 5) — the rating is their average once there is one
  recentRatings: (v.ratings ?? []).slice(-5).reverse().map((r) => ({ score: r.score, note: r.note ?? '', byName: r.byName ?? '', at: r.at })),
  notes: v.notes ?? '',
  archived: !!v.archived,
  shoots: totals?.shoots ?? 0,
  agreedTotal: totals?.amount ?? 0,
  lastShoot: totals?.lastShoot ?? null,
});

// GET /vendors?q=&type=&archived=1
export const listVendors = asyncHandler(async (req, res) => {
  const { archived, rx } = listQuery(req);
  const type = String(req.query.type ?? 'all');
  const all = await MarketingVendor.find({ archived: archived ? true : { $ne: true } }).sort({ name: 1 }).collation({ locale: 'en', strength: 2 }).lean();
  const shoots = await MarketingShoot.find({ 'vendors.0': { $exists: true }, ...LIVE }).select('vendors shootDate status').lean();
  const totals = C.vendorTotals(shoots);
  const counts = { all: all.length, ...Object.fromEntries(C.VENDOR_TYPES.map((t) => [t, all.filter((v) => v.type === t).length])) };
  let items = all;
  if (type !== 'all' && C.VENDOR_TYPES.includes(type)) items = items.filter((v) => v.type === type);
  if (rx) items = items.filter((v) => rx.test(v.name) || rx.test(v.contactName ?? '') || rx.test(v.city ?? '') || rx.test(v.instagram ?? '') || rx.test(C.VENDOR_TYPE_LABELS[v.type] ?? ''));
  res.json({ counts, items: items.map((v) => vendorRow(v, totals.get(idOf(v)))) });
});

// GET /vendors/:id — with the shoots they worked on: what they did and the amount agreed there
export const getVendor = asyncHandler(async (req, res) => {
  const v = (await findOr404(res, MarketingVendor, req.params.id, 'vendor')).toObject();
  const shoots = await MarketingShoot.find({ 'vendors.vendorId': v._id }).select('title shootDate status brand category coverUrl vendors').sort({ shootDate: -1 }).lean();
  const jobs = shoots.flatMap((s) => (s.vendors ?? []).filter((x) => idOf(x.vendorId) === idOf(v)).map((x) => ({ shoot: shootBrief(s), service: x.service ?? '', amount: x.amount ?? null })));
  res.json({ ...vendorRow(v, C.vendorTotals(shoots).get(idOf(v))), jobs, canDelete: canManageCreative(req.user) && shoots.length === 0 });
});

// POST /vendors
export const createVendor = asyncHandler(async (req, res) => {
  const v = C.cleanVendorInput(req.body);
  if (!v.ok) bad(res, v.message);
  await refuseDuplicate(res, MarketingVendor, v.value.name, 'vendors');
  const doc = await MarketingVendor.create({ ...v.value, createdBy: req.user?._id ?? null });
  res.status(201).json(vendorRow(doc.toObject()));
});

// PUT /vendors/:id
export const updateVendor = asyncHandler(async (req, res) => {
  const doc = await findOr404(res, MarketingVendor, req.params.id, 'vendor');
  const v = C.cleanVendorInput(req.body, doc.toObject());
  if (!v.ok) bad(res, v.message);
  if (v.value.name) await refuseDuplicate(res, MarketingVendor, v.value.name, 'vendors', doc._id);
  Object.assign(doc, v.value);
  await doc.save();
  res.json(vendorRow(doc.toObject()));
});

// DELETE /vendors/:id — a manager; never one a shoot names (archive them instead)
export const deleteVendor = asyncHandler(async (req, res) => {
  if (!canManageCreative(req.user)) bad(res, 'Only a Marketing Manager or the Creative Director can delete a vendor. Archive them instead.', 403);
  const doc = await findOr404(res, MarketingVendor, req.params.id, 'vendor');
  const n = await MarketingShoot.countDocuments({ 'vendors.vendorId': doc._id });
  if (n) bad(res, `${doc.name} is on ${n} shoot${n === 1 ? '' : 's'}. Archive them instead, so the shoots keep the record.`, 409);
  await doc.deleteOne();
  res.json({ message: 'Vendor deleted' });
});

// ── what the shoot screens read ──────────────────────────────────────────────

/** The pickers of the shoot form: celebrities and vendors not archived. */
export const contactsForSetup = async () => {
  const [celebs, vendors] = await Promise.all([
    MarketingCelebrity.find({ archived: { $ne: true } }).select('name profession').sort({ name: 1 }).collation({ locale: 'en', strength: 2 }).lean(),
    MarketingVendor.find({ archived: { $ne: true } }).select('name type rate rateUnit').sort({ name: 1 }).collation({ locale: 'en', strength: 2 }).lean(),
  ]);
  return {
    celebrities: celebs.map((c) => ({ id: idOf(c), name: c.name, profession: C.PROFESSION_LABELS[c.profession] ?? 'Other' })),
    vendors: vendors.map((v) => ({ id: idOf(v), name: v.name, type: v.type, typeLabel: C.VENDOR_TYPE_LABELS[v.type] ?? 'Other', rate: v.rate ?? null, rateUnit: v.rateUnit ?? 'per_day' })),
  };
};

/**
 * A shoot's celebrities and vendors from the request, checked: every one must exist; a new one must not be archived (one already on the
 * shoot may stay). `existing` = the shoot as saved (null for a new one). → { ok, value } | { ok:false, message, field }.
 */
export const checkShootPeople = async (body, existing = null) => {
  const v = C.cleanShootPeople(body);
  if (!v.ok) return v;
  const out = v.value;
  const had = (list) => new Set((list ?? []).map(idOf));
  if (out.celebrityIds?.length) {
    const found = await MarketingCelebrity.find({ _id: { $in: out.celebrityIds } }).select('name archived status').lean();
    if (found.length !== out.celebrityIds.length) return { ok: false, message: 'A celebrity on the shoot is no longer in the list.', field: 'celebrityIds' };
    const before = had(existing?.celebrityIds);
    const archived = found.find((c) => c.archived && !before.has(idOf(c)));
    if (archived) return { ok: false, message: `${archived.name} is archived. Bring them back in Celebrities first.`, field: 'celebrityIds' };
    const dnc = found.find((c) => c.status === 'do_not_contact' && !before.has(idOf(c)));
    if (dnc) return { ok: false, message: `${dnc.name} is marked "Do not contact" — change that on their Talent page first.`, field: 'celebrityIds' };
  }
  if (out.vendors?.length) {
    const ids = [...new Set(out.vendors.map((x) => x.vendorId))];
    const found = await MarketingVendor.find({ _id: { $in: ids } }).select('name archived').lean();
    if (found.length !== ids.length) return { ok: false, message: 'A vendor on the shoot is no longer in the list.', field: 'vendors' };
    const before = had((existing?.vendors ?? []).map((x) => x.vendorId));
    const archived = found.find((x) => x.archived && !before.has(idOf(x)));
    if (archived) return { ok: false, message: `${archived.name} is archived. Bring them back in Vendors first.`, field: 'vendors' };
  }
  return { ok: true, value: out };
};

/** Names of the celebrities and vendors the shoots name → { celebs: Map(id → doc), vendors: Map(id → doc) }. */
export const peopleOfShoots = async (shoots) => {
  const celebIds = [...new Set(shoots.flatMap((s) => (s.celebrityIds ?? []).map(idOf)))];
  const vendorIds = [...new Set(shoots.flatMap((s) => (s.vendors ?? []).map((v) => idOf(v.vendorId))))];
  const [celebs, vendors] = await Promise.all([
    celebIds.length ? MarketingCelebrity.find({ _id: { $in: celebIds } }).select('name profession status photoUrl archived').lean() : [],
    vendorIds.length ? MarketingVendor.find({ _id: { $in: vendorIds } }).select('name type phone contactName archived').lean() : [],
  ]);
  return { celebs: new Map(celebs.map((c) => [idOf(c), c])), vendors: new Map(vendors.map((v) => [idOf(v), v])) };
};

export const celebrityChip = (c) => ({ id: idOf(c), name: c.name, profession: C.PROFESSION_LABELS[c.profession] ?? 'Other', status: c.status, statusLabel: C.STATUS_LABELS[c.status] ?? '', photoUrl: c.photoUrl ?? '', archived: !!c.archived });
export const vendorLine = (line, v) => ({ vendorId: idOf(line.vendorId), name: v?.name ?? 'A removed vendor', type: v?.type ?? 'other', typeLabel: C.VENDOR_TYPE_LABELS[v?.type] ?? 'Other', phone: v?.phone ?? '', contactName: v?.contactName ?? '', service: line.service ?? '', amount: line.amount ?? null, archived: !!v?.archived });
