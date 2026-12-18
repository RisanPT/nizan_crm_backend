// TALENT against the database (2026-12-17, Portfolio automation Phase 4; rules: utils/talent.js):
//   • a shoot's talent lines kept in step: the bride of a linked booking added by herself, celebrityIds = the talent-list people, each
//     fee a cost line (so the Finance Head's approval covers it)
//   • each person's consent (bride: her booking's answer; others: their signed release / agreement) → an approved output's RIGHTS
//   • releases signed on a private page; "see it first" watch links; the bride's finals page
//   • the daily part of the automation: unsigned releases, rights ending / ended, birthdays, follow-ups, active / past
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import PDFDocument from 'pdfkit';
import MarketingShoot from '../models/MarketingShoot.js';
import MarketingAsset from '../models/MarketingAsset.js';
import MarketingCelebrity from '../models/MarketingCelebrity.js';
import ShootEdit from '../models/ShootEdit.js';
import TalentRelease, { RELEASE_PLATFORMS } from '../models/TalentRelease.js';
import TalentAgreement from '../models/TalentAgreement.js';
import Booking from '../models/Booking.js';
import PortfolioReminder from '../models/PortfolioReminder.js';
import * as T from '../utils/talent.js';
import { talentDocPath } from '../utils/shootFolder.js';
import { syncPendingAsk } from '../utils/shootCost.js';
import { consentForBookings } from './postConsent.js';
import * as D from './dropbox.js';
import { notify, NOTIFICATION_TYPES } from '../utils/notify.js';
import { isNonPayingWork } from '../utils/workType.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const valid = (ids) => [...new Set(ids.map(idOf).filter((x) => mongoose.isValidObjectId(x)))];
export const todayIst = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const token = () => crypto.randomBytes(24).toString('hex');

/** Fees, contacts and releases: Marketing managers, the Creative Director, Finance and admins. */
export const maySeeTalentPrivate = (user, canManageCreative) =>
  !!user && (canManageCreative(user) || ['finance_head', 'accounts', 'admin'].includes(String(user.role ?? '').toLowerCase()));

/** The public address of a talent page ("release" / "watch" / "finals"). */
export const talentPageUrl = (req, kind, t) => {
  const env = (process.env.PUBLIC_API_URL || '').replace(/\/+$/, '');
  const base = env || (req ? `${req.protocol}://${req.get('host')}` : '');
  return `${base}/api/talent/${kind}/${t}`;
};

// ── the shoot's lines ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Keeps a shoot's talent in step. [lines] = the cleaned lines to save (or undefined: only the automatic parts — the bride of its
 * booking, lines for celebrityIds picked the old way, celebrityIds and the fee cost lines). → the saved shoot.
 */
