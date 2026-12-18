import mongoose from 'mongoose';
import { DNC_SOURCES } from '../utils/agentCalls.js';

// A lead's contact preferences for the AI agents, kept OUTSIDE the Lead model (the live CRM's Lead is not changed): today only
// "do not call". One row per lead; every change is kept in `history`. Rules: utils/agentCalls.js; database side: services/agentCalls.js.
const historySchema = new mongoose.Schema(
  {
    at: { type: Date, default: Date.now },
    value: { type: Boolean, required: true },
    source: { type: String, enum: DNC_SOURCES, required: true },
    by: { type: String, default: '' }, // 'bot:<client name>' or 'staff:<user id>'
    byName: { type: String, default: '' },
    reason: { type: String, default: '' },
  },
  { _id: false },
);

const agentContactPrefSchema = new mongoose.Schema(
  {
    leadId: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead', required: true, unique: true },
    doNotCall: { type: Boolean, default: false },
    doNotCallAt: { type: Date, default: null },
    source: { type: String, enum: ['', ...DNC_SOURCES], default: '' },
    reason: { type: String, default: '' },
    updatedByName: { type: String, default: '' },
    history: { type: [historySchema], default: [] },
  },
  { timestamps: true },
);

export default mongoose.model('AgentContactPref', agentContactPrefSchema);
