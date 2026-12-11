import mongoose from 'mongoose';
import { ALERT_KINDS, ALERT_SEVERITIES, ALERT_STATUSES, RESOLUTIONS } from '../utils/agentAlerts.js';
import { MARKETS } from '../utils/agentSettings.js';

// An alert the AI agents raise for people to look at, with a timeline of what was done about it (rules: utils/agentAlerts.js, the database
// side: services/agentAlerts.js). Resolving one records a note and a resolution; it never moves money or touches a booking.
const timelineSchema = new mongoose.Schema(
  {
    at: { type: Date, default: Date.now },
    by: { type: String, default: '' }, // a person's name, or the bot client's
    action: { type: String, required: true }, // raised, acknowledged, resolved, escalated, refund_requested, refund_approved, refund_rejected
    note: { type: String, default: '' },
  },
  { _id: false },
);

const refundSchema = new mongoose.Schema(
  {
    status: { type: String, enum: ['', 'requested', 'approved', 'rejected'], default: '' },
    requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    requestedByName: { type: String, default: '' },
    requestedAt: { type: Date, default: null },
    decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    decidedByName: { type: String, default: '' },
    decidedAt: { type: Date, default: null },
    note: { type: String, default: '' },
  },
  { _id: false },
);

const agentAlertSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ALERT_KINDS, required: true },
    severity: { type: String, enum: ALERT_SEVERITIES, required: true },
    status: { type: String, enum: ALERT_STATUSES, default: 'open' },
    title: { type: String, required: true },
    detail: { type: String, default: '' },
    market: { type: String, enum: ['', ...MARKETS], default: '' },
    leadId: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead', default: null },
    bookingId: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', default: null },
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    raisedByClientId: { type: String, default: '' },
    acknowledgedAt: { type: Date, default: null },
    resolvedAt: { type: Date, default: null },
    resolution: { type: String, enum: ['', ...RESOLUTIONS], default: '' },
    // Escalation (services/agentAlertEscalation.js): once, to the backup, managers or admins.
    escalatedAt: { type: Date, default: null },
    escalationLevel: { type: Number, default: 0 },
    // A refund is only REQUESTED here and decided by a person; no money moves in step 3.
    refundRequest: { type: refundSchema, default: undefined },
    timeline: { type: [timelineSchema], default: [] },
  },
  { timestamps: true },
);

agentAlertSchema.index({ status: 1, createdAt: -1 });
agentAlertSchema.index({ kind: 1, createdAt: -1 });

export default mongoose.model('AgentAlert', agentAlertSchema);
