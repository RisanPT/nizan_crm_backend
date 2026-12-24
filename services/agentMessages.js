// Conversations and drafts — the database side (rules: utils/agentMessages.js).
// STEP 3 SENDS NOTHING. The bot stores what the customer wrote (always, even while the agent is stopped: staff must see it) and the drafts
// it would like to send. Staff approve, edit-and-approve or reject a draft: that only changes its direction; `deliveredAt` stays null.
import mongoose from 'mongoose';
import AgentHandover from '../models/AgentHandover.js';
import AgentMessage from '../models/AgentMessage.js';
import Lead from '../models/Lead.js';
import { MANAGER_ROLES, roleAllowed } from '../utils/agentAccess.js';
import {
  CONVERSATION_LIMIT_DEFAULT,
  CONVERSATION_LIMIT_MAX,
  THREAD_LIMIT_DEFAULT,
  THREAD_LIMIT_MAX,
  BOT_STATUSES,
  botStatusOf,
  cleanRejectReason,
  draftRefusal,
  limitOf,
  toMessageView,
  validateBotMessage,
  validateText,
  visibleName,
} from '../utils/agentMessages.js';
import { toHandoverView } from '../utils/agentHandovers.js';
import { voiceNoteView } from '../utils/agentVoiceNotes.js';
import { MARKETS } from '../utils/agentSettings.js';
import { reasonView } from '../utils/notBookedReason.js';
import { istDayKey } from '../utils/istDate.js';
import { loadAgentSettings } from './agentSettings.js';
import { daysToEventOf } from './agentHandovers.js';
import { postSentMessage } from './agentSentMessages.js';

const leadNotFound = { ok: false, status: 404, errors: ['Lead not found.'] };
const messageNotFound = { ok: false, status: 404, errors: ['Message not found.'] };

/** The bot posts what the customer wrote, or a draft. Returns { ok, message, created, direction } or { ok: false, status, code?, errors, refused? }. */
export const postBotMessage = async (body, client) => {
  // Phase B: a message the agent service really sent (only while the market's sendEnabled is on): services/agentSentMessages.js.
  if (body?.direction === 'outbound_sent') return postSentMessage(body, client);
  const check = validateBotMessage(body);
  if (!check.ok) return { ok: false, status: 400, errors: check.errors };
  const v = check.value;
  const lead = await Lead.findById(v.leadId).select('agentMarket').lean();
  if (!lead) return leadNotFound;

  if (v.direction === 'outbound_draft') {
    const { settings } = await loadAgentSettings();
    const handover = await AgentHandover.findOne({ leadId: v.leadId, open: true, status: 'assigned' }).select('status').lean();
    const refusal = draftRefusal({ settings, market: lead.agentMarket, handoverStatus: handover?.status ?? null });
    if (refusal) return { ok: false, status: refusal.status, code: refusal.code, errors: [refusal.message], refused: true, direction: v.direction };
  }

  const fields = {
    leadId: v.leadId,
    direction: v.direction,
    text: v.text,
    language: v.language,
    externalId: v.externalId,
    createdBy: v.direction === 'inbound' ? 'customer' : `bot:${client.name}`,
    createdByName: v.direction === 'inbound' ? '' : 'AI agent',
    ...(v.voiceNote ? { voiceNote: v.voiceNote } : {}),
  };
  try {
    const row = await AgentMessage.create(fields);
    return { ok: true, message: toMessageView(row), created: true, direction: v.direction };
  } catch (err) {
    if (err?.code !== 11000 || !v.externalId) throw err;
    const existing = await AgentMessage.findOne({ leadId: v.leadId, externalId: v.externalId }).lean();
    if (!existing) throw err;
    return { ok: true, message: toMessageView(existing), created: false, direction: v.direction };
  }
};

