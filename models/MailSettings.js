import mongoose from 'mongoose';

// One person's internal-mail preferences (Phase 2): their signature, added to
// the end of every new mail, reply and forward they write.
const mailSettingsSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    // Quill Delta JSON (formatted) + plain text of the signature.
    signatureDelta: { type: String, default: '' },
    signatureText: { type: String, default: '', maxlength: 2000 },
    // Add the signature automatically when the compose window opens.
    autoSignature: { type: Boolean, default: true },
  },
  { timestamps: true }
);

const MailSettings = mongoose.model('MailSettings', mailSettingsSchema);
export default MailSettings;
