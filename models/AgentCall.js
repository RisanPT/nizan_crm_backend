import mongoose from 'mongoose';
import { CALL_DIRECTIONS, CALL_OUTCOMES, CALL_STATUSES } from '../utils/agentCalls.js';
import { MARKETS } from '../utils/agentSettings.js';

// One call of the AI calling agent (plan 6.3, 6.10): what the calling service reports about a call it carried. Rules: utils/agentCalls.js;
// database side: services/agentCalls.js. NO AUDIO AND NO TRANSCRIPT are stored in the CRM: only a short factual summary, the outcome and,
// optionally, a pointer to where the provider keeps its transcript (`transcriptRef`).
const agentCallSchema = new mongoose.Schema(
  {
    leadId: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead', required: true },
    market: { type: String, enum: ['', ...MARKETS], default: '' }, // the lead's agentMarket when the call was recorded
    direction: { type: String, enum: CALL_DIRECTIONS, required: true },
    provider: { type: String, required: true },
    providerCallId: { type: String, required: true }, // the provider's id of the call: makes the post idempotent
    status: { type: String, enum: CALL_STATUSES, default: 'queued' },
    startedAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },
    durationSec: { type: Number, default: null, min: 0 },
    language: { type: String, default: '' },
    recordingConsent: { type: Boolean, default: null }, // null = not asked (yet)
    summary: { type: String, default: '', maxlength: 1000 },
    outcome: { type: String, enum: [...CALL_OUTCOMES, null], default: null },
    attemptNo: { type: Number, default: null }, // outbound only: the attempt since the lead's last connected call
    transcriptRef: { type: String, default: '', maxlength: 300 },
    createdBy: {
      type: { type: String, enum: ['bot', 'user'], default: 'bot' },
      id: { type: String, default: '' },
      name: { type: String, default: '' },
    },
    updatedByName: { type: String, default: '' },
  },
  { timestamps: true },
);

agentCallSchema.index({ leadId: 1, createdAt: -1 });
agentCallSchema.index({ market: 1, createdAt: -1 });
// one record per provider call id (rows without one are not constrained)
agentCallSchema.index({ providerCallId: 1 }, { unique: true, partialFilterExpression: { providerCallId: { $gt: '' } }, name: 'one_per_provider_call_id' });

export default mongoose.model('AgentCall', agentCallSchema);
