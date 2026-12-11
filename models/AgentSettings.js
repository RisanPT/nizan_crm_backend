import mongoose from 'mongoose';

// The AI agents' settings (booking window, quote validity, payment lock, follow-up limits, modes, admin stop). One record (key 'main');
// the shape, defaults and limits are in utils/agentSettings.js. Changed only by an admin, and every change is kept in AgentSettingsChange.
const agentSettingsSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'main', unique: true },
    values: { type: mongoose.Schema.Types.Mixed, default: {} },
    updatedByName: { type: String, default: '' },
  },
  { timestamps: true, minimize: false },
);

export default mongoose.model('AgentSettings', agentSettingsSchema);
