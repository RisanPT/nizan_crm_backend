import mongoose from 'mongoose';

// A model's / influencer's RELEASE for one shoot (2026-12-17, utils/talent.js): what Team N may do with the pictures and videos — where
// (platforms), until when, whether they may be tagged, whether they want to see it first — signed by typing their name on a private
// 14-day page (a minor: a parent / guardian signs too). No ID numbers are asked. The signed copy goes to the private Talent Docs folder.
export const RELEASE_PLATFORMS = ['instagram', 'facebook', 'youtube', 'website', 'ads', 'print'];
const talentReleaseSchema = new mongoose.Schema(
  {
    shootId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingShoot', required: true },
    talentKey: { type: String, required: true }, // the shoot's talent line
    talentId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingCelebrity', default: null },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    kind: { type: String, default: 'model' },
    token: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true },
    // what is asked (the team sets it; the person signs it as it is)
    platforms: { type: [{ type: String, enum: RELEASE_PLATFORMS }], default: ['instagram', 'facebook', 'website'] },
    until: { type: String, default: '' }, // YYYY-MM-DD; '' = no end
    mayTag: { type: Boolean, default: true },
    approvalNeeded: { type: Boolean, default: false },
    isMinor: { type: Boolean, default: false },
    // the signature
    status: { type: String, enum: ['pending', 'signed', 'revoked'], default: 'pending' },
    signedName: { type: String, default: '', maxlength: 120 },
    guardianName: { type: String, default: '', maxlength: 120 },
    guardianSignedName: { type: String, default: '', maxlength: 120 },
    signedAt: { type: Date, default: null },
    signedIpHash: { type: String, default: '' },
    docPath: { type: String, default: '' }, // its PDF in Dropbox (Talent Docs), when Dropbox is on
    reminded: { type: Boolean, default: false },
    createdByName: { type: String, default: '' },
  },
  { timestamps: true },
);
talentReleaseSchema.index({ shootId: 1, talentKey: 1 });
talentReleaseSchema.index({ talentId: 1 });
export default mongoose.models.TalentRelease || mongoose.model('TalentRelease', talentReleaseSchema);
