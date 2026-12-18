import mongoose from 'mongoose';

// One reel given to one reviewer of the panel (services/reelReview.js) — and, once done, their review. A reviewer is asked about a reel
// once, ever (unique). They see the reel and the parts on it, never who did them; the review keeps whose part each star was for
// (review.parts[].employeeId), every person credited then (review.artistIds) and the credits it was given against (review.credits —
// an edit keeps them; 2026-12-17), so it stays right if the credits change later. round / version: the reel's round of review and file
// it was given for — the averages take each reel's latest round only (2026-12-17).
const reelReviewTaskSchema = new mongoose.Schema(
  {
    itemId: { type: mongoose.Schema.Types.ObjectId, ref: 'PortfolioItem', required: true },
    reviewer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    reviewerEmployeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', default: null },
    reviewerName: { type: String, default: '' },
    reviewerDept: { type: String, default: '' },
    round: { type: Number, default: 1 },
    // the file's version it was given for (models/PortfolioItem.js version); null = given before it was kept
    version: { type: Number, default: null },
    // auto: a new video, sent by itself; manual: sent by the Creative Director / a head; reassign: in place of one who did not
    source: { type: String, enum: ['auto', 'manual', 'reassign'], default: 'auto' },
    assignedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    assignedAt: { type: Date, default: Date.now },
    dueAt: { type: Date, required: true },
    status: { type: String, enum: ['open', 'done', 'expired', 'cancelled'], default: 'open' },
    cancelReason: { type: String, default: '' },
    remindedAt: { type: Date, default: null },
    review: {
      type: {
        _id: false,
        overall: { type: Number, min: 1, max: 5 },
        parts: {
          type: [
            {
              _id: false,
              part: { type: String, enum: ['makeup', 'hair', 'draping'] },
              employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee' },
              stars: { type: Number, min: 1, max: 5 },
            },
          ],
          default: [],
        },
        artistIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Employee' }], default: [] },
        credits: {
          type: [
            {
              _id: false,
              employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee' },
              part: { type: String, enum: ['makeup', 'hair', 'draping', ''], default: '' },
            },
          ],
          default: undefined,
        },
        comment: { type: String, default: '', maxlength: 1000 },
        at: { type: Date },
        editedAt: { type: Date, default: null },
      },
      default: undefined,
    },
  },
  { timestamps: true },
);

reelReviewTaskSchema.index({ itemId: 1, reviewer: 1 }, { unique: true });
reelReviewTaskSchema.index({ reviewer: 1, status: 1, dueAt: 1 });
reelReviewTaskSchema.index({ status: 1, dueAt: 1 });
reelReviewTaskSchema.index({ 'review.artistIds': 1, 'review.at': -1 });

export default mongoose.model('ReelReviewTask', reelReviewTaskSchema);
