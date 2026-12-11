import mongoose from 'mongoose';

// The artists' reviews of their work (rules: utils/workReviewRules.js; routes: /api/artist-portfolio):
//   peer — an artist about a colleague's published post (the reviewed artist never sees it); head — the Artist Head / Creative
//   Director / management about one artist on a work (the artist sees it). An artist does not review her own work.
// One review per writer, artist and work (or post): writing again changes it.
const stars = { type: Number, min: 1, max: 5 };

const artistWorkReviewSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ['peer', 'head'], required: true },
    bookingId: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', default: null },
    postId: { type: mongoose.Schema.Types.ObjectId, ref: 'ContentItem', default: null },
    artistId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', required: true }, // whose work is reviewed
    byUser: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    byEmployee: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', default: null },
    byName: { type: String, default: '' },
    ratings: {
      base: stars,
      eyes: stars,
      lips: stars,
      hair: stars,
      draping: stars,
      overall: { ...stars, required: true },
    },
    wentWell: { type: String, default: '', maxlength: 1000 },
    improve: { type: String, default: '', maxlength: 1000 },
  },
  { timestamps: true },
);

artistWorkReviewSchema.pre('validate', function () {
  if (!this.bookingId && !this.postId) this.invalidate('bookingId', 'A review is of a work or of a post.');
});

artistWorkReviewSchema.index({ kind: 1, byUser: 1, artistId: 1, bookingId: 1, postId: 1 }, { unique: true });
artistWorkReviewSchema.index({ artistId: 1, kind: 1, createdAt: -1 });
artistWorkReviewSchema.index({ bookingId: 1 });
artistWorkReviewSchema.index({ postId: 1 });

export default mongoose.model('ArtistWorkReview', artistWorkReviewSchema);