export const syncTalent = async (shootOrId, lines, { oldBookingId = '', seq: seqIn = null, save = true } = {}) => {
  const shoot = shootOrId?.shootDate ? shootOrId : await MarketingShoot.findById(idOf(shootOrId)).lean();
  if (!shoot) return null;
  let talent = lines ?? (shoot.talent ?? []).map((l) => ({ ...l }));
  // keys are never given twice on a shoot (audit TL-4): above the highest ever given, and above every line and release key
  const releaseKeys = await TalentRelease.find({ shootId: shoot._id }).distinct('talentKey');
  let seq = Math.max(Number(shoot.talentSeq) || 0, Number(seqIn) || 0, ...(shoot.talent ?? []).map((l) => T.keyNumber(l.key)), ...releaseKeys.map(T.keyNumber));
  const newKey = (ls) => {
    const k = T.nextKey(ls, seq);
    seq = T.keyNumber(k);
    return k;
  };
  // celebrities picked the old way (celebrityIds — the shoot form's picker) are the talent-list people: new ones become lines, removed
  // ones leave (their releases stay in their own collection)
  if (lines === undefined) {
    const picked = new Set((shoot.celebrityIds ?? []).map(idOf));
    talent = talent.filter((l) => !l.talentId || picked.has(idOf(l.talentId)));
    const have = new Set(talent.map((l) => idOf(l.talentId)).filter(Boolean));
    const add = (shoot.celebrityIds ?? []).map(idOf).filter((id) => !have.has(id));
    if (add.length) {
      const people = await MarketingCelebrity.find({ _id: { $in: add } }).select('name kind').lean();
      for (const p of people) talent.push({ key: newKey(talent), kind: T.LINE_KINDS.includes(p.kind) && p.kind !== 'bride' ? p.kind : 'celebrity', talentId: idOf(p), bookingId: null, name: p.name, role: '', fee: null, releaseId: null, agreementId: null });
    }
  }
  // the shoot moved to another booking: the old booking's bride leaves with it
  if (oldBookingId && oldBookingId !== idOf(shoot.bookingId)) talent = talent.filter((l) => !(l.kind === 'bride' && idOf(l.bookingId) === String(oldBookingId)));
  // the bride of the linked booking — never typed. A no-income work (a marketing shoot booked as a work, an influencer collaboration,
  // a complimentary work — utils/workType.js) has no bride: its people are added as talent lines (services/shootWork.js), and a
  // bride line left from before it became one goes
  const linked = shoot.bookingId ? await Booking.findById(shoot.bookingId).select('customerName workType talentId').lean() : null;
  if (linked && isNonPayingWork(linked)) {
    talent = talent.filter((l) => !(l.kind === 'bride' && idOf(l.bookingId) === idOf(linked) && !l.releaseId && !l.agreementId));
    // the influencer the work was matched to (Booking.talentId, from its Instagram handle — services/influencerLink.js) is in it
    if (linked.talentId && !talent.some((l) => idOf(l.talentId) === idOf(linked.talentId))) {
      talent.push({ key: newKey(talent), kind: 'influencer', talentId: idOf(linked.talentId), bookingId: null, name: linked.customerName ?? '', role: '', fee: null, releaseId: null, agreementId: null });
    }
  } else if (linked && !talent.some((l) => l.kind === 'bride' && idOf(l.bookingId) === idOf(shoot.bookingId))) {
    talent.unshift({ key: newKey(talent), kind: 'bride', talentId: null, bookingId: idOf(linked), name: linked.customerName ?? 'Bride', role: 'Bride', fee: null, releaseId: null, agreementId: null });
  }
  // a talent-list person's name — and kind: a model needs a release, a celebrity an agreement — follow the list (audit TL-15)
  const ids = valid(talent.map((l) => l.talentId).filter(Boolean));
  if (ids.length) {
    const listed = new Map((await MarketingCelebrity.find({ _id: { $in: ids } }).select('name kind').lean()).map((c) => [idOf(c), c]));
    for (const l of talent) {
      const p = l.talentId ? listed.get(idOf(l.talentId)) : null;
      if (!p) continue;
      l.name = p.name;
      if (T.LINE_KINDS.includes(p.kind) && p.kind !== 'bride') l.kind = p.kind;
    }
  }
  seq = Math.max(seq, ...talent.map((l) => T.keyNumber(l.key)));
  const celebrityIds = T.celebrityIdsOf(talent);
  const costLines = T.talentCostLines(shoot.costLines ?? [], talent);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const set = {};
  const norm = (l) => ({ ...l, talentId: l.talentId ? idOf(l.talentId) : null, bookingId: l.bookingId ? idOf(l.bookingId) : null, releaseId: l.releaseId ? idOf(l.releaseId) : null, agreementId: l.agreementId ? idOf(l.agreementId) : null });
  if (!same(talent.map(norm), (shoot.talent ?? []).map(norm))) set.talent = talent;
  if (seq !== (Number(shoot.talentSeq) || 0)) set.talentSeq = seq;
  if (!same(celebrityIds, (shoot.celebrityIds ?? []).map(idOf))) set.celebrityIds = celebrityIds;
  const costKey = (cs) => cs.map((c) => `${c.category}|${c.label}|${c.amount}|${c.talentKey ?? ''}`);
  if (!same(costKey(costLines), costKey(shoot.costLines ?? []))) {
    set.costLines = costLines;
    // while the cost waits for the Finance Head, what is asked follows it (as the cost screen does)
    const after = { ...shoot, costLines };
    if (syncPendingAsk(after)) Object.assign(set, { costRequested: after.costRequested, costStatus: after.costStatus });
  }
  if (!Object.keys(set).length) return shoot;
  // a read (the Talent tab) sees the lines as they would be, writing nothing (audit TL-19)
  if (!save) return { ...shoot, ...set };
  const saved = await MarketingShoot.findByIdAndUpdate(shoot._id, { $set: set }, { new: true }).lean();
  // someone taken off the shoot: their unsigned release link stops working (a signed one stays on record, its key never re-used)
  const keep = new Set(talent.map((l) => l.key));
  const gone = (shoot.talent ?? []).map((l) => l.key).filter((k) => !keep.has(k));
  if (gone.length) await TalentRelease.updateMany({ shootId: shoot._id, talentKey: { $in: gone }, status: 'pending' }, { $set: { status: 'revoked' } });
  return saved;
};

/** Everyone's consent on [shoot] → Map(line key → consent) (utils/talent.js consentOf). */
export const consentsOf = async (shoot, today = todayIst()) => {
  const lines = shoot.talent ?? [];
  const releases = await TalentRelease.find({ shootId: shoot._id, status: { $ne: 'revoked' } }).sort({ createdAt: -1 }).lean();
  // an agreement covers the shoot when it is the line's, names the shoot, or is a person's standing one (signed, naming no shoots)
  const talentIds = valid(lines.map((l) => l.talentId).filter(Boolean));
  const agreements = await TalentAgreement.find({
    $or: [{ _id: { $in: valid(lines.map((l) => l.agreementId).filter(Boolean)) } }, { shootIds: shoot._id }, ...(talentIds.length ? [{ talentId: { $in: talentIds }, status: 'signed', shootIds: { $size: 0 } }] : [])],
  })
    .sort({ status: -1, updatedAt: -1 })
    .lean();
  const brides = valid(lines.filter((l) => l.kind === 'bride').map((l) => l.bookingId));
  const brideConsent = brides.length ? await consentForBookings(brides) : new Map();
  const out = new Map();
  // an agreement covers this shoot when it names it, or names none (a standing one) — a pinned one for another shoot does not (TL-6)
  const covers = (a) => !(a.shootIds ?? []).length || (a.shootIds ?? []).some((x) => idOf(x) === idOf(shoot._id));
  for (const l of lines) {
    // the release on this line's key — and of this person (audit TL-4)
    const mine = releases.filter((r) => r.talentKey === l.key && T.samePerson(l, r));
    const release = mine.find((r) => r.status === 'signed') ?? mine[0] ?? null;
    const theirs = l.talentId ? agreements.filter((a) => idOf(a.talentId) === idOf(l.talentId) && covers(a)) : [];
    const pinned = theirs.find((a) => idOf(a._id) === idOf(l.agreementId)) ?? null;
    const signed = theirs.filter((a) => a.status === 'signed');
    const agreement = (pinned?.status === 'signed' ? pinned : null) ?? signed.find((a) => (a.shootIds ?? []).length) ?? signed[0] ?? pinned ?? theirs[0] ?? null;
    out.set(l.key, T.consentOf(l, { release, agreement, bride: brideConsent.get(idOf(l.bookingId)) ?? null, today }));
  }
  return out;
};

