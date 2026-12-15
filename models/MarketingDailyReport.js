import mongoose from 'mongoose';
import { EDITOR_STATUSES } from '../utils/marketingDailyReport.js';

// A marketing team member's Daily EOD — the two-page template the team files at the end of each day:
//   • Social Media: posted today per page, leads counted, Meta ads for the day, the Competitor watch (models/CompetitorWatch.js),
//     other platforms;
//   • Production: content ideation, pipeline counts, the editor assignment log, shoot coordination and after the shoot.
// Both end with "Also done today", "Next day priority" and blockers. One report per member per day. A DRAFT counts nowhere; a
// SUBMITTED report's counts feed the member's EOD day entry (services/marketingRollup.js) through `creditedValues`.
// Numbers left blank stay null (the report shows "–").

const n = { type: Number, default: null, min: 0 };
const s = (max = 300) => ({ type: String, default: '', trim: true, maxlength: max });
const yesNo = { type: Boolean, default: null };

const pageRowSchema = new mongoose.Schema(
  { brand: { type: String, enum: ['main', 'kerala'], required: true }, posts: n, reels: n, stories: n, trialReels: n, drafts: n, collab: n },
  { _id: false },
);

const socialSchema = new mongoose.Schema(
  {
    pages: { type: [pageRowSchema], default: [] },
    otherPlatforms: { pinterest: n, snapchat: n, youtube: n, facebook: n },
    leads: { igMain: n, igKerala: n, whatsapp: n },
    ads: { reported: { type: Boolean, default: false }, spend: n, reach: n, clicks: n, leads: n, bestAd: s(1500) },
  },
  { _id: false },
);

const productionSchema = new mongoose.Schema(
  {
    ideation: {
      collectedFrom: s(200),
      ideas: { type: [{ title: s(300), format: s(60), goal: s(160), _id: false }], default: [] },
      bestHook: s(300),
    },
    pipeline: {
      plans: n,
      storyboards: n,
      shot: n,
      uploaded: n,
      assigned: n,
      stuck: s(1500),
      dropboxFolder: { name: s(160), link: s(600) },
      turnaroundHours: n,
      nextOwner: s(120),
    },
    editorLog: {
      type: [
        {
          video: s(200),
          storyboardLink: s(600),
          dropboxLink: s(600),
          editor: s(120),
          due: s(10),
          status: { type: String, enum: ['', ...EDITOR_STATUSES], default: '' },
          footageId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkFootage', default: null },
          _id: false,
        },
      ],
      default: [],
    },
    shoot: {
      when: s(80),
      location: s(160),
      artistModelConfirmed: yesNo,
      // free text, as on the template ("ready", "pending: saree"…)
      props: s(200),
      permissions: s(200),
      shootId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingShoot', default: null },
    },
    afterShoot: {
      rawBackedUp: yesNo,
      editedCut: s(200),
      revisionRounds: n,
      approvedBy: s(120),
      approvedOn: s(10),
      scheduledPlatform: s(60),
      scheduledOn: s(10),
    },
  },
  { _id: false },
);

const marketingDailyReportSchema = new mongoose.Schema(
  {
    memberId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingTeamMember', required: true },
    entryDate: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ }, // the IST day
    pages: { type: [{ type: String, enum: ['social', 'production'] }], default: [] },
    status: { type: String, enum: ['draft', 'submitted'], default: 'draft' },
    submittedAt: { type: Date, default: null },
    header: { inTime: s(5), outTime: s(5), managerName: s(120) },
    social: { type: socialSchema, default: null },
    production: { type: productionSchema, default: null },
    alsoDone: { type: [String], default: [] },
    priorities: { type: [String], default: [] },
    blockers: s(1500),
    // the blocker text the managers were last told about (they are told again only when it changes)
    blockersNotified: { type: String, default: '' },
    competitorWatchId: { type: mongoose.Schema.Types.ObjectId, ref: 'CompetitorWatch', default: null },
    // where each pre-filled part came from ("Instagram", "Timebox"…), as the form showed it. A list, not a Map:
    // the field names have dots ("social.pages"), which Mongoose map keys cannot hold.
    sources: { type: [{ field: String, label: String, _id: false }], default: [] },
    // what this report counts toward (metric code → value), worked out when it was submitted
    creditedValues: { type: [{ metricId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingMetric' }, code: Number, value: Number, _id: false }], default: [] },
    warnings: { type: [String], default: [] },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    lastEditedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    lastEditedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
marketingDailyReportSchema.index({ memberId: 1, entryDate: 1 }, { unique: true });
marketingDailyReportSchema.index({ entryDate: 1, status: 1 });

const MarketingDailyReport = mongoose.model('MarketingDailyReport', marketingDailyReportSchema);
export default MarketingDailyReport;
