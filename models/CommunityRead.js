import mongoose from 'mongoose';

// One person's place in one Community group: how far they have read (unread
// counts, "seen by") and whether they muted it.
const communityReadSchema = new mongoose.Schema(
  {
    groupId: { type: mongoose.Schema.Types.ObjectId, ref: 'CommunityGroup', required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    lastReadAt: { type: Date, default: null },
    muted: { type: Boolean, default: false },
  },
  { timestamps: true }
);

communityReadSchema.index({ groupId: 1, userId: 1 }, { unique: true });
communityReadSchema.index({ userId: 1 });

const CommunityRead = mongoose.model('CommunityRead', communityReadSchema);
export default CommunityRead;