/** The rights of an edit's output: the people it shows (its talentKeys; none = everyone on the shoot). */
export const rightsForEdit = async (edit, shoot, today = todayIst()) => {
  const consents = await consentsOf(shoot, today);
  const keys = (edit?.talentKeys ?? []).length ? new Set(edit.talentKeys) : null;
  // keys that match nobody on the shoot mean everyone — never nobody (audit TL-5: empty rights read as allowed)
  const picked = (shoot.talent ?? []).filter((l) => !keys || keys.has(l.key));
  const people = (picked.length ? picked : shoot.talent ?? []).map((l) => ({ name: l.name, kind: l.kind, consent: consents.get(l.key) }));
  return T.rightsOf(people, today);
};

/** An approved edit's asset gets its rights, and — when someone asked to see it first — a watch link. Quiet on failure. */
export const applyRights = async (assetId, edit, shoot) => {
  try {
    if (!assetId || !shoot) return null;
    const asset = await MarketingAsset.findById(assetId).select('rights talentApproval url').lean();
    if (!asset) return null;
    // nobody left on the shoot: no one's rights, no one to ask (audit TL-7)
    if (!(shoot.talent ?? []).length) {
      if (asset.rights || asset.talentApproval) await MarketingAsset.updateOne({ _id: assetId }, { $unset: { rights: 1, talentApproval: 1 } });
      return null;
    }
    const r = await rightsForEdit(edit, shoot);
    // a new end day warns again: warnings of an older one are dropped (audit TL-21)
    const warned = (asset.rights?.warned ?? []).filter((w) => w.endsWith(`:${r.until}`));
    const set = { 'rights.until': r.until, 'rights.platforms': r.platforms ?? undefined, 'rights.missing': r.missing, 'rights.brideWarn': r.brideWarn, 'rights.brideNo': r.brideNo, 'rights.expired': r.expired, 'rights.warned': warned };
    const unset = r.platforms === null ? { 'rights.platforms': 1 } : {};
    if (r.platforms === null) delete set['rights.platforms'];
    // "see it first" follows the version approved and the people who asked (audit TL-9): the same version keeps its answer; a new
    // version, or someone new asking, asks again; nobody asking clears it
    const ta = asset.talentApproval ?? {};
    const version = edit?.versions ? `v${edit.versions.length}` : String(asset.url ?? '');
    const asked = new Set(ta.names ?? []);
    if (!r.approvalNeeded.length) {
      if (ta.state) unset.talentApproval = 1;
    } else if (ta.state && ta.version === version && r.approvalNeeded.every((n) => asked.has(n))) {
      if (ta.state === 'waiting') set['talentApproval.names'] = r.approvalNeeded;
    } else {
      Object.assign(set, { 'talentApproval.state': 'waiting', 'talentApproval.token': token(), 'talentApproval.expiresAt': new Date(Date.now() + T.WATCH_DAYS * 864e5), 'talentApproval.names': r.approvalNeeded, 'talentApproval.note': '', 'talentApproval.at': new Date(), 'talentApproval.version': version });
    }
    await MarketingAsset.updateOne({ _id: assetId }, { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) });
    return r;
  } catch (err) {
    console.error('applyRights failed:', err.message);
    return null;
  }
};

/** Every approved output of [shootId] reads its rights again (a release was signed, a line changed). */
export const refreshShootRights = async (shootId) => {
  const shoot = await MarketingShoot.findById(idOf(shootId)).lean();
  if (!shoot) return 0;
  // every approved / final output — an edit's, or one approved in the Gallery (audit TL-13: those never had rights)
  const assets = await MarketingAsset.find({ shootId: shoot._id, $or: [{ stage: 'approved' }, { isFinal: true }], tags: { $ne: 'raw-folder' } }).select('_id').lean();
  const edits = new Map((await ShootEdit.find({ assetId: { $in: assets.map((a) => a._id) } }).lean()).map((e) => [idOf(e.assetId), e]));
  for (const a of assets) await applyRights(a._id, edits.get(idOf(a)) ?? null, shoot);
  return assets.length;
};

/** One shoot output approved / made final outside an edit (the Gallery): its rights, like an approved edit's. Quiet on failure. */
export const applyShootAssetRights = async (assetId) => {
  try {
    const a = await MarketingAsset.findById(assetId).select('shootId').lean();
    if (!a?.shootId) return null;
    const shoot = await MarketingShoot.findById(a.shootId).lean();
    const edit = await ShootEdit.findOne({ assetId }).lean();
    return applyRights(assetId, edit, shoot);
  } catch (err) {
    console.error('applyShootAssetRights failed:', err.message);
    return null;
  }
};

/** The shoots a talent-list person is on, and [extra] shoot ids: each reads its outputs' rights again. → how many shoots. */
export const refreshRightsOfPerson = async (talentId, extra = []) => {
  const shoots = await MarketingShoot.find({ $or: [{ 'talent.talentId': talentId }, { _id: { $in: valid(extra) } }] }).select('_id').lean();
  for (const s of shoots) await refreshShootRights(s._id);
  return shoots.length;
};

