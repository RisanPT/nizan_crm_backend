import mongoose from 'mongoose';
import { ALERT_KINDS, ALERT_SEVERITIES, ALERT_STATUSES, RESOLUTIONS } from '../utils/agentAlerts.js';
import { MARKETS } from '../utils/agentSettings.js';

// An alert the AI agents raise for people to look at, with a timeline of what was done about it (rules: utils/agentAlerts.js, the database
// side: services/agentAlerts.js). Resolving one records a note and a resolution; it never moves money or touches a booking.
const timelineSchema = new mongoose.Schema(
  {
    at: { type: Date, default: Date.now },
    by: { type: String, default: '' }, // a person's name, or the bot client's
    action: { type: String, required: true }, // raised, acknowledged, resolved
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
    timeline: { type: [timelineSchema], default: [] },
  },
  { timestamps: true },
);

agentAlertSchema.index({ status: 1, createdAt: -1 });
agentAlertSchema.index({ kind: 1, createdAt: -1 });

export default mongoose.model('AgentAlert', agentAlertSchema);
