import mongoose from 'mongoose';

// An artist's HIGHLIGHT (utils/storyRules.js): a named set of her stories (e.g. Bridal, Hair) that stays on her Portfolio after the
// 24 hours, until she removes it. Its stories' files are kept while they are in one (services/artistStories.js).

const storyHighlightSchema = new mongoose.Schema(
  {
    employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', required: true, index: true },
    title: { type: String, required: true, trim: true },
    storyIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'ArtistStory' }],
    coverStoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'ArtistStory', default: null },
  },
  { timestamps: true },
);

storyHighlightSchema.index({ storyIds: 1 });

const StoryHighlight = mongoose.models.StoryHighlight || mongoose.model('StoryHighlight', storyHighlightSchema);
export default StoryHighlight;