/** A bride's answer on posting changed (her booking): the shoots of that booking read their outputs' rights again. Quiet. */
export const refreshRightsOfBooking = async (bookingId) => {
  try {
    const shoots = await MarketingShoot.find({ bookingId, 'talent.0': { $exists: true } }).select('_id').lean();
    for (const s of shoots) await refreshShootRights(s._id);
    return shoots.length;
  } catch (err) {
    console.error('refreshRightsOfBooking failed:', err.message);
    return 0;
  }
};

// ── releases ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A release for one line: the pending one again, or a new one with the terms asked. → { ok, release } | { ok:false, message, code } */
export const releaseFor = async (shoot, key, body, actor) => {
  const line = (shoot.talent ?? []).find((l) => l.key === key);
  if (!line) return { ok: false, message: 'That person is not on this shoot.', code: 404 };
  if (line.kind === 'bride') return { ok: false, message: 'A bride\'s OK comes from her booking — no release is sent.', code: 409 };
  if (line.kind === 'celebrity') return { ok: false, message: 'A celebrity signs an agreement (their Talent page → Agreements).', code: 409 };
  const today = todayIst();
  const live = await TalentRelease.findOne({ shootId: shoot._id, talentKey: key, status: 'pending', expiresAt: { $gt: new Date() } }).lean();
  if (live && !body?.renew) return { ok: true, release: live };
  const terms = T.cleanReleaseTerms(body ?? {}, RELEASE_PLATFORMS, today);
  if (!terms.ok) return { ok: false, message: terms.message, code: 400 };
  const person = line.talentId ? await MarketingCelebrity.findById(line.talentId).select('isMinor kind').lean() : null;
  if (live) await TalentRelease.updateOne({ _id: live._id }, { $set: { status: 'revoked' } });
  const release = await TalentRelease.create({
    shootId: shoot._id,
    talentKey: key,
    talentId: line.talentId ?? null,
    name: line.name,
    kind: line.kind,
    token: token(),
    expiresAt: new Date(Date.now() + T.RELEASE_DAYS * 864e5),
    ...terms.value,
    // a talent-list person's age is on their record (set by a manager — audit TL-23); someone typed may be marked a minor here
    isMinor: person ? !!person.isMinor : body?.isMinor === true,
    createdByName: actor?.name ?? '',
  });
  await MarketingShoot.updateOne({ _id: shoot._id, 'talent.key': key }, { $set: { 'talent.$.releaseId': release._id } });
  return { ok: true, release: release.toObject() };
};

/** The release as its signing page shows it (never anyone's fee or contacts). */
export const releaseByToken = async (t) => {
  const r = await TalentRelease.findOne({ token: String(t ?? '') }).lean();
  if (!r) return null;
  // still to sign: a minor now (or no longer) as their Talent record says — a guardian signs too (audit TL-23)
  if (r.status === 'pending' && r.talentId) {
    const person = await MarketingCelebrity.findById(r.talentId).select('isMinor').lean();
    if (person) r.isMinor = !!person.isMinor;
  }
  const shoot = await MarketingShoot.findById(r.shootId).select('title shootDate location').lean();
  return { r, shoot };
};

/** The signed release's PDF (pdfkit) → bytes. */
export const releasePdf = (r, shoot) =>
  new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 56 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.fontSize(18).text('Team N Makeovers', { align: 'center' }).moveDown(0.3);
    doc.fontSize(13).text('Photo & video release', { align: 'center' }).moveDown(1.2);
    doc.fontSize(11);
    doc.text(`Name: ${r.name}`);
    doc.text(`Shoot: ${shoot?.title ?? ''}${shoot?.shootDate ? ` (${shoot.shootDate})` : ''}`);
    doc.moveDown(0.6);
    doc.text(`I allow Team N Makeovers to use the photos and videos of me from this shoot on: ${(r.platforms ?? []).join(', ')}.`);
    doc.text(r.until ? `Until ${r.until}.` : 'With no end date.');
    doc.text(r.mayTag ? 'Team N may tag my Instagram account.' : 'Team N will not tag my account.');
    if (r.approvalNeeded) doc.text('I will see each video before it is posted.');
    doc.moveDown(0.8);
    doc.text(`Signed by: ${r.signedName}`);
    if (r.isMinor) doc.text(`Parent / guardian: ${r.guardianName} — signed by ${r.guardianSignedName}`);
    doc.text(`Signed on: ${new Date(r.signedAt).toISOString().replace('T', ' ').slice(0, 16)} UTC`);
    doc.end();
  });

