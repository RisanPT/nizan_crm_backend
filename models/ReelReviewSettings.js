import mongoose from 'mongoose';

// THE REEL REVIEW PANEL's settings — one record (key 'main'), the Creative Director's (utils/reelReviewRules.js): who may review (everyone,
// or the departments and people chosen; always without the excluded; the paused not until their day), how many review each reel and in
// how many days, whether new videos go by themselves, and the departments the automatic picks come from. Until the Creative Director
// chooses, nobody is on it and nothing is sent.
const reelReviewSettingsSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'main', unique: true },
    mode: { type: String, enum: ['everyone', 'chosen'], default: 'chosen' },
    departments: { type: [String], default: [] },
    people: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }], default: [] },
    excluded: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }], default: [] },
    paused: {
      type: [
        {
          _id: false,
          user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
          until: { type: Date, required: true },
        },
      ],
      default: [],
    },
    perReel: { type: Number, default: 3, min: 1, max: 7 },
    days: { type: Number, default: 3, min: 1, max: 14 },
    autoSend: { type: Boolean, default: true },
    pickFrom: { type: [String], default: [] },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updatedByName: { type: String, default: '' },
  },
  { timestamps: true },
);

export default mongoose.model('ReelReviewSettings', reelReviewSettingsSchema);
