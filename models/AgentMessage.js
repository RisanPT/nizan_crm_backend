import mongoose from 'mongoose';
import { DIRECTIONS } from '../utils/agentMessages.js';
import { VOICE_NOTE_FAIL_REASONS } from '../utils/agentVoiceNotes.js';

// Voice-notes step (utils/agentVoiceNotes.js): set only on an inbound message that was a WhatsApp voice note. No audio is ever stored.
const voiceNoteSchema = new mongoose.Schema(
  {
    durationSec: { type: Number, default: null },
    transcribed: { type: Boolean, required: true },
    confidence: { type: Number, default: null, min: 0, max: 1 },
    language: { type: String, default: '' },
    provider: { type: String, default: '' },
    failReason: { type: String, enum: ['', ...VOICE_NOTE_FAIL_REASONS], default: '' },
  },
  { _id: false },
);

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
    // Phase B, direction 'outbound_sent' only (services/agentSentMessages.js): the record of a message the agent service really sent.
    providerMessageId: { type: String, default: '' }, // the provider's id of the sent message: makes the post idempotent
    draftId: { type: mongoose.Schema.Types.ObjectId, ref: 'AgentMessage', default: null }, // the draft it was sent from, if any
    sentAt: { type: Date, default: null },
    // Voice-notes step, inbound only: the text is the transcript or "[Voice note, 0:42, not transcribed]". Absent on every other message.
    voiceNote: { type: voiceNoteSchema, default: undefined },
  },
  { timestamps: true },
);

agentMessageSchema.index({ leadId: 1, createdAt: 1 });
// one inbound message per lead and external id (messages without an external id are not constrained)
agentMessageSchema.index({ leadId: 1, externalId: 1 }, { unique: true, partialFilterExpression: { externalId: { $gt: '' } }, name: 'one_per_external_id' });
// one sent-message record per provider message id (rows without one, i.e. every other direction, are not constrained)
agentMessageSchema.index({ providerMessageId: 1 }, { unique: true, partialFilterExpression: { providerMessageId: { $gt: '' } }, name: 'one_per_provider_message_id' });

export default mongoose.model('AgentMessage', agentMessageSchema);