/** What the chat agent reads to continue a conversation: the lead, its latest 50 messages (oldest first), the latest 10 handovers. */
export const leadHistory = async (id) => {
  if (!mongoose.isValidObjectId(id)) return leadNotFound;
  const lead = await Lead.findById(id).lean();
  if (!lead) return leadNotFound;
  const [messages, handovers] = await Promise.all([
    AgentMessage.find({ leadId: id }).sort({ createdAt: -1 }).limit(50).lean(),
    AgentHandover.find({ leadId: id }).sort({ createdAt: -1 }).limit(10).lean(),
  ]);
  const views = handovers.map((h) => toHandoverView(h));
  return {
    ok: true,
    history: {
      lead: {
        id: String(lead._id),
        name: lead.name,
        status: lead.status,
        market: lead.agentMarket ?? '',
        language: lead.language ?? '',
        pincode: lead.pincode ?? '',
        eventDate: lead.probableDate ? new Date(lead.probableDate.getTime() + 330 * 60000).toISOString().slice(0, 10) : null,
        notBookedReason: reasonView(lead.notBookedReason),
        reopenedAt: lead.reopenedAt ?? null,
        reopenCount: lead.reopenCount ?? 0,
      },
      messages: messages.reverse().map(toMessageView),
      handovers: views,
      openHandover: views.find((h) => h.status === 'assigned') ?? views.find((h) => h.status === 'waiting') ?? null,
    },
  };
};

// ── staff: conversations ─────────────────────────────────────────────────────────────────────────────────────────

/** query: { botStatus, market, hasDrafts, q, limit, before }. One row per lead that has any message, newest first. */
export const listConversations = async (query = {}, user) => {
  const limit = limitOf(query.limit, CONVERSATION_LIMIT_DEFAULT, CONVERSATION_LIMIT_MAX);
  const before = query.before ? new Date(query.before) : null;
  const groups = await AgentMessage.aggregate([
    { $sort: { createdAt: 1 } },
    {
      $group: {
        _id: '$leadId',
        lastAt: { $last: '$createdAt' },
        last: { $last: { direction: '$direction', text: '$text', createdAt: '$createdAt', voiceNote: '$voiceNote' } },
        pendingDrafts: { $sum: { $cond: [{ $eq: ['$direction', 'outbound_draft'] }, 1, 0] } },
      },
    },
    { $sort: { lastAt: -1 } },
    { $limit: 2000 },
  ]);
  const ids = groups.map((g) => g._id);
  const [leads, handovers, { settings }] = await Promise.all([
    Lead.find({ _id: { $in: ids } }).select('name status language agentMarket reopenedAt assignedTo').lean(),
    AgentHandover.find({ leadId: { $in: ids }, open: true }).lean(),
    loadAgentSettings(),
  ]);
  const leadById = new Map(leads.map((l) => [String(l._id), l]));
  const handoverByLead = new Map();
  for (const h of handovers) {
    const k = String(h.leadId);
    const cur = handoverByLead.get(k);
    if (!cur || (h.status === 'assigned' && cur.status !== 'assigned')) handoverByLead.set(k, h);
  }
  const isManager = roleAllowed(user, MANAGER_ROLES);
  const me = String(user?._id ?? '');
  const marketFilter = MARKETS.includes(query.market) ? query.market : '';
  const botFilter = BOT_STATUSES.includes(query.botStatus) ? query.botStatus : '';
  const needle = String(query.q ?? '').trim().toLowerCase();
  const wantDrafts = query.hasDrafts === 'true' || query.hasDrafts === true;

  let rows = groups
    .map((g) => {
      const lead = leadById.get(String(g._id));
      if (!lead) return null;
      const h = handoverByLead.get(String(g._id)) ?? null;
      const assigned = String(lead.assignedTo ?? '') === me || String(h?.assignedTo ?? '') === me;
      const shown = visibleName(lead.name, { isManager, isAssigned: assigned });
      return {
        leadId: String(g._id),
        name: shown.name,
        nameMasked: shown.nameMasked,
        market: lead.agentMarket ?? '',
        language: lead.language ?? '',
        leadStatus: lead.status,
        reopened: Boolean(lead.reopenedAt),
        lastMessage: g.last ? { direction: g.last.direction, text: g.last.text, createdAt: g.last.createdAt, voiceNote: voiceNoteView(g.last.voiceNote) } : null,
        pendingDrafts: g.pendingDrafts,
        botStatus: botStatusOf({ settings, market: lead.agentMarket, handoverStatus: h?.status ?? null }),
        handover: h ? { id: String(h._id), reason: h.reason, status: h.status } : null,
        updatedAt: g.lastAt,
      };
    })
    .filter(Boolean);
  if (marketFilter) rows = rows.filter((r) => r.market === marketFilter);
  const counts = { all: rows.length, pendingDrafts: rows.filter((r) => r.pendingDrafts > 0).length, waiting: rows.filter((r) => r.handover?.status === 'waiting').length };
  if (botFilter) rows = rows.filter((r) => r.botStatus === botFilter);
  if (wantDrafts) rows = rows.filter((r) => r.pendingDrafts > 0);
  if (needle) rows = rows.filter((r) => r.name.toLowerCase().includes(needle)); // only the name the caller may see; never the phone
  if (before && !Number.isNaN(before.getTime())) rows = rows.filter((r) => new Date(r.updatedAt) < before);
  return { items: rows.slice(0, limit), counts };
};

