import mongoose from 'mongoose';

// One creative asset in the Creative Portfolio gallery — a reel, a still, a film, a carousel, a behind-the-scenes clip, a design file.
// The file itself stays where the team keeps it (a Drive / cloud link): the CRM stores the link, a thumbnail link and the facts about
// it. An asset can belong to a shoot (it then inherits the shoot's brand and tags) and, once approved, is what Socials posts from.

export const ASSET_KINDS = ['reel', 'still', 'film', 'carousel', 'bts', 'design', 'document', 'other'];
export const ASSET_MEDIA = ['video', 'image', 'design', 'document'];
// where it is in production: raw footage → in edit → post-produced → in review → approved (or rejected)
export const ASSET_STAGES = ['raw', 'in_edit', 'post_produced', 'in_review', 'approved', 'rejected'];

const marketingAssetSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 200 },
    brand: { type: String, enum: ['main', 'kerala'], default: 'main' },
    kind: { type: String, enum: ASSET_KINDS, default: 'still' },
    media: { type: String, enum: ASSET_MEDIA, default: 'image' },
    stage: { type: String, enum: ASSET_STAGES, default: 'raw' },
    url: { type: String, required: true, trim: true },
    thumbUrl: { type: String, default: '', trim: true },
    // the portfolio (a city or the company) and the page inside it (Bridal Makeup, Party Makeup…) the document's gallery filters by
    portfolio: { type: String, default: 'Main (Company)', trim: true, maxlength: 80 },
    page: { type: String, default: '', trim: true, maxlength: 80 },
    tags: { type: [String], default: [] }, // the keywords (utils/assetKeywords.js keeps one spelling each)
    durationSec: { type: Number, default: 0, min: 0 },
    sizeMb: { type: Number, default: 0, min: 0 },
    shootId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingShoot', default: null },
    isFinal: { type: Boolean, default: false }, // a final output (counts as a delivered output of its shoot)
    // when it became approved / final (set by the server; null while it is neither, and for assets approved before this was kept) —
    // the shoot's turnaround runs from the shoot date to the last of these
    approvedAt: { type: Date, default: null },
    ownerName: { type: String, default: '', trim: true }, // who is responsible for it (the person who added it, unless another is named)
    // raw footage from a work: the booking and day it came from, and its footage record (models/WorkFootage.js)
    bookingId: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', default: null },
    workDay: { type: String, default: '' },
    footageId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkFootage', default: null },
    // RIGHTS (2026-12-17, utils/talent.js rightsOf): what everyone in it allows — the narrowest end day and platforms; missing = people
    // with no release / agreement yet; expired when the end day passed (then it leaves Ready to post). Set when the edit is approved.
    rights: {
      until: { type: String, default: undefined },
      platforms: { type: [String], default: undefined },
      missing: { type: [String], default: undefined },
      brideWarn: { type: Boolean, default: undefined },
      // the bride said NO to posting (audit TL-16 / Q1 default): blocks, a manager may post anyway with a reason
      brideNo: { type: Boolean, default: undefined },
      expired: { type: Boolean, default: undefined },
      warned: { type: [String], default: undefined },
    },
    // a person in it asked to approve it first (their agreement / release): a 7-day watch link, Approve / Request changes
    talentApproval: {
      state: { type: String, enum: ['waiting', 'approved', 'changes'], default: undefined },
      token: { type: String, default: undefined },
      expiresAt: { type: Date, default: undefined },
      names: { type: [String], default: undefined },
      note: { type: String, default: undefined },
      at: { type: Date, default: undefined },
      // the version it was asked for ("v3" of its edit, or the file) — a new version approved asks again (audit TL-9)
      version: { type: String, default: undefined },
    },
    // a shoot output's posting answer (2026-12-17, services/shootPosting.js): POSTED (its Instagram post — the Socials post it became:
    // contentId; madePost = the server made that post, so Undo takes it back) or SKIPPED (not posting, why). Unset = to post.
    post: {
      state: { type: String, enum: ['posted', 'skipped'], default: undefined },
      permalink: { type: String, default: undefined },
      shortcode: { type: String, default: undefined },
      postedAt: { type: Date, default: undefined },
      contentId: { type: mongoose.Schema.Types.ObjectId, ref: 'ContentItem', default: undefined },
      madePost: { type: Boolean, default: undefined },
      // the shoot the Socials post was on before this output was tied to it (undo puts it back — audit CP-8)
      prevShootId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingShoot', default: undefined },
      // posted from the Socials calendar or found by the Instagram sync rather than marked here
      via: { type: String, default: undefined },
      note: { type: String, default: undefined, maxlength: 300 },
      at: { type: Date, default: undefined },
      byName: { type: String, default: undefined },
      by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: undefined },
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

marketingAssetSchema.index({ brand: 1, stage: 1, createdAt: -1 });
marketingAssetSchema.index({ shootId: 1 });
marketingAssetSchema.index({ 'talentApproval.token': 1 }, { sparse: true });
// the gallery's keyword filter and its newest-first pages
marketingAssetSchema.index({ tags: 1 });
marketingAssetSchema.index({ footageId: 1 });
marketingAssetSchema.index({ createdAt: -1 });
// the Creative Director's dashboard: assets approved in a range, and those still in the pipeline (any brand)
marketingAssetSchema.index({ approvedAt: -1 });
marketingAssetSchema.index({ stage: 1 });

export default mongoose.model('MarketingAsset', marketingAssetSchema);
