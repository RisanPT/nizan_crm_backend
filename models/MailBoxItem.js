import mongoose from 'mongoose';

// One person's copy of one internal mail (fan-out on write, like Notification).
// Holds that person's folder, read, star and trash state. A user can only ever
// open a mail they have a MailBoxItem for.
const mailBoxItemSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    messageId: { type: mongoose.Schema.Types.ObjectId, ref: 'MailMessage', required: true },
    threadId: { type: mongoose.Schema.Types.ObjectId, required: true },
    // inbox = received | sent = written by this user | drafts = unsent, own
    folder: { type: String, enum: ['inbox', 'sent', 'drafts'], required: true },
    read: { type: Boolean, default: false },
    starred: { type: Boolean, default: false },
    trashedAt: { type: Date, default: null },
    // Copied from the message so folder lists sort and search without a join.
    sentAt: { type: Date, default: null },
    subject: { type: String, default: '' },
    bodyText: { type: String, default: '' },
    fromName: { type: String, default: '' },
    // Recipient names, as shown in Sent / Drafts lists (BCC excluded for receivers).
    toNames: { type: String, default: '' },
    hasAttachments: { type: Boolean, default: false },
  },
  { timestamps: true }
);

mailBoxItemSchema.index({ userId: 1, messageId: 1 }, { unique: true });
mailBoxItemSchema.index({ userId: 1, folder: 1, trashedAt: 1, sentAt: -1 });
mailBoxItemSchema.index({ userId: 1, threadId: 1 });
mailBoxItemSchema.index({ userId: 1, starred: 1, trashedAt: 1 });
mailBoxItemSchema.index({ trashedAt: 1 });

const MailBoxItem = mongoose.model('MailBoxItem', mailBoxItemSchema);
export default MailBoxItem;
