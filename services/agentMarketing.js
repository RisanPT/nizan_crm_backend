// The marketing console's Ads Studio, "drafts only" — the database side (rules: utils/agentMarketing.js).
//  • Staff: create and list briefs, read a brief's drafts, approve / reject / request changes on a draft, redraft or close a brief.
//  • Bot: list briefs (only while marketingMode is 'drafts'; the route checks it), claim one (new -> drafting, atomic), post its drafts
//    (drafting -> drafted, each draft pending_review with a unique ref code), or give it back as failed.
// NOTHING here calls Meta, spends money or sends anything to a customer: approving a draft changes its status only.
import mongoose from 'mongoose';
import AdBrief from '../models/AdBrief.js';
import AdDraft from '../models/AdDraft.js';
import Counter from '../models/Counter.js';
import {
  BOT_BRIEFS_LIMIT,
  BRIEF_STATUSES,
  DRAFT_STATUSES,
  briefMoveAllowed,
  cleanReason,
  parseBriefQuery,
  refCodeOf,
  toBriefView,
  toDraftView,
  validateBriefInput,
  validateDecision,
  validateDraftsInput,
} from '../utils/agentMarketing.js';
import { loadAgentSettings } from './agentSettings.js';

const briefNotFound = { ok: false, status: 404, errors: ['Brief not found.'] };
const draftNotFound = { ok: false, status: 404, errors: ['Draft not found.'] };
const badMove = (what, status) => ({ ok: false, status: 409, code: 'INVALID_STATUS_CHANGE', errors: [`${what} (the brief is ${status}).`] });

/** { [briefId]: { pending_review, approved, rejected, changes_requested } } over every round. */
const draftCountsFor = async (briefIds) => {
  const out = Object.fromEntries(briefIds.map((id) => [String(id), Object.fromEntries(DRAFT_STATUSES.map((s) => [s, 0]))]));
  if (!briefIds.length) return out;
  const rows = await AdDraft.aggregate([
    { $match: { briefId: { $in: briefIds.map((id) => new mongoose.Types.ObjectId(String(id))) } } },
    { $group: { _id: { b: '$briefId', s: '$status' }, n: { $sum: 1 } } },
  ]);
  for (const r of rows) if (out[String(r._id.b)] && r._id.s in out[String(r._id.b)]) out[String(r._id.b)][r._id.s] = r.n;
  return out;
};

const viewOf = async (row) => toBriefView(row, (await draftCountsFor([row._id]))[String(row._id)]);

// ── staff ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** POST /api/agent-marketing/briefs. The offer must be one of the admin's approved presets. */
export const createBrief = async (body, user) => {
  const { settings } = await loadAgentSettings();
  const check = validateBriefInput(body, settings.marketingOfferPresets ?? []);
  if (!check.ok) return { ok: false, status: 400, errors: check.errors };
  const by = user?.name ?? '';
  const row = await AdBrief.create({
    ...check.value,
    weddingWindow: check.value.weddingWindow ?? { from: '', to: '' },
    createdBy: { id: String(user?._id ?? ''), name: by },
    timeline: [{ by, action: 'created', note: '' }],
  });
  return { ok: true, brief: await viewOf(row.toObject()) };
};

