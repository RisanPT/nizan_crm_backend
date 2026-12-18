import mongoose from 'mongoose';

// A finished work in an artist's gallery that is NOT an Instagram post: a photo or video the Creative Director or admin added from a
// Dropbox link, tied to the work (booking) — its artists, look and district come from the work, as an Instagram post's do
// (utils/postCredit.js manualCredit). Kept apart from ContentItem (the Socials content calendar), so the calendar, the Instagram
// figures and the sync never see it; the gallery reads both together (services/portfolioPosts.js). Field names match ContentItem's
// where they mean the same thing (status, artistIds, bookingId, workTags, publishedDate, mediaType, contentType, permalink,
// thumbUrl, portfolioThumbUrl), so one filter serves both.
const portfolioItemSchema = new mongoose.Schema(
  {
    source: { type: String, enum: ['dropbox'], default: 'dropbox' },
    // published = in the gallery; rejected = kept OUT of the gallery for training (her own portfolio shows it, marked, and so does the
    // heads' Training list — utils/portfolioRejection.js); removed = taken out by the Creative Director / admin (kept for the record)
    // submitted = an ARTIST sent it (edited + raw), waiting for the Creative Director; returned = the CD sent it back to its artists to
    // re-edit (they see it locked, with why; nobody else sees it) — utils/portfolioSubmission.js. Both are out of the gallery and Reels.
    status: { type: String, enum: ['published', 'rejected', 'removed', 'submitted', 'returned'], default: 'published' },
    // why it was rejected (while status is 'rejected'): reasons = ITEM_REJECTION_REASONS keys
    rejection: {
      type: new mongoose.Schema(
        {
          reasons: { type: [String], default: [] },
          note: { type: String, default: '', maxlength: 500 },
          at: { type: Date, default: null },
          by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
          byName: { type: String, default: '' },
          // where it was when rejected: a put-back returns it there (an artist's video waiting for / sent back by the Creative Director
          // goes back to that — never straight into the gallery); '' = an older one → the gallery
          fromStatus: { type: String, enum: ['', 'published', 'submitted', 'returned'], default: '' },
          // its reasons changed later: when, by whom — `at` stays the day it was rejected (HRMS counts trainings from it)
          editedAt: { type: Date, default: undefined },
          editedByName: { type: String, default: undefined },
        },
        { _id: false },
      ),
      default: undefined,
    },
    // link = a Dropbox link pasted; upload = a file sent from the app into the company Dropbox (dropboxPath = where it went)
    origin: { type: String, enum: ['link', 'upload'], default: 'link' },
    dropboxPath: { type: String, default: '' },
    // a pasted link's COMPANY COPY (2026-12-17, services/shootDropbox.js gather): Dropbox copies the file into the work's "Edited" folder
    // itself; dropboxPath is set once it is there. state: pending (Dropbox is copying) · done · failed (error says why)
    gather: {
      state: { type: String, enum: ['pending', 'done', 'failed'], default: undefined },
      jobId: { type: String, default: undefined },
      path: { type: String, default: undefined },
      error: { type: String, default: undefined },
      at: { type: Date, default: undefined },
    },
    // its own name ("Full film", "Reel", "Highlights") — a bride often has two videos
    title: { type: String, default: '', trim: true, maxlength: 120 },
    // the link as pasted (rlkey and all — newer Dropbox links do not open without it); permalink = the same, for the "open" button
    link: { type: String, required: true, trim: true },
    permalink: { type: String, default: '', trim: true },
    // the address that returns the file itself (raw=1) — what the player and the picture copy fetch
    fileUrl: { type: String, default: '', trim: true },
    fileName: { type: String, default: '', trim: true },
    mediaType: { type: String, enum: ['image', 'video'], required: true },
    contentType: { type: String, enum: ['image', 'video'], required: true },
    // a picture's first address (Dropbox), then the copy kept in Cloudinary (services/portfolioThumbs.js) once it is made
    thumbUrl: { type: String, default: '', trim: true },
    portfolioThumbUrl: { type: String, default: '', trim: true },
    bookingId: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true },
    artistIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Employee' }], default: [] },
    // WHO DID WHICH PART (utils/workParts.js; 2026-12-09): each person and her part — makeup / hair / draping, '' = on the team, part
    // not set. artistIds stays the people in it (every older read uses it).
    credits: {
      type: [
        {
          employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', required: true },
          part: { type: String, enum: ['makeup', 'hair', 'draping', ''], default: '' },
          _id: false,
        },
      ],
      default: undefined,
    },
    workTags: { type: [String], default: [] },
    creditSource: { type: String, default: 'manual' },
    // the work's day (IST noon) — the gallery sorts and filters by month on it
    publishedDate: { type: Date, required: true },
    // the event day of the work it shows (YYYY-MM-DD): a booking with two events (engagement + wedding) is two works, each credited
    // to that day's artists (utils/galleryWorks.js). '' = the whole booking (added before 2026-12-03, or no day picked)
    workDay: { type: String, default: '' },
    addedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    // the reel review panel (services/reelReview.js): how many times it was sent (claimed atomically — two sends at once make one round),
    // when last, and the round whose reviews its artists were told about
    reviewRound: { type: Number, default: 0 },
    reviewSentAt: { type: Date, default: null },
    reviewNotifiedRound: { type: Number, default: 0 },
    addedByName: { type: String, default: '' },
    // ── sent by an artist / sent back to her (2026-12-10; utils/portfolioSubmission.js) ──
    // who sent it, when, and her note to the Creative Director
    submittedBy: {
      type: new mongoose.Schema(
        {
          userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
          employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', default: null },
          name: { type: String, default: '' },
        },
        { _id: false },
      ),
      default: undefined,
    },
    submittedAt: { type: Date, default: null },
    submitNote: { type: String, default: '', maxlength: 500 },
    // what an artist's video shows (utils/portfolioSubmission.js VIDEO_LOOKS): full = the whole look, the day's team credited; part = one
    // part (makeup / hair / saree), only she is credited. Unset = an older video or one the CD added → the full look.
    look: { type: String, enum: ['full', 'part'], default: undefined },
    // the raw clips sent with it (the work day's footage folder in Dropbox) — the Creative Director plays them next to the edit.
    // name = its name in Dropbox; original = the camera's name she sent it with ("IMG_0101.MOV" — what the CD sees)
    raw: {
      type: [{ path: String, name: String, original: String, size: Number, at: Date, byName: String, _id: false }],
      default: undefined,
    },
    // the file now is version [version]; the earlier files (newest first), each with the send-back that asked for the next one
    version: { type: Number, default: 1 },
    versions: {
      type: [
        {
          version: Number,
          fileUrl: String,
          link: String,
          permalink: String,
          fileName: String,
          dropboxPath: String,
          portfolioThumbUrl: String,
          at: Date,
          byName: String,
          sentBack: { type: mongoose.Schema.Types.Mixed, default: null },
          // Marketing's answer on that file (posted on Instagram / not posting) — the new file is decided on afresh
          post: { type: mongoose.Schema.Types.Mixed, default: undefined },
          // false = a file the Creative Director added herself (not an artist's: the video scorecard leaves it out)
          byArtist: { type: Boolean, default: undefined },
          _id: false,
        },
      ],
      default: undefined,
    },
    // why it was sent back (while 'returned'): reedit = fix this edit, resubmit = send a different video
    sentBack: {
      type: new mongoose.Schema(
        {
          kind: { type: String, enum: ['reedit', 'resubmit'], default: 'reedit' },
          reasons: { type: [String], default: [] },
          note: { type: String, default: '', maxlength: 500 },
          // notes pinned to moments of the video (seconds), in time order — utils/portfolioSubmission.js cleanPins
          marks: { type: [{ at: Number, note: { type: String, maxlength: 200 }, _id: false }], default: undefined },
          at: { type: Date, default: null },
          by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
          byName: { type: String, default: '' },
          // where it was when sent back: 'published' (in Reels — the Creative Director may put it back as it was) or 'submitted'
          fromStatus: { type: String, enum: ['published', 'submitted'], default: undefined },
        },
        { _id: false },
      ),
      default: undefined,
    },
    approvedAt: { type: Date, default: null },
    approvedByName: { type: String, default: '' },
    // when it went into the gallery (added / approved / put back) — Reels shows the newest first by it (older ones have none: their
    // createdAt stands in)
    liveAt: { type: Date, default: null },
    removedAt: { type: Date, default: null },
    removedByName: { type: String, default: '' },
    // ── Ready to post (2026-12-10; utils/readyToPost.js) ── Marketing's answer on an approved video: posted on Instagram (its link —
    // contentId = the Instagram sync's post of it, which the gallery then leaves out: this video stands for it) or not posting. None
    // = still to post.
    post: {
      type: new mongoose.Schema(
        {
          state: { type: String, enum: ['posted', 'skipped'], required: true },
          permalink: { type: String, default: '' },
          shortcode: { type: String, default: '' },
          postedAt: { type: Date, default: null },
          contentId: { type: mongoose.Schema.Types.ObjectId, ref: 'ContentItem', default: null },
          note: { type: String, default: '', maxlength: 300 },
          at: { type: Date, default: null },
          by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
          byName: { type: String, default: '' },
        },
        { _id: false },
      ),
      default: undefined,
    },
  },
  { timestamps: true }
);

portfolioItemSchema.index({ artistIds: 1, publishedDate: -1 });
portfolioItemSchema.index({ 'credits.employeeId': 1, 'credits.part': 1 });
portfolioItemSchema.index({ bookingId: 1 });
portfolioItemSchema.index({ status: 1, publishedDate: -1 });
// the same file is added to a work once
portfolioItemSchema.index({ bookingId: 1, fileUrl: 1 }, { unique: true, partialFilterExpression: { status: 'published' } });

const PortfolioItem = mongoose.model('PortfolioItem', portfolioItemSchema);
export default PortfolioItem;
