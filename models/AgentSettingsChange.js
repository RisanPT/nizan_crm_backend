import mongoose from 'mongoose';

// One row per changed agent setting: which, from what, to what, why, who and when (including every admin stop and resume).
const agentSettingsChangeSchema = new mongoose.Schema({
  field: { type: String, required: true },
  from: { type: mongoose.Schema.Types.Mixed, default: null },
  to: { type: mongoose.Schema.Types.Mixed, default: null },
  reason: { type: String, required: true },
  by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  byName: { type: String, default: '' },
  at: { type: Date, default: Date.now },
});

agentSettingsChangeSchema.index({ at: -1 });

export default mongoose.model('AgentSettingsChange', agentSettingsChangeSchema);
