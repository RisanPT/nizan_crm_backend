import mongoose from 'mongoose';

// A file on its way from the app into the company Dropbox, in pieces (utils/portfolioUpload.js, services/portfolioUploads.js): an
// artist's raw video of her work day, or the Creative Director's finished photo / video of a work. Only the one who started it sends
// its pieces. Dropped by itself after UPLOAD_TTL_MS (the TTL index on expiresAt).
const portfolioUploadSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    // raw = an artist's raw video; edited = the Creative Director's finished file; submission = an ARTIST's edited video for the CD to
    // review (utils/portfolioSubmission.js) — saved and shared, but put on a work only when she submits it with its raw clips
    // work_edit = a Marketing editor's finished file for an edit job of a work day (models/WorkEdit.js, controllers/workEditController.js)
    kind: { type: String, enum: ['raw', 'edited', 'submission', 'story', 'profile', 'work_edit'], required: true },
    workEditId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkEdit', default: null },
    // an artist's story / profile photo is not a work's (controllers/artistStoryController.js)
    bookingId: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: function needsWork() { return !['story', 'profile'].includes(this.kind); }, default: null },
    storyId: { type: mongoose.Schema.Types.ObjectId, ref: 'ArtistStory', default: null },
    // the work day it belongs to (YYYY-MM-DD); '' = an edited file for the whole booking
    day: { type: String, default: '' },
    fileName: { type: String, required: true },
    mediaType: { type: String, enum: ['image', 'video'], required: true },
    size: { type: Number, required: true, min: 1 },
    // bytes in so far — the next piece starts here
    offset: { type: Number, default: 0 },
    sessionId: { type: String, required: true },
    // where it goes in Dropbox (a name taken there gets " (1)")
    path: { type: String, required: true },
    // it gets the next number of its folder when it is saved: "<bride> · Sandra.mp4" → "<bride> · Sandra 3.mp4" (utils/workFootage.js)
    numbered: { type: Boolean, default: false },
    // open → finishing (saving it in Dropbox) → done; cancelled / failed end it
    state: { type: String, enum: ['open', 'finishing', 'done', 'cancelled', 'failed'], default: 'open' },
    // an edited file: its name in the gallery and what the Creative Director decided (utils/portfolioRejection.js cleanOutcome)
    title: { type: String, default: '' },
    rejected: { type: Boolean, default: false },
    reasons: { type: [String], default: [] },
    note: { type: String, default: '' },
    // who did which part (utils/workParts.js) — given when the upload starts, used when it is put in the gallery
    credits: { type: [{ employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee' }, part: { type: String, default: '' }, _id: false }], default: undefined },
    savedPath: { type: String, default: '' },
    itemId: { type: mongoose.Schema.Types.ObjectId, ref: 'PortfolioItem', default: null },
    // a submission video once saved: its shared link (utils/portfolioLinks.js parseDropboxMedia)
    media: {
      type: new mongoose.Schema({ link: String, fileUrl: String, fileName: String, mediaType: String }, { _id: false }),
      default: undefined,
    },
    // a finished raw / submission file taken into a submission (once only)
    usedAt: { type: Date, default: null },
    // which send took it (a random id per send): only that send may give it back — two sends in the same millisecond have the same
    // usedAt, and the loser freeing by time would free the winner's files too (audit 2026-12-15)
    usedBy: { type: String, default: '' },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

portfolioUploadSchema.index({ userId: 1, state: 1 });
portfolioUploadSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const PortfolioUpload = mongoose.model('PortfolioUpload', portfolioUploadSchema);
export default PortfolioUpload;
