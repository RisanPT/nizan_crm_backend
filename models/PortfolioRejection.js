import mongoose from 'mongoose';

// An artist's work rejected for the portfolio (rules: utils/portfolioRejection.js; routes: /api/artist-portfolio). ONE record per work
// (booking) and artist: rejected → (she sends it again) resubmitted → accepted, or rejected again (the next round). While it is open
// her finished work of that booking is out of the portfolio for everyone else. The history keeps every step.
const historySchema = new mongoose.Schema(
  {
    at: { type: Date, default: Date.now },
    action: { type: String, enum: ['rejected', 'resubmitted', 'accepted'], required: true },
    byUser: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    byName: { type: String, default: '' },
    reasons: { type: [String], default: [] },
    note: { type: String, default: '', maxlength: 500 },
  },
  { _id: false },
);

const portfolioRejectionSchema = new mongoose.Schema(
  {
    bookingId: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true },
    artistId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', required: true },
    state: { type: String, enum: ['rejected', 'resubmitted', 'accepted'], required: true },
    reasons: { type: [String], default: [] },
    note: { type: String, default: '', maxlength: 500 },
    // how many times it was rejected
    round: { type: Number, default: 1 },
    rejectedAt: { type: Date, default: null },
    rejectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    rejectedByName: { type: String, default: '' },
    resubmittedAt: { type: Date, default: null },
    resubmitNote: { type: String, default: '', maxlength: 500 },
    // the files of her days of the work when it was rejected (names): "new photos" = one not among them (2026-12-17). Unset on older
    // rejections: any change of the work's record since counts, as before.
    filesAtReject: { type: [String], default: undefined },
    decidedAt: { type: Date, default: null },
    decidedByName: { type: String, default: '' },
    history: { type: [historySchema], default: [] },
  },
  { timestamps: true },
);

portfolioRejectionSchema.index({ bookingId: 1, artistId: 1 }, { unique: true });
portfolioRejectionSchema.index({ state: 1, updatedAt: -1 });
portfolioRejectionSchema.index({ artistId: 1, state: 1 });

export default mongoose.model('PortfolioRejection', portfolioRejectionSchema);
