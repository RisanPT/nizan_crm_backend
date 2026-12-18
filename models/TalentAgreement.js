import mongoose from 'mongoose';

// A celebrity's / influencer's AGREEMENT (2026-12-17): the fee (it is the shoot's talent cost line), what they deliver (1 collab post,
// 2 stories…, each ticked with its link), the rights (platforms, until when, their approval before posting) and the signed PDF. A
// shoot's talent line points at it; one agreement may cover several shoots.
const talentAgreementSchema = new mongoose.Schema(
  {
    talentId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingCelebrity', required: true },
    shootIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'MarketingShoot' }], default: [] },
    title: { type: String, default: '', trim: true, maxlength: 160 },
    fee: { type: Number, default: 0, min: 0 },
    deliverables: {
      type: [{ key: String, label: { type: String, maxlength: 120 }, count: { type: Number, default: 1, min: 1, max: 50 }, links: { type: [String], default: [] }, _id: false }],
      default: [],
    },
    platforms: { type: [String], default: ['instagram'] },
    until: { type: String, default: '' },
    approvalNeeded: { type: Boolean, default: true },
    mayTag: { type: Boolean, default: true },
    status: { type: String, enum: ['draft', 'signed', 'ended'], default: 'draft' },
    signedOn: { type: String, default: '' },
    pdfUrl: { type: String, default: '', trim: true },
    notes: { type: String, default: '', maxlength: 1000 },
    createdByName: { type: String, default: '' },
  },
  { timestamps: true },
);
talentAgreementSchema.index({ talentId: 1, status: 1 });
export default mongoose.models.TalentAgreement || mongoose.model('TalentAgreement', talentAgreementSchema);
