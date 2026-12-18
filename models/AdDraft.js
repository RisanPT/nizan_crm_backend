import mongoose from 'mongoose';
import { AGENT_LANGUAGES } from '../utils/agentModelConfig.js';
import { CTAS, DRAFT_STATUSES } from '../utils/agentMarketing.js';
import { MARKETS } from '../utils/agentSettings.js';

// One ad draft the marketing bot wrote for a brief, waiting for marketing's review (plan 5.2.1 steps 2-3). Rules: utils/agentMarketing.js;
// database side: services/agentMarketing.js. Approving changes the STATUS only: nothing is created on Meta in this step, so metaAdId stays null.
const adDraftSchema = new mongoose.Schema(
  {
    briefId: { type: mongoose.Schema.Types.ObjectId, ref: 'AdBrief', required: true },
    round: { type: Number, default: 1 },
    market: { type: String, enum: MARKETS, required: true },
    language: { type: String, enum: AGENT_LANGUAGES, required: true },
    headline: { type: String, required: true, maxlength: 40 },
    primaryText: { type: String, required: true, maxlength: 500 },
    callToAction: { type: String, enum: CTAS, required: true },
    audienceSuggestion: {
      cities: { type: [String], default: [] },
      pincodes: { type: [String], default: [] },
      ageMin: { type: Number, default: null },
      ageMax: { type: Number, default: null },
      radiusKm: { type: Number, default: null },
    },
    refCode: { type: String, required: true }, // BLRCHN_<market>_<lang>_<n>, unique
    status: { type: String, enum: DRAFT_STATUSES, default: 'pending_review' },
    reviewer: {
      id: { type: String, default: '' },
      name: { type: String, default: '' },
    },
    reviewComment: { type: String, default: '' },
    decidedAt: { type: Date, default: null },
    metaAdId: { type: String, default: null }, // always null in this step (no Meta API call)
    createdBy: {
      type: { type: String, enum: ['bot', 'user'], default: 'bot' },
      id: { type: String, default: '' },
      name: { type: String, default: '' },
    },
  },
  { timestamps: true },
);

adDraftSchema.index({ refCode: 1 }, { unique: true, name: 'one_per_ref_code' });
adDraftSchema.index({ briefId: 1, round: -1, language: 1 });
adDraftSchema.index({ market: 1, language: 1, createdAt: -1 });

export default mongoose.model('AdDraft', adDraftSchema);
