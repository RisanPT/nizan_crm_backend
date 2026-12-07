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
    // published = in the gallery; removed = taken out by the Creative Director / admin (kept for the record)
    status: { type: String, enum: ['published', 'removed'], default: 'published' },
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
    workTags: { type: [String], default: [] },
    creditSource: { type: String, default: 'manual' },
    // the work's day (IST noon) — the gallery sorts and filters by month on it
    publishedDate: { type: Date, required: true },
    // the event day of the work it shows (YYYY-MM-DD): a booking with two events (engagement + wedding) is two works, each credited
    // to that day's artists (utils/galleryWorks.js). '' = the whole booking (added before 2026-12-03, or no day picked)
    workDay: { type: String, default: '' },
    addedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    addedByName: { type: String, default: '' },
    removedAt: { type: Date, default: null },
    removedByName: { type: String, default: '' },
  },
  { timestamps: true }
);

portfolioItemSchema.index({ artistIds: 1, publishedDate: -1 });
portfolioItemSchema.index({ bookingId: 1 });
portfolioItemSchema.index({ status: 1, publishedDate: -1 });
// the same file is added to a work once
portfolioItemSchema.index({ bookingId: 1, fileUrl: 1 }, { unique: true, partialFilterExpression: { status: 'published' } });

const PortfolioItem = mongoose.model('PortfolioItem', portfolioItemSchema);
export default PortfolioItem;
