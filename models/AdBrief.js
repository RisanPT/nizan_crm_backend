import mongoose from 'mongoose';
import { BRIEF_GOALS, BRIEF_STATUSES, BRIEF_TIMELINE_ACTIONS, CURRENCY, DRAFT_STATUSES } from '../utils/agentMarketing.js';
import { MARKETS } from '../utils/agentSettings.js';

// A brief for the marketing bot (plan 5.2.1 step 1): city, languages, goal, budget cap, wedding window, an approved offer, portfolio pieces and
// extra instructions. Rules: utils/agentMarketing.js; database side: services/agentMarketing.js. The budget cap is informational only:
// nothing here spends money or talks to Meta.
const timelineSchema = new mongoose.Schema(
  {
    at: { type: Date, default: Date.now },
    by: { type: String, default: '' },
    action: { type: String, enum: BRIEF_TIMELINE_ACTIONS, required: true },
    note: { type: String, default: '' },
  },
  { _id: false },
);

const reviewNoteSchema = new mongoose.Schema(
  {
    draftId: { type: mongoose.Schema.Types.ObjectId, ref: 'AdDraft', default: null },
    language: { type: String, default: '' },
    refCode: { type: String, default: '' },
    status: { type: String, enum: ['', ...DRAFT_STATUSES], default: '' },
    comment: { type: String, default: '' },
    byName: { type: String, default: '' },
    at: { type: Date, default: null },
  },
  { _id: false },
);

const adBriefSchema = new mongoose.Schema(
  {
    market: { type: String, enum: MARKETS, required: true },
    languages: { type: [String], default: [] },
    goal: { type: String, enum: BRIEF_GOALS, required: true },
    dailyBudgetCap: { type: Number, required: true, min: 0 },
    currency: { type: String, default: CURRENCY },
    weddingWindow: {
      from: { type: String, default: '' }, // 'YYYY-MM-DD'
      to: { type: String, default: '' },
    },
    offerText: { type: String, default: '' }, // '' or one of the approved presets (marketingOfferPresets)
    portfolioRefs: { type: [String], default: [] },
    extraInstructions: { type: String, default: '' },
    status: { type: String, enum: BRIEF_STATUSES, default: 'new' },
    failureReason: { type: String, default: '' },
    round: { type: Number, default: 1 }, // +1 on each redraft
    reviewNotes: { type: [reviewNoteSchema], default: [] }, // why the last round went back (filled at redraft; the bot reads them)
    createdBy: {
      id: { type: String, default: '' },
      name: { type: String, default: '' },
    },
    claimedAt: { type: Date, default: null },
    claimedBy: { type: String, default: '' }, // bot client id
    claimedByName: { type: String, default: '' },
    draftedAt: { type: Date, default: null },
    closedAt: { type: Date, default: null },
    closedByName: { type: String, default: '' },
    timeline: { type: [timelineSchema], default: [] },
  },
  { timestamps: true },
);

adBriefSchema.index({ status: 1, createdAt: 1 });
adBriefSchema.index({ market: 1, createdAt: -1 });

export default mongoose.model('AdBrief', adBriefSchema);
