import mongoose from 'mongoose';
import { EDIT_STATUSES, WORK_OUTPUT_KEYS } from '../utils/workEdits.js';

// One EDIT JOB of a bride's work day (user, 2026-12-23): the Marketing head splits the day's raw footage (models/WorkFootage.js) by
// output — "Reel 1" to one editor, "Photo 1" to another — each with a due day and a note; the editor sends the finished file (an upload
// into the artist's folder → Edited/, or a Dropbox link); the head approves it into the gallery under the bride's work and the artists
// ticked (their portfolios) — or, "Show in artist portfolio" off, into Marketing's library only — or sends it back. Rules:
// utils/workEdits.js; database: services/workEdits.js.

const versionSchema = new mongoose.Schema(
  {
    url: { type: String, required: true, trim: true }, // the Dropbox link of the file (shared by the server for an upload)
    fileName: { type: String, default: '', trim: true },
    mediaType: { type: String, enum: ['video', 'image', ''], default: '' },
    dropboxPath: { type: String, default: '' }, // uploaded from the app: where it is in the company Dropbox
    note: { type: String, default: '', trim: true, maxlength: 500 },
    at: { type: Date, default: Date.now },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    byName: { type: String, default: '' },
  },
  { _id: true },
);

const reviewSchema = new mongoose.Schema(
  {
    action: { type: String, enum: ['approve', 'send_back', 'reopen', 'cancel'], required: true },
    reasons: { type: [String], default: [] },
    note: { type: String, default: '', maxlength: 500 },
    version: { type: Number, default: 0 }, // which version it was about (1 = the first)
    at: { type: Date, default: Date.now },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    byName: { type: String, default: '' },
  },
  { _id: false },
);

const workEditSchema = new mongoose.Schema(
  {
    footageId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkFootage', required: true },
    bookingId: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true },
    day: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    output: { type: String, enum: WORK_OUTPUT_KEYS, required: true },
    n: { type: Number, required: true, min: 1 },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    note: { type: String, default: '', trim: true, maxlength: 500 },
    dueDate: { type: String, default: '' }, // IST day, '' = none
    editorMemberId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingTeamMember', default: null },
    editorName: { type: String, default: '' },
    taskId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingTask', default: null }, // on the editor's Team Dashboard
    status: { type: String, enum: EDIT_STATUSES, default: 'to_edit' },
    statusAt: { type: Date, default: Date.now },
    startedAt: { type: Date, default: null },
    versions: { type: [versionSchema], default: [] },
    reviews: { type: [reviewSchema], default: [] },
    // whose portfolio it goes into (the head ticks; default the artists whose raw files are in) — and whether it does at all
    credits: { type: [{ employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', required: true }, name: { type: String, default: '' }, _id: false }], default: [] },
    toPortfolio: { type: Boolean, default: true },
    itemId: { type: mongoose.Schema.Types.ObjectId, ref: 'PortfolioItem', default: null }, // approved, in the gallery
    itemFromEdit: { type: Boolean, default: false }, // the job put it there (a file already in the gallery is only linked, never taken out)
    assetId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingAsset', default: null }, // approved, company-only
    approvedAt: { type: Date, default: null },
    approvedByName: { type: String, default: '' },
    cancelledByName: { type: String, default: '' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    createdByName: { type: String, default: '' },
  },
  { timestamps: true },
);

workEditSchema.index({ footageId: 1, output: 1, n: 1 }, { unique: true });
workEditSchema.index({ editorMemberId: 1, status: 1 });
workEditSchema.index({ status: 1, dueDate: 1 });
workEditSchema.index({ bookingId: 1, day: 1 });

const WorkEdit = mongoose.models.WorkEdit || mongoose.model('WorkEdit', workEditSchema);
export default WorkEdit;
