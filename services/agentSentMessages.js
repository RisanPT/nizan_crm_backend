// Phase B: the record of a message the agent service really sent (direction 'outbound_sent') — the database side (rules:
// utils/agentSentMessages.js). The CRM sends nothing here: it stores what the service reports, only while the lead's market has sendEnabled
// on, once per provider message id (a repeat answers the stored record with created: false). Called from postBotMessage
// (services/agentMessages.js) for POST /api/bot/messages.
import mongoose from 'mongoose';
import AgentMessage from '../models/AgentMessage.js';
import Lead from '../models/Lead.js';
import { toMessageView } from '../utils/agentMessages.js';
import { sendRefusal, validateSentMessage } from '../utils/agentSentMessages.js';
import { loadAgentSettings } from './agentSettings.js';

const DRAFT_DIRECTIONS = ['outbound_draft', 'outbound_approved', 'outbound_rejected'];

const repeatOf = (existing, leadId) =>
  String(existing.leadId) === String(leadId)
    ? { ok: true, message: toMessageView(existing), created: false, direction: 'outbound_sent', details: { repeat: true } }
    : { ok: false, status: 409, code: 'PROVIDER_ID_IN_USE', errors: ['This providerMessageId is already recorded for another lead.'], direction: 'outbound_sent' };

/**
 * Returns { ok, message, created, direction: 'outbound_sent', details: { market, stopped, draftDirection } }
 * or { ok: false, status, code?, errors, refused?, direction }.
 */
export const postSentMessage = async (body, client) => {
  const check = validateSentMessage(body);
  if (!check.ok) return { ok: false, status: 400, errors: check.errors, direction: 'outbound_sent' };
  const v = check.value;

  // Idempotent on the provider's id: a repeat answers what is stored (even if the switch was turned off since).
  const existing = await AgentMessage.findOne({ providerMessageId: v.providerMessageId }).lean();
  if (existing) return repeatOf(existing, v.leadId);

  const lead = await Lead.findById(v.leadId).select('agentMarket').lean();
  if (!lead) return { ok: false, status: 404, errors: ['Lead not found.'], direction: 'outbound_sent' };

  const { settings } = await loadAgentSettings();
  const market = lead.agentMarket || '';
  const refusal = sendRefusal({ settings, market });
  if (refusal) return { ok: false, status: refusal.status, code: refusal.code, errors: [refusal.message], refused: true, direction: 'outbound_sent' };

  let draft = null;
  if (v.draftId) {
    draft = mongoose.isValidObjectId(v.draftId) ? await AgentMessage.findOne({ _id: v.draftId, leadId: v.leadId }).select('direction text').lean() : null;
    if (!draft) return { ok: false, status: 404, errors: ['Draft not found for this lead.'], direction: 'outbound_sent' };
    if (!DRAFT_DIRECTIONS.includes(draft.direction)) return { ok: false, status: 400, errors: ['"draftId" is not a draft.'], direction: 'outbound_sent' };
  }

  const fields = {
    leadId: v.leadId,
    direction: 'outbound_sent',
    text: v.text || draft?.text || '',
    language: v.language,
    createdBy: `bot:${client.name}`,
    createdByName: 'AI agent',
    providerMessageId: v.providerMessageId,
    draftId: draft ? draft._id : null,
    sentAt: v.sentAt,
  };
  // What a person checking later needs: was the sales agent stopped, and what had staff decided about the draft (never the text).
  const details = { market, stopped: settings?.stopped?.sales === true, draftDirection: draft?.direction ?? null };
  try {
    const row = await AgentMessage.create(fields);
    // A draft the agent sent itself (AI mode) leaves the staff queue: it is marked approved by the AI agent, once.
    // A draft staff already approved or rejected keeps their decision. `deliveredAt` is never set here.
    if (draft?.direction === 'outbound_draft') {
      await AgentMessage.updateOne(
        { _id: draft._id, direction: 'outbound_draft' },
        { $set: { direction: 'outbound_approved', decidedAt: new Date(), decidedBy: null, decidedByName: 'AI agent (sent automatically)' } },
      );
    }
    return { ok: true, message: toMessageView(row), created: true, direction: 'outbound_sent', details };
  } catch (err) {
    if (err?.code !== 11000) throw err;
    const again = await AgentMessage.findOne({ providerMessageId: v.providerMessageId }).lean();
    if (!again) throw err;
    return repeatOf(again, v.leadId);
  }
};