/** query: { status, market, limit, before }. Newest first; counts per status for the market. */
export const listBriefs = async (query = {}) => {
  const { filter, market, limit } = parseBriefQuery(query);
  const [rows, countRows] = await Promise.all([
    AdBrief.find(filter).sort({ createdAt: -1, _id: -1 }).limit(limit).lean(),
    AdBrief.aggregate([{ $match: market }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
  ]);
  const counts = Object.fromEntries(BRIEF_STATUSES.map((s) => [s, 0]));
  for (const r of countRows) if (r._id in counts) counts[r._id] = r.n;
  const dc = await draftCountsFor(rows.map((r) => r._id));
  return { items: rows.map((r) => toBriefView(r, dc[String(r._id)])), counts };
};

export const getBrief = async (id) => {
  if (!mongoose.isValidObjectId(id)) return briefNotFound;
  const row = await AdBrief.findById(id).lean();
  return row ? { ok: true, brief: await viewOf(row) } : briefNotFound;
};

/** The brief and its drafts: the current round first, then older rounds; within a round by language, then ref code. */
export const briefDrafts = async (id) => {
  const r = await getBrief(id);
  if (!r.ok) return r;
  const rows = await AdDraft.find({ briefId: id }).lean();
  rows.sort((a, b) => (b.round ?? 1) - (a.round ?? 1) || String(a.language).localeCompare(String(b.language)) || String(a.refCode).localeCompare(String(b.refCode), 'en', { numeric: true }));
  return { ok: true, brief: r.brief, items: rows.map(toDraftView) };
};

/** A staff decision on a pending draft: approve | reject | request-changes. Status only; nothing goes to Meta. */
export const decideDraft = async (id, decision, body, user, now = new Date()) => {
  if (!mongoose.isValidObjectId(id)) return draftNotFound;
  const check = validateDecision(decision, body);
  if (!check.ok) return { ok: false, status: 400, errors: check.errors };
  const row = await AdDraft.findOneAndUpdate(
    { _id: id, status: 'pending_review' },
    { $set: { status: check.value.status, reviewer: { id: String(user?._id ?? ''), name: user?.name ?? '' }, reviewComment: check.value.comment, decidedAt: now } },
    { new: true },
  ).lean();
  if (row) return { ok: true, draft: toDraftView(row) };
  const existing = await AdDraft.findById(id).lean();
  if (!existing) return draftNotFound;
  return { ok: false, status: 409, code: 'INVALID_STATUS_CHANGE', errors: [`This draft is already ${existing.status}.`] };
};

/**
 * Sends a brief back to the bot: drafted (with at least one draft of the current round marked changes_requested) or failed -> new.
 * The comments of the current round's rejected and changes-requested drafts become the brief's reviewNotes (the bot reads them).
 */
export const redraftBrief = async (id, user, note, now = new Date()) => {
  if (!mongoose.isValidObjectId(id)) return briefNotFound;
  const brief = await AdBrief.findById(id).lean();
  if (!brief) return briefNotFound;
  const round = brief.round ?? 1;
  const drafts = brief.status === 'drafted' ? await AdDraft.find({ briefId: id, round }).lean() : [];
  const changesRequested = drafts.filter((d) => d.status === 'changes_requested').length;
  if (!briefMoveAllowed('redraft', brief.status, { changesRequested })) {
    return badMove('A brief can be sent back only when it failed, or when at least one draft of its last round has changes requested', brief.status);
  }
  const by = user?.name ?? '';
  const set = { status: 'new', claimedAt: null, claimedBy: '', claimedByName: '', failureReason: '' };
  if (brief.status === 'drafted') {
    set.round = round + 1;
    set.reviewNotes = drafts
      .filter((d) => ['changes_requested', 'rejected'].includes(d.status))
      .map((d) => ({ draftId: d._id, language: d.language, refCode: d.refCode, status: d.status, comment: d.reviewComment ?? '', byName: d.reviewer?.name ?? '', at: d.decidedAt ?? now }));
  }
  const row = await AdBrief.findOneAndUpdate(
    { _id: id, status: brief.status, round },
    { $set: set, $push: { timeline: { at: now, by, action: 'redraft', note: cleanReason(note) } } },
    { new: true },
  ).lean();
  if (!row) return { ok: false, status: 409, code: 'INVALID_STATUS_CHANGE', errors: ['The brief changed at the same moment; read it again.'] };
  return { ok: true, brief: await viewOf(row) };
};

export const closeBrief = async (id, user, reason, now = new Date()) => {
  if (!mongoose.isValidObjectId(id)) return briefNotFound;
  const by = user?.name ?? '';
  const row = await AdBrief.findOneAndUpdate(
    { _id: id, status: { $ne: 'closed' } },
    { $set: { status: 'closed', closedAt: now, closedByName: by }, $push: { timeline: { at: now, by, action: 'closed', note: cleanReason(reason) } } },
    { new: true },
  ).lean();
  if (row) return { ok: true, brief: await viewOf(row) };
  const existing = await AdBrief.findById(id).lean();
  return existing ? badMove('The brief is already closed', existing.status) : briefNotFound;
};

// ── bot ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** GET /api/bot/marketing/briefs?status= (default new): oldest first, at most 20. */
export const botListBriefs = async (status) => {
  const s = status == null || status === '' ? 'new' : String(status);
  if (!BRIEF_STATUSES.includes(s)) return { ok: false, status: 400, errors: [`"status" must be one of ${BRIEF_STATUSES.join(', ')}.`] };
  const rows = await AdBrief.find({ status: s }).sort({ createdAt: 1, _id: 1 }).limit(BOT_BRIEFS_LIMIT).lean();
  const dc = await draftCountsFor(rows.map((r) => r._id));
  return { ok: true, items: rows.map((r) => toBriefView(r, dc[String(r._id)])) };
};

/** new -> drafting, atomic: of two bots claiming at once one wins, the other gets 409 BRIEF_NOT_NEW. */
export const claimBrief = async (id, client, now = new Date()) => {
  if (!mongoose.isValidObjectId(id)) return briefNotFound;
  const by = `AI agent (${client.name})`;
  const row = await AdBrief.findOneAndUpdate(
    { _id: id, status: 'new' },
    { $set: { status: 'drafting', claimedAt: now, claimedBy: String(client._id ?? ''), claimedByName: by }, $push: { timeline: { at: now, by, action: 'claimed', note: '' } } },
    { new: true },
  ).lean();
  if (row) return { ok: true, brief: await viewOf(row) };
  const existing = await AdBrief.findById(id).select('status').lean();
  return existing ? { ok: false, status: 409, code: 'BRIEF_NOT_NEW', errors: [`The brief is ${existing.status}, not new.`] } : briefNotFound;
};

/** The next number of a market and language's ref codes (an atomic counter, so two posts never share a code). */
const nextRefNumber = async (market, language) => {
  const { seq } = await Counter.findOneAndUpdate({ _id: `adDraftRef:${market}_${language}` }, { $inc: { seq: 1 } }, { new: true, upsert: true, lean: true });
  return seq;
};

/** drafting -> drafted with the drafts (each pending_review). One bad draft refuses all of them. */
export const postDrafts = async (id, body, client, now = new Date()) => {
  if (!mongoose.isValidObjectId(id)) return briefNotFound;
  const brief = await AdBrief.findById(id).lean();
  if (!brief) return briefNotFound;
  if (!briefMoveAllowed('drafts', brief.status)) return { ok: false, status: 409, code: 'BRIEF_NOT_DRAFTING', errors: [`The brief is ${brief.status}: claim it first (drafts are taken only while it is drafting).`] };
  const check = validateDraftsInput(body, brief);
  if (!check.ok) return { ok: false, status: 400, errors: check.errors };

  const by = `AI agent (${client.name})`;
  // The brief moves first (atomic on its status), so two posts cannot both add drafts.
  const moved = await AdBrief.findOneAndUpdate(
    { _id: id, status: 'drafting' },
    { $set: { status: 'drafted', draftedAt: now }, $push: { timeline: { at: now, by, action: 'drafted', note: `${check.value.length} drafts` } } },
    { new: true },
  ).lean();
  if (!moved) return { ok: false, status: 409, code: 'BRIEF_NOT_DRAFTING', errors: ['The brief changed at the same moment; read it again.'] };
  try {
    const docs = [];
    for (const d of check.value) {
      docs.push({
        ...d,
        briefId: brief._id,
        round: brief.round ?? 1,
        market: brief.market,
        refCode: refCodeOf(brief.market, d.language, await nextRefNumber(brief.market, d.language)),
        status: 'pending_review',
        metaAdId: null,
        createdBy: { type: 'bot', id: String(client._id ?? ''), name: client.name ?? '' },
      });
    }
    const saved = await AdDraft.insertMany(docs);
    return { ok: true, brief: await viewOf(moved), drafts: saved.map((s) => toDraftView(s.toObject())) };
  } catch (err) {
    // Give the brief back so the bot can try again; nothing half-made is left pending (insertMany is ordered: nothing or all but a duplicate).
    await AdBrief.updateOne({ _id: id, status: 'drafted' }, { $set: { status: 'drafting', draftedAt: null } });
    throw err;
  }
};

/** drafting -> failed with the reason. Works whatever the marketing mode (it only gives a brief back). */
export const failBrief = async (id, body, client, now = new Date()) => {
  if (!mongoose.isValidObjectId(id)) return briefNotFound;
  const reason = cleanReason(body?.reason);
  if (reason.length < 3) return { ok: false, status: 400, errors: ['"reason" is required (3 to 300 characters).'] };
  const by = `AI agent (${client.name})`;
  const row = await AdBrief.findOneAndUpdate(
    { _id: id, status: 'drafting' },
    { $set: { status: 'failed', failureReason: reason }, $push: { timeline: { at: now, by, action: 'failed', note: reason } } },
    { new: true },
  ).lean();
  if (row) return { ok: true, brief: await viewOf(row) };
  const existing = await AdBrief.findById(id).select('status').lean();
  return existing ? { ok: false, status: 409, code: 'BRIEF_NOT_DRAFTING', errors: [`The brief is ${existing.status}, not drafting.`] } : briefNotFound;
};
