import mongoose from 'mongoose';

// "CLIENT OK TO POST" as STAFF recorded it on a booking (the user, 2026-12-10): may we post the bride's photos and videos — what she
// said at booking, on the phone, on WhatsApp. Every answer is kept (who wrote it, when); none is changed or removed. Her own answer is
// the tick in her review form (Review.marketingConsent); the LATEST of all of them counts (utils/postConsent.js).
const postConsentSchema = new mongoose.Schema(
  {
    booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true, index: true },
    answer: { type: String, enum: ['yes', 'no'], required: true },
    // how she said it ("On WhatsApp, 9 Dec — fine with reels, not her face in ads")
    note: { type: String, default: '', maxlength: 300 },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    byName: { type: String, default: '' },
    at: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

postConsentSchema.index({ booking: 1, at: -1 });

export default mongoose.models.PostConsent || mongoose.model('PostConsent', postConsentSchema);
