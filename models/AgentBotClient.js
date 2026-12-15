import mongoose from 'mongoose';
import { BOT_SCOPES } from '../utils/botAuth.js';

// A service login for an AI bot (the WhatsApp agent, the ads agent). The secret is never stored: only its bcrypt hash, and the secret
// itself is shown once, when the client is made. Rules: utils/botAuth.js; the database side: services/agentBotClients.js.
const agentBotClientSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    scopes: { type: [{ type: String, enum: BOT_SCOPES }], default: [] },
    secretHash: { type: String, required: true, select: false },
    active: { type: Boolean, default: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    createdByName: { type: String, default: '' },
    lastLoginAt: { type: Date, default: null },
    disabledAt: { type: Date, default: null },
    disabledByName: { type: String, default: '' },
  },
  { timestamps: true },
);

export default mongoose.model('AgentBotClient', agentBotClientSchema);
