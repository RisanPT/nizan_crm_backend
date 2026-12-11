import mongoose from 'mongoose';

// An artist's STORY (utils/storyRules.js): a photo / short video she posted from her phone, kept in the company Dropbox (it opens only
// through an address our server makes for each viewer — services/storyMedia.js), shown for 24 hours — or one of her works approved into the gallery in the
// last 24 hours ('work': the gallery item itself plays; one story per credited artist, made when the stories are read).
// Kept after the 24 hours only while it is in one of her Highlights (models/StoryHighlight.js); the file of an old one is removed
// (services/artistStories.js sweepStories).

const viewSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    at: { type: Date, default: Date.now },
  },
  { _id: false },
);

const artistStorySchema = new mongoose.Schema(
  {
    employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', required: true, index: true },
    // 'own' = what she posts to her story — the only stories now. 'work' = one made by itself from an approved gallery work, until
    // 2026-12-11 (the user: uploading a video is separate from the story); kept only so such records still read, never shown.
    source: { type: String, enum: ['own', 'work'], default: 'own' },
    // uploading → active (posted); removed = taken down by the Creative Director / admin (she is told why), or deleted meanwhile
    status: { type: String, enum: ['uploading', 'active', 'removed'], default: 'uploading' },
    mediaType: { type: String, enum: ['photo', 'video'], required: true },
    // her own: the file in Dropbox (where it was saved), and a video's picture (a frame of it, saved next to it — made after it is up)
    path: { type: String, default: '' },
    fileName: { type: String, default: '' },
    bytes: { type: Number, default: 0 },
    posterPath: { type: String, default: '' },
    posterTries: { type: Number, default: 0 },
    caption: { type: String, default: '' },
    // an old work story's gallery item (models/PortfolioItem.js) — no longer made
    itemId: { type: mongoose.Schema.Types.ObjectId, ref: 'PortfolioItem', default: null },
    postedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    postedAt: { type: Date, default: null },
    expiresAt: { type: Date, default: null },
    // who saw it (her own views are not counted)
    views: { type: [viewSchema], default: [] },
    viewCount: { type: Number, default: 0 },
    removed: {
      by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      byName: { type: String, default: '' },
      self: { type: Boolean, default: false },
      reason: { type: String, default: '' },
      label: { type: String, default: '' },
      note: { type: String, default: '' },
      at: { type: Date, default: null },
    },
    // its file is removed from Dropbox (an old or taken-down story)
    fileGone: { type: Boolean, default: false },
  },
  { timestamps: true },
);

artistStorySchema.index({ status: 1, expiresAt: -1 });
artistStorySchema.index({ employeeId: 1, createdAt: -1 });
artistStorySchema.index({ status: 1, postedAt: -1 }); // the Creative Director's Stories tab, newest first
// one story per work item and artist (old work stories)
artistStorySchema.index({ itemId: 1, employeeId: 1 }, { unique: true, partialFilterExpression: { source: 'work' } });

const ArtistStory = mongoose.models.ArtistStory || mongoose.model('ArtistStory', artistStorySchema);
export default ArtistStory;
