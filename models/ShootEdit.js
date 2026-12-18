import mongoose from 'mongoose';
import { EDIT_STATUSES, OUTPUT_ORDER } from '../utils/shootEdits.js';

// One EDIT JOB of a shoot: a planned output ("Reel 2") with its editor, due day, every version sent and the review that approves it or
// sends it back. Made from the shoot's planned counts (services/shootEdits.js syncShootEdits) — never typed one by one. Approved → a
// final gallery asset of the shoot (assetId), which is what the Shoot Reports count as delivered. Rules: utils/shootEdits.js.
const versionSchema = new mongoose.Schema(
  {
    url: { type: String, required: true, trim: true }, // the Dropbox / Drive link, or the company Dropbox file's shared link
    dropboxPath: { type: String, default: '' }, // when the file is in the company Dropbox (uploaded, or picked up from "02 Edits")
    fileName: { type: String, default: '', trim: true },
    note: { type: String, default: '', maxlength: 500 }, // "What I changed"
    at: { type: Date, default: Date.now },
    byName: { type: String, default: '' },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { _id: false },
);

const reviewSchema = new mongoose.Schema(
  {
    action: { type: String, enum: ['approve', 'send_back', 'reopen'], required: true },
    reasons: { type: [String], default: [] },
    note: { type: String, default: '', maxlength: 500 },
    version: { type: Number, default: 0 }, // the version it was about (1-based)
    at: { type: Date, default: Date.now },
    byName: { type: String, default: '' },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { _id: false },
);

const shootEditSchema = new mongoose.Schema(
  {
    shootId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingShoot', required: true },
    output: { type: String, enum: OUTPUT_ORDER, required: true },
    n: { type: Number, required: true, min: 1 },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    brief: {
      notes: { type: String, default: '', maxlength: 1000 },
      length: { type: String, default: '', maxlength: 40 }, // "30 s", "60–90 s"
      format: { type: String, default: '', maxlength: 40 }, // "9:16", "4:5"
      musicRef: { type: String, default: '', maxlength: 300 },
      frameKeys: { type: [String], default: [] }, // the storyboard frames it uses
    },
    editorMemberId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingTeamMember', default: null },
    editorName: { type: String, default: '' },
    autoAssigned: { type: Boolean, default: false }, // the editor was picked by the server (utils/shootEdits.js pickEditor)
    dueDate: { type: String, default: null, match: /^\d{4}-\d{2}-\d{2}$/ },
    status: { type: String, enum: EDIT_STATUSES, default: 'to_edit' },
    statusAt: { type: Date, default: Date.now },
    versions: { type: [versionSchema], default: [] },
    reviews: { type: [reviewSchema], default: [] }, // newest last
    // the people (Talent) it shows — the shoot's talent lines by index key; empty = everyone on the shoot
    talentKeys: { type: [String], default: [] },
    assetId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingAsset', default: null },
    taskId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingTask', default: null },
    startedAt: { type: Date, default: null },
    approvedAt: { type: Date, default: null },
    approvedByName: { type: String, default: '' },
    cancelledByName: { type: String, default: '' },
    // the approved file's copy in "03 Final" (services/shootDropbox.js): its path, or the Dropbox job still copying it from a link
    finalPath: { type: String, default: '' },
    finalJobId: { type: String, default: '' },
    // reminders already sent for this edit (services/portfolioAutomation.js) — each once
    reminded: { type: [String], default: [] },
  },
  { timestamps: true },
);

shootEditSchema.index({ shootId: 1, output: 1, n: 1 }, { unique: true });
shootEditSchema.index({ editorMemberId: 1, status: 1 });
shootEditSchema.index({ status: 1, dueDate: 1 });
// the Team Dashboard asks which job a task belongs to (services/taskJobs.js)
shootEditSchema.index({ taskId: 1 }, { partialFilterExpression: { taskId: { $type: 'objectId' } } });

export default mongoose.models.ShootEdit || mongoose.model('ShootEdit', shootEditSchema);
