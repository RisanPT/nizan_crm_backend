import mongoose from 'mongoose';

// A reusable internal-mail template (Phase 2): a subject and formatted body
// that fill the compose window. Placeholders {{date}}, {{my_name}} and
// {{recipient_name}} are filled in the app when the template is used.
//  - shared   = for everyone; created and edited by admin / HR logins
//  - personal = only its owner sees and edits it
const mailTemplateSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    subject: { type: String, default: '', trim: true, maxlength: 300 },
    bodyDelta: { type: String, default: '' },
    bodyText: { type: String, default: '' },
    shared: { type: Boolean, default: false },
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    ownerName: { type: String, default: '' },
  },
  { timestamps: true }
);

mailTemplateSchema.index({ shared: 1, name: 1 });
mailTemplateSchema.index({ ownerId: 1, name: 1 });

const MailTemplate = mongoose.model('MailTemplate', mailTemplateSchema);
export default MailTemplate;
