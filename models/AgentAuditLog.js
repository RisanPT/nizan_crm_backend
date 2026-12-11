import mongoose from 'mongoose';
import { ACTOR_TYPES, RESULTS } from '../utils/agentAudit.js';

// The AI agents' audit trail (rules: utils/agentAudit.js, writing: services/agentAudit.js). Append-only: an entry can be added and read,
// never changed or removed, so every update and delete operation on this model is refused here as well as having no route.
const agentAuditLogSchema = new mongoose.Schema({
  at: { type: Date, default: Date.now, immutable: true },
  actorType: { type: String, enum: ACTOR_TYPES, required: true },
  actorId: { type: String, default: '' },
  actorName: { type: String, default: '' },
  action: { type: String, required: true },
  targetType: { type: String, default: '' },
  targetId: { type: String, default: '' },
  summary: { type: String, default: '' },
  result: { type: String, enum: RESULTS, default: 'ok' },
  ip: { type: String, default: '' },
  // Anything useful to a person checking later (never a secret, a token or a password).
  details: { type: mongoose.Schema.Types.Mixed, default: null },
});

agentAuditLogSchema.index({ at: -1 });
agentAuditLogSchema.index({ actorType: 1, at: -1 });
agentAuditLogSchema.index({ action: 1, at: -1 });

const refuse = (next) => next(new Error('The agent audit log is append-only.'));
for (const op of ['updateOne', 'updateMany', 'findOneAndUpdate', 'findOneAndReplace', 'replaceOne', 'findOneAndDelete', 'deleteOne', 'deleteMany']) {
  agentAuditLogSchema.pre(op, function (next) {
    refuse(next);
  });
}
agentAuditLogSchema.pre('save', function (next) {
  return this.isNew ? next() : refuse(next);
});
agentAuditLogSchema.pre('deleteOne', { document: true, query: false }, function (next) {
  refuse(next);
});

export default mongoose.model('AgentAuditLog', agentAuditLogSchema);
