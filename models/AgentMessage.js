import mongoose from 'mongoose';
import { DIRECTIONS } from '../utils/agentMessages.js';

// A message in a lead's conversation: from the customer, a draft the bot wrote (and what staff decided about it), or an internal staff note.
// STEP 3 SENDS NOTHING: `deliveredAt` stays null (rules: utils/agentMessages.js, database side: services/agentMessages.js).
const agentMessageSchema = new mongoose.Schema(
  {
    leadId: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead', required: true },
    direction: { type: String, enum: DIRECTIONS, required: true },
    text: { type: String, required: true },
    language: { type: String, default: '' },
    createdBy: { type: String, default: '' }, // 'customer', 'bot:<client name>' or 'staff:<user id>'
    createdByName: { type: String, default: '' },
    externalId: { type: String, default: '' }, // the WhatsApp message id later: makes an inbound post idempotent
    originalText: { type: String, default: '' }, // the bot's wording, kept when staff edit before approving
    decidedAt: { type: Date, default: null },
    decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    decidedByName: { type: String, default: '' },
    rejectReason: { type: String, default: '' },
    deliveredAt: { type: Date, default: null },
  },
  { timestamps: true },
);

agentMessageSchema.index({ leadId: 1, createdAt: 1 });
// one inbound message per lead and external id (messages without an external id are not constrained)
agentMessageSchema.index({ leadId: 1, externalId: 1 }, { unique: true, partialFilterExpression: { externalId: { $gt: '' } }, name: 'one_per_external_id' });

export default mongoose.model('AgentMessage', agentMessageSchema);