/** Signing on the page → { ok } | { ok:false, message, code } */
export const signRelease = async (t, body, ip = '') => {
  const found = await releaseByToken(t);
  if (!found) return { ok: false, message: 'This link is not valid.', code: 404 };
  const { r, shoot } = found;
  if (r.status === 'signed') return { ok: true, already: true };
  if (r.status !== 'pending' || new Date(r.expiresAt) < new Date()) return { ok: false, message: 'This link has expired. Ask Team N for a new one.', code: 410 };
  const v = T.cleanSignature(body, { isMinor: r.isMinor, expectedName: r.name });
  if (!v.ok) return { ok: false, message: v.message, code: 400 };
  const signedIpHash = ip ? crypto.createHash('sha256').update(String(ip)).digest('hex').slice(0, 16) : '';
  const done = await TalentRelease.findOneAndUpdate({ _id: r._id, status: 'pending' }, { $set: { status: 'signed', ...v.value, isMinor: !!r.isMinor, signedAt: new Date(), signedIpHash } }, { new: true }).lean();
  if (!done) return { ok: true, already: true };
  await MarketingShoot.updateOne({ _id: r.shootId, 'talent.key': r.talentKey }, { $set: { 'talent.$.releaseId': done._id } });
  // the private copy in Talent Docs (Dropbox on)
  if (D.dropboxEnabled()) {
    try {
      const shootDoc = await MarketingShoot.findById(r.shootId).select('code').lean();
      const path = talentDocPath({ root: D.dropboxRoot(), kind: r.kind, name: r.name, label: 'Release', code: shootDoc?.code ?? '', day: todayIst() });
      const bytes = await releasePdf(done, shoot);
      const saved = await D.uploadFile(path, bytes);
      await TalentRelease.updateOne({ _id: done._id }, { $set: { docPath: saved?.path_display ?? path } });
    } catch (err) {
      console.error('release PDF to Dropbox failed:', err.message);
    }
  }
  await refreshShootRights(r.shootId);
  return { ok: true };
};

// ── "see it first" and the bride's finals ─────────────────────────────────────────────────────────────────────────────────────

/** Their answer on the watch page: approve / changes (with a note) → { ok } | fail. Changes send the edit back to its editor. */
export const answerWatch = async (t, body, moveEdit) => {
  const asset = await MarketingAsset.findOne({ 'talentApproval.token': String(t ?? '') }).lean();
  if (!asset) return { ok: false, message: 'This link is not valid.', code: 404 };
  const ta = asset.talentApproval;
  if (ta.state !== 'waiting') return { ok: true, already: true, state: ta.state };
  if (new Date(ta.expiresAt) < new Date()) return { ok: false, message: 'This link has expired. Ask Team N for a new one.', code: 410 };
  const action = body?.action === 'approve' ? 'approved' : body?.action === 'changes' ? 'changes' : null;
  if (!action) return { ok: false, message: 'Choose Approve or Ask for changes.', code: 400 };
  const note = String(body?.note ?? '').trim().slice(0, 500);
  if (action === 'changes' && note.length < 3) return { ok: false, message: 'Say what you would like changed.', code: 400 };
  const r = await MarketingAsset.updateOne({ _id: asset._id, 'talentApproval.state': 'waiting' }, { $set: { 'talentApproval.state': action, 'talentApproval.note': note, 'talentApproval.at': new Date() } });
  if (!r.modifiedCount) return { ok: true, already: true };
  if (action === 'changes') {
    const edit = await ShootEdit.findOne({ assetId: asset._id }).lean();
    if (edit?.status === 'approved') {
      await moveEdit(edit, { action: 'reopen', to: 'changes', review: { action: 'reopen', reasons: ['other'], note: `${(ta.names ?? []).join(', ') || 'The talent'} asked: ${note}`.slice(0, 500), version: (edit.versions ?? []).length, at: new Date(), byName: (ta.names ?? []).join(', ') || 'Talent' } }, null);
      // the watch link is answered; a new version, approved again, asks again
      await MarketingAsset.updateOne({ _id: asset._id }, { $unset: { 'talentApproval.token': 1 } });
    }
  }
  return { ok: true, state: action };
};

/** The bride's finals page: a 30-day token on the shoot (the same one while it lasts). */
export const finalsLink = async (shoot) => {
  if (shoot.finalsShare?.token && new Date(shoot.finalsShare.expiresAt) > new Date()) return shoot.finalsShare;
  const share = { token: token(), expiresAt: new Date(Date.now() + T.FINALS_DAYS * 864e5) };
  await MarketingShoot.updateOne({ _id: shoot._id }, { $set: { finalsShare: share } });
  return share;
};

/** What her finals page lists: the shoot's approved outputs, each with a short-lived link (company Dropbox) or its link. */
export const finalsFor = async (t) => {
  const shoot = await MarketingShoot.findOne({ 'finalsShare.token': String(t ?? '') }).select('title shootDate finalsShare').lean();
  if (!shoot) return null;
  if (new Date(shoot.finalsShare.expiresAt) < new Date()) return { shoot, expired: true, items: [] };
  const all = await MarketingAsset.find({ shootId: shoot._id, isFinal: true, stage: 'approved', tags: { $ne: 'raw-folder' } }).sort({ approvedAt: 1 }).lean();
  // not one still waiting for someone else in it — a release not signed, their "see it first" (audit TL-18). Posting rights that ended
  // do not take her own videos from her private page: it is not a post
  const assets = all.filter((a) => !(a.rights?.missing ?? []).length && !['waiting', 'changes'].includes(a.talentApproval?.state));
  const edits = await ShootEdit.find({ assetId: { $in: assets.map((a) => a._id) } }).select('assetId title finalPath').lean();
  const editOf = new Map(edits.map((e) => [idOf(e.assetId), e]));
  const items = [];
  for (const a of assets) {
    const e = editOf.get(idOf(a));
    let url = a.url;
    // a company Dropbox file goes out only as a short-lived link — never its lasting shared link (audit TL-17)
    if (e?.finalPath) {
      url = null;
      if (D.dropboxEnabled()) url = await D.temporaryLink(e.finalPath).catch(() => null);
      if (!url) continue;
    }
    items.push({ title: e?.title ?? a.title, media: a.media, url });
  }
  return { shoot, expired: false, items };
};