/** The thread of one lead: full name and phone (these roles already read leads in the CRM). */
export const getThread = async (leadId, query = {}) => {
  if (!mongoose.isValidObjectId(leadId)) return leadNotFound;
  const lead = await Lead.findById(leadId).lean();
  if (!lead) return leadNotFound;
  const limit = limitOf(query.limit, THREAD_LIMIT_DEFAULT, THREAD_LIMIT_MAX);
  const before = query.before ? new Date(query.before) : null;
  const filter = { leadId, ...(before && !Number.isNaN(before.getTime()) ? { createdAt: { $lt: before } } : {}) };
  const [rows, handovers] = await Promise.all([
    AgentMessage.find(filter).sort({ createdAt: -1 }).limit(limit).lean(),
    AgentHandover.find({ leadId, open: true }).populate('leadId', 'name phone status language').lean(),
  ]);
  const open = handovers.find((h) => h.status === 'assigned') ?? handovers[0] ?? null;
  return {
    ok: true,
    thread: {
      lead: {
        id: String(lead._id),
        name: lead.name,
        phone: lead.phone,
        status: lead.status,
        language: lead.language ?? '',
        market: lead.agentMarket ?? '',
        notBookedReason: reasonView(lead.notBookedReason),
        // Added for the console's lead facts panel (all read-only facts the lead already holds; never invented):
        eventDate: lead.probableDate ? istDayKey(lead.probableDate) : null,
        daysToEvent: daysToEventOf(lead),
        route: lead.agentRoute?.route || null,
        reopenedAt: lead.reopenedAt ?? null,
        reopenCount: lead.reopenCount ?? 0,
      },
      items: rows.reverse().map(toMessageView),
      openHandover: open ? toHandoverView(open) : null,
    },
  };
};

/** A staff note: internal, never a customer message. */
export const addStaffNote = async (leadId, user, body) => {
  const t = validateText(body?.text);
  if (!t.ok) return { ok: false, status: 400, errors: t.errors };
  if (!mongoose.isValidObjectId(leadId) || !(await Lead.exists({ _id: leadId }))) return leadNotFound;
  const row = await AgentMessage.create({
    leadId,
    direction: 'staff_note',
    text: t.text,
    createdBy: `staff:${user._id}`,
    createdByName: user.name ?? '',
    decidedAt: null,
  });
  return { ok: true, message: toMessageView(row) };
};

// ── staff: decide a draft (status only; nothing is sent) ────────────────────────────────────────────────────────

const decide = async (id, user, { to, text, reason = '' }) => {
  if (!mongoose.isValidObjectId(id)) return messageNotFound;
  const now = new Date();
  const draft = await AgentMessage.findOne({ _id: id, direction: 'outbound_draft' }).select('text').lean();
  const set = { direction: to, decidedAt: now, decidedBy: user._id, decidedByName: user.name ?? '' };
  if (to === 'outbound_rejected') set.rejectReason = reason;
  if (text !== undefined && draft) {
    set.text = text;
    set.originalText = draft.text;
  }
  // One conditional update: only a pending draft can be decided, and only once. `deliveredAt` is never set.
  const row = await AgentMessage.findOneAndUpdate({ _id: id, direction: 'outbound_draft' }, { $set: set }, { new: true }).lean();
  if (row) return { ok: true, message: toMessageView(row) };
  const existing = await AgentMessage.findById(id).lean();
  if (!existing) return messageNotFound;
  return { ok: false, status: 409, errors: [existing.direction === 'outbound_draft' ? 'This draft could not be decided.' : 'This is not a pending draft (it was already decided, or it is not a draft).'] };
};

export const approveDraft = (id, user) => decide(id, user, { to: 'outbound_approved' });

export const editApproveDraft = (id, user, body) => {
  const t = validateText(body?.text);
  if (!t.ok) return { ok: false, status: 400, errors: t.errors };
  return decide(id, user, { to: 'outbound_approved', text: t.text });
};

export const rejectDraft = (id, user, body) => decide(id, user, { to: 'outbound_rejected', reason: cleanRejectReason(body?.reason) });
