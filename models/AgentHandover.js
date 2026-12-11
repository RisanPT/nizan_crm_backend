import mongoose from 'mongoose';
import { HANDOVER_REASONS, HANDOVER_STATUSES, OUTCOMES, TIMELINE_ACTIONS } from '../utils/agentHandovers.js';
import { MARKETS } from '../utils/agentSettings.js';

// A lead the AI passes to a person (rules: utils/agentHandovers.js, database side: services/agentHandovers.js). At most ONE open (waiting or
// assigned) handover per lead and reason: `open` is true while it is open and a partial unique index holds the line even for two calls at once.
const timelineSchema = new mongoose.Schema(
  {
    at: { type: Date, default: Date.now },
    by: { type: String, default: '' },
    action: { type: String, enum: TIMELINE_ACTIONS, required: true },
    note: { type: String, default: '' },
  },
  { _id: false },
);

const agentHandoverSchema = new mongoose.Schema(
  {
    leadId: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead', required: true },
    market: { type: String, enum: ['', ...MARKETS], default: '' },
    reason: { type: String, enum: HANDOVER_REASONS, required: true },
    summary: { type: String, required: true },
    status: { type: String, enum: HANDOVER_STATUSES, default: 'waiting' },
    open: { type: Boolean, default: true },
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    assignedToName: { type: String, default: '' },
    daysToEvent: { type: Number, default: null },
    resolvedAt: { type: Date, default: null },
    resolution: { type: String, default: '' }, // the note when resolved or returned to the AI
    outcome: { type: String, enum: ['', ...OUTCOMES], default: '' },
    createdByName: { type: String, default: '' },
    timeline: { type: [timelineSchema], default: [] },
  },
  { timestamps: true },
);

agentHandoverSchema.index({ status: 1, createdAt: 1 });
agentHandoverSchema.index({ leadId: 1, reason: 1, status: 1 });
agentHandoverSchema.index({ leadId: 1, reason: 1 }, { unique: true, partialFilterExpression: { open: true }, name: 'one_open_per_lead_and_reason' });

export default mongoose.model('AgentHandover', agentHandoverSchema);
