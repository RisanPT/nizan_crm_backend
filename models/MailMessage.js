import mongoose from 'mongoose';

// Internal staff-to-staff mail (Gmail-style, never leaves the CRM).
// One document per message written. Each person's copy of a message
// (folder / read / starred / trash) lives in MailBoxItem, so nobody's
// actions change anyone else's mailbox.

const personSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    name: { type: String, default: '' },
    email: { type: String, default: '' },
  },
  { _id: false }
);

const attachmentSchema = new mongoose.Schema(
  {
    url: { type: String, required: true },
    name: { type: String, default: '' },
    size: { type: Number, default: 0 },
    mime: { type: String, default: '' },
  },
  { _id: false }
);

// A CRM record the mail is about (Phase 2). The label is the server's own
// (the record's name at the time), shown as a chip on the mail.
export const MAIL_LINK_TYPES = ['lead', 'booking', 'employee'];
const linkSchema = new mongoose.Schema(
  {
    type: { type: String, enum: MAIL_LINK_TYPES, required: true },
    id: { type: mongoose.Schema.Types.ObjectId, required: true },
    label: { type: String, default: '' },
  },
  { _id: false }
);

const mailMessageSchema = new mongoose.Schema(
  {
    // The conversation this message belongs to (= _id of its first message).
    threadId: { type: mongoose.Schema.Types.ObjectId, default: null, index: true },
    inReplyTo: { type: mongoose.Schema.Types.ObjectId, ref: 'MailMessage', default: null },
    // '' = a new mail | reply | reply_all | forward
    kind: { type: String, enum: ['', 'reply', 'reply_all', 'forward'], default: '' },
    from: { type: personSchema, required: true },
    to: { type: [personSchema], default: [] },
    cc: { type: [personSchema], default: [] },
    // Only the sender ever sees this list (the API strips it for everyone else).
    bcc: { type: [personSchema], default: [] },
    subject: { type: String, default: '', trim: true, maxlength: 300 },
    // Formatted body as a Quill Delta (JSON string). Stored as data, never as
    // HTML, so a mail can't inject markup into the app.
    bodyDelta: { type: String, default: '' },
    // Plain text of the body, used for previews and search.
    bodyText: { type: String, default: '' },
    attachments: { type: [attachmentSchema], default: [] },
    links: { type: [linkSchema], default: [] },
    status: { type: String, enum: ['draft', 'sent'], default: 'draft' },
    sentAt: { type: Date, default: null },
  },
  { timestamps: true }
);

mailMessageSchema.index({ threadId: 1, sentAt: 1 });
mailMessageSchema.index({ 'links.type': 1, 'links.id': 1 });

const MailMessage = mongoose.model('MailMessage', mailMessageSchema);
export default MailMessage;