// ── the daily part ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

const claim = async (key) => {
  try {
    await PortfolioReminder.create({ key });
    return true;
  } catch (e) {
    if (e?.code === 11000) return false;
    throw e;
  }
};

/**
 * Rights that ended (every day, whatever the reminders switch says — audit TL-12): the output leaves Ready to post, its company shared
 * link is revoked (its files are kept), the reviewers are told once per end day. → how many ended now.
 */
export const expireRights = async ({ today = todayIst(), reviewers = [] } = {}) => {
  let n = 0;
  for (;;) {
    const batch = await MarketingAsset.find({ 'rights.until': { $gt: '', $lt: today }, 'rights.expired': { $ne: true } }).select('title rights url shootId isFinal').limit(200).lean();
    if (!batch.length) break;
    for (const a of batch) {
      const r = await MarketingAsset.updateOne({ _id: a._id, 'rights.expired': { $ne: true } }, { $set: { 'rights.expired': true } });
      if (!r.modifiedCount) continue;
      n += 1;
      const edit = await ShootEdit.findOne({ assetId: a._id }).select('finalPath').lean();
      if (edit?.finalPath && D.dropboxEnabled() && /dropbox\.com/.test(a.url)) await D.revokeSharedLink(a.url).catch(() => false);
      const to = [...new Set(reviewers.filter(Boolean).map(String))];
      if (a.isFinal && to.length && (await claim(`pa:rights-end:${idOf(a)}:${a.rights.until}`))) {
        await notify({ recipients: to, type: NOTIFICATION_TYPES.SHOOT_REMINDER, title: `Rights ended: ${a.title}`.slice(0, 200), body: `The people in it allowed it until ${a.rights.until}. It is out of Ready to post; its files are kept.`, link: '/marketing/portfolio?tab=ready' });
      }
    }
    if (batch.length < 200) break;
  }
  return n;
};

/**
 * Once a day (the automation's reminders): unsigned releases the day before the shoot → its owner; rights ending in 30 / 7 days and
 * ended → the reviewers (an ended one leaves Ready to post, its company share links are revoked — never a file deleted); birthdays and
 * follow-ups → the reviewers; active / past from their shoots. → how many notices.
 */
export const runTalentDaily = async ({ today = todayIst(), reviewers = [] } = {}) => {
  let sent = 0;
  const send = async (recipients, title, body, link) => {
    const to = [...new Set(recipients.filter(Boolean).map(String))];
    if (!to.length) return;
    await notify({ recipients: to, type: NOTIFICATION_TYPES.SHOOT_REMINDER, title: title.slice(0, 200), body: body.slice(0, 600), link });
    sent += 1;
  };
  // unsigned releases, the day before
  const tomorrow = T._addDays(today, 1);
  const shoots = await MarketingShoot.find({ shootDate: tomorrow, status: { $ne: 'cancelled' }, 'talent.0': { $exists: true } }).select('title talent createdBy').lean();
  for (const s of shoots) {
    const consents = await consentsOf(s, today);
    const missing = (s.talent ?? []).filter((l) => ['missing', 'pending'].includes(consents.get(l.key)?.state));
    if (missing.length && (await claim(`pa:release:${idOf(s)}:${tomorrow}`))) await send([idOf(s.createdBy), ...reviewers], `Not signed yet: ${s.title}`, `${missing.map((l) => l.name).join(', ')} ${missing.length === 1 ? 'has' : 'have'} no signed release / agreement — the shoot is tomorrow.`, `/marketing/portfolio?tab=planner&shoot=${idOf(s)}`);
  }
  // rights ending: only an output still to post, and not held back for another reason (audit TL-21) — warned once per end day
  const ending = await MarketingAsset.find({ 'rights.until': { $gte: today, $lte: T._addDays(today, Math.max(...T.RIGHTS_WARN_DAYS)) }, 'rights.expired': { $ne: true }, isFinal: true, stage: 'approved', 'post.state': { $exists: false }, 'talentApproval.state': { $nin: ['waiting', 'changes'] } }).select('title rights').lean();
  for (const a of ending) {
    if ((a.rights.missing ?? []).length || a.rights.brideNo) continue;
    for (const d of T.rightsWarningsDue(a.rights, today)) {
      await MarketingAsset.updateOne({ _id: a._id }, { $addToSet: { 'rights.warned': `${d}:${a.rights.until}` } });
      if (await claim(`pa:rights-${d}:${idOf(a)}:${a.rights.until}`)) await send(reviewers, `Rights end in ${d} days: ${a.title}`, `Allowed until ${a.rights.until}. Post it before then, or ask for longer.`, '/marketing/portfolio?tab=ready');
    }
  }
  // birthdays, follow-ups, active / past
  const people = await MarketingCelebrity.find({ archived: { $ne: true } }).select('name birthday followUpOn status').lean();
  const shootDays = new Map();
  for (const s of await MarketingShoot.find({ 'talent.talentId': { $ne: null }, status: { $ne: 'cancelled' } }).select('shootDate talent').lean()) for (const l of s.talent ?? []) if (l.talentId) shootDays.set(idOf(l.talentId), [...(shootDays.get(idOf(l.talentId)) ?? []), s.shootDate]);
  for (const p of people) {
    if (T.isBirthday(p.birthday, today) && p.status !== 'do_not_contact' && (await claim(`pa:bday:${idOf(p)}:${today.slice(0, 4)}`))) await send(reviewers, `Birthday today: ${p.name}`, `Wish ${p.name} a happy birthday.`, `/marketing/portfolio?tab=celebrities&id=${idOf(p)}`);
    if (p.followUpOn && p.followUpOn <= today && p.status !== 'do_not_contact' && (await claim(`pa:follow:${idOf(p)}:${p.followUpOn}`))) await send(reviewers, `Follow up: ${p.name}`, `You planned to get back to ${p.name} on ${p.followUpOn}.`, `/marketing/portfolio?tab=celebrities&id=${idOf(p)}`);
    const next = T.relationshipStatus(p.status, shootDays.get(idOf(p)) ?? [], today);
    if (next !== p.status) await MarketingCelebrity.updateOne({ _id: p._id, status: p.status }, { $set: { status: next } });
  }
  return sent;
};

