import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

// One message in a Community group. "Delete for everyone" empties the text and
// the files and keeps the row, so the chat shows "This message was deleted".
const communityMessageSchema = new mongoose.Schema(
  {
    groupId: { type: ObjectId, ref: 'CommunityGroup', required: true },
    // system = "Asha added Binu", written by the server
    kind: { type: String, enum: ['user', 'system'], default: 'user' },
    senderId: { type: ObjectId, ref: 'User', required: true },
    senderName: { type: String, default: '' },
    text: { type: String, default: '' },
    attachments: {
      type: [{ _id: false, url: String, name: String, size: Number, mime: String }],
      default: [],
    },
    replyTo: { type: ObjectId, ref: 'CommunityMessage', default: null },
    // Made by the app for each send, so a retry can't post the message twice.
    clientId: { type: String },
    editedAt: { type: Date, default: null },
    deletedAt: { type: Date, default: null },
    deletedByAdmin: { type: Boolean, default: false },
    pinnedAt: { type: Date, default: null },
    pinnedByName: { type: String, default: '' },
    // "Delete for me": hidden from these people only.
    hiddenFor: { type: [{ type: ObjectId, ref: 'User' }], default: [] },
  },
  { timestamps: true }
);

communityMessageSchema.index({ groupId: 1, createdAt: -1, _id: -1 });
communityMessageSchema.index({ groupId: 1, updatedAt: 1 });
communityMessageSchema.index(
  { groupId: 1, senderId: 1, clientId: 1 },
  { unique: true, partialFilterExpression: { clientId: { $type: 'string' } } }
);

const CommunityMessage = mongoose.model('CommunityMessage', communityMessageSchema);
export default CommunityMessage;