// ── a talent-list person's page ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What their page adds to the row (Phase 4): their portfolio from four places — the shoots' outputs they are in, their own client works
 * (bookings tagged to them), Instagram posts tagging their handle — their releases and agreements (private), and their Results: the
 * views of the posts they are in, the leads / bookings / revenue tagged to them, against their fees (private).
 */
export const talentExtras = async (c, liveShoots, { canSee = false } = {}) => {
  const { default: ContentItem } = await import('../models/ContentItem.js');
  const { default: Lead } = await import('../models/Lead.js');
  const { default: PortfolioItem } = await import('../models/PortfolioItem.js');
  const id = c._id;
  const shootIds = liveShoots.map((s) => s._id);
  const outputs = shootIds.length ? await MarketingAsset.find({ shootId: { $in: shootIds }, isFinal: true, stage: 'approved', tags: { $ne: 'raw-folder' } }).select('_id').lean() : [];
  const handle = String(c.instagram ?? '').replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/[/?#].*$/, '').replace(/^@/, '').toLowerCase();
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const [inPosts, tagged, bookings, leads] = await Promise.all([
    outputs.length ? ContentItem.find({ assetId: { $in: outputs.map((o) => o._id) }, status: 'published' }).select('title permalink publishedDate metrics').lean() : [],
    /^[a-z0-9._]{2,30}$/.test(handle) ? ContentItem.find({ platform: 'instagram', status: 'published', caption: { $regex: new RegExp(`@${esc(handle)}(?![a-z0-9._])`, 'i') } }).select('title permalink publishedDate metrics').sort({ publishedDate: -1 }).limit(30).lean() : [],
    Booking.find({ talentId: id }).select('customerName selectedDates totalPrice discountAmount status workType valueGiven').sort({ createdAt: -1 }).limit(50).lean(),
    Lead.find({ talentId: id }).select('_id bookingId').limit(2000).lean(),
  ]);
  const works = bookings.length ? await PortfolioItem.find({ bookingId: { $in: bookings.map((b) => b._id) } }).select('link mediaType contentType bookingId publishedDate').sort({ publishedDate: -1 }).limit(40).lean() : [];
  const posts = new Map([...inPosts, ...tagged].map((p) => [idOf(p), p]));
  const sum = (k) => [...posts.values()].reduce((t, p) => t + (Number(p.metrics?.[k]) || 0), 0);
  const dead = (b) => /cancel|reject|lost|draft|pending/i.test(b.status ?? '');
  // their works given free (an influencer collaboration — utils/workType.js) are what we GAVE, not what they brought
  const freeWorks = bookings.filter((b) => !dead(b) && isNonPayingWork(b));
  // what they brought: the paid bookings tagged to them + the bookings of the leads tagged to them (each once)
  const leadBookingIds = leads.map((l) => l.bookingId).filter(Boolean);
  const fromLeads = leads.length
    ? await Booking.find({ $or: [{ leadId: { $in: leads.map((l) => l._id) } }, { _id: { $in: leadBookingIds } }] }).select('totalPrice discountAmount status workType').limit(2000).lean()
    : [];
  const paid = new Map([...bookings, ...fromLeads].filter((b) => !dead(b) && !isNonPayingWork(b)).map((b) => [idOf(b), b]));
  const live = [...paid.values()];
  const revenue = live.reduce((t, b) => t + Math.max(0, (Number(b.totalPrice) || 0) - (Number(b.discountAmount) || 0)), 0);
  const valueGiven = freeWorks.reduce((t, b) => t + (Number(b.valueGiven) || 0), 0);
  const fees = liveShoots.flatMap((s) => (s.talent ?? []).filter((l) => idOf(l.talentId) === idOf(id)).map((l) => Number(l.fee) || 0)).reduce((a, b) => a + b, 0);
  const given = fees + valueGiven;
  const out = {
    instagramPosts: [...posts.values()].sort((a, b) => new Date(b.publishedDate ?? 0) - new Date(a.publishedDate ?? 0)).slice(0, 30).map((p) => ({ id: idOf(p), title: p.title ?? '', permalink: p.permalink ?? '', day: p.publishedDate ? new Date(p.publishedDate).toISOString().slice(0, 10) : '', views: p.metrics?.views ?? 0 })),
    clientWorks: works.map((w) => ({ id: idOf(w), link: w.link, mediaType: w.mediaType, contentType: w.contentType, bookingId: idOf(w.bookingId), day: w.publishedDate ? new Date(w.publishedDate).toISOString().slice(0, 10) : '' })),
    bookings: bookings.map((b) => ({ id: idOf(b), customerName: b.customerName ?? '', day: (b.selectedDates ?? [])[0] ?? '', status: b.status ?? '', workType: b.workType || 'client', ...(canSee ? { amount: b.totalPrice ?? 0, valueGiven: b.valueGiven ?? 0 } : {}) })),
    results: {
      posts: posts.size,
      views: sum('views'),
      reach: sum('reach'),
      saves: sum('saves'),
      leads: leads.length,
      bookings: live.length,
      freeWorks: freeWorks.length,
      // given = their fees + the value of the work given them free; back per ₹1 given = revenue ÷ given
      ...(canSee ? { revenue, fees, valueGiven, given, returnPerRupee: given ? Math.round((revenue / given) * 100) / 100 : null, viewsPerRupee: fees ? Math.round((sum('views') / fees) * 100) / 100 : null } : {}),
    },
  };
  if (canSee) {
    const [releases, agreements] = await Promise.all([TalentRelease.find({ talentId: id }).sort({ createdAt: -1 }).limit(50).lean(), TalentAgreement.find({ talentId: id }).sort({ createdAt: -1 }).limit(50).lean()]);
    const titles = new Map(liveShoots.map((s) => [idOf(s), s.title]));
    out.releases = releases.map((r) => releaseView(r, titles.get(idOf(r.shootId)) ?? ''));
    out.agreements = agreements.map(agreementView);
  }
  return out;
};

export const releaseView = (r, shootTitle = '') => ({
  id: idOf(r),
  shootId: idOf(r.shootId),
  shootTitle,
  talentKey: r.talentKey,
  name: r.name,
  status: r.status === 'pending' && new Date(r.expiresAt) < new Date() ? 'expired' : r.status,
  platforms: r.platforms ?? [],
  until: r.until ?? '',
  mayTag: !!r.mayTag,
  approvalNeeded: !!r.approvalNeeded,
  isMinor: !!r.isMinor,
  signedName: r.signedName ?? '',
  guardianName: r.guardianName ?? '',
  signedAt: r.signedAt ?? null,
  expiresAt: r.expiresAt,
  hasPdf: !!r.docPath,
});

export const agreementView = (a) => ({
  id: idOf(a),
  talentId: idOf(a.talentId),
  shootIds: (a.shootIds ?? []).map(idOf),
  title: a.title ?? '',
  fee: a.fee ?? 0,
  deliverables: (a.deliverables ?? []).map((d) => ({ key: d.key, label: d.label, count: d.count ?? 1, links: d.links ?? [], done: Math.min(d.count ?? 1, (d.links ?? []).length) })),
  platforms: a.platforms ?? [],
  until: a.until ?? '',
  approvalNeeded: !!a.approvalNeeded,
  mayTag: a.mayTag !== false,
  status: a.status,
  signedOn: a.signedOn ?? '',
  pdfUrl: a.pdfUrl ?? '',
  notes: a.notes ?? '',
});

// ── notices at the turning points ─────────────────────────────────────────────────────────────────────────────────────────────

const SHOOT_LINK = (id) => `/marketing/portfolio?tab=planner&shoot=${idOf(id)}`;

/** Every output of a bride's shoot approved → its planner and the reviewers: "send her the finals" (once a shoot). Quiet on failure. */
export const noticeFinalsReady = async (shootId, reviewers = []) => {
  try {
    const shoot = await MarketingShoot.findById(idOf(shootId)).select('title bookingId createdBy status').lean();
    if (!shoot?.bookingId || shoot.status === 'cancelled') return false;
    const edits = await ShootEdit.find({ shootId: shoot._id, status: { $ne: 'cancelled' } }).select('status').lean();
    if (!edits.length || edits.some((e) => e.status !== 'approved')) return false;
    if (!(await claim(`pa:finals-ready:${idOf(shoot)}`))) return false;
    const bride = await Booking.findById(shoot.bookingId).select('customerName').lean();
    const to = [...new Set([idOf(shoot.createdBy), ...reviewers.map(String)].filter(Boolean))];
    await notify({ recipients: to, type: NOTIFICATION_TYPES.SHOOT_REMINDER, title: `Ready to send: ${shoot.title}`.slice(0, 200), body: `Every output is approved. Send ${bride?.customerName ?? 'the bride'} her finals page from the shoot's Talent tab.`, link: SHOOT_LINK(shoot._id) });
    return true;
  } catch (err) {
    console.error('noticeFinalsReady failed:', err.message);
    return false;
  }
};

/** A shoot completed → its planner rates its models and vendors (once a shoot). Quiet on failure. */
export const noticeRateShoot = async (shoot) => {
  try {
    const models = (shoot.talent ?? []).filter((l) => l.kind === 'model' && l.talentId).length;
    const vendors = (shoot.vendors ?? []).length;
    if (!(models + vendors) || !shoot.createdBy) return false;
    if (!(await claim(`pa:rate:${idOf(shoot)}`))) return false;
    const what = [models ? `${models} model${models === 1 ? '' : 's'}` : '', vendors ? `${vendors} vendor${vendors === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
    await notify({ recipients: [idOf(shoot.createdBy)], type: NOTIFICATION_TYPES.SHOOT_REMINDER, title: `Rate the shoot: ${shoot.title}`.slice(0, 200), body: `It is completed. How were the ${what}? (1–5 — "Book again" reads it.)`, link: SHOOT_LINK(shoot._id) });
    return true;
  } catch (err) {
    console.error('noticeRateShoot failed:', err.message);
    return false;
  }
};
