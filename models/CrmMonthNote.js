import mongoose from 'mongoose';

// The month's own remark on the CRM monthly report (the report shows the weeks' remarks plus this one).
const crmMonthNoteSchema = new mongoose.Schema(
  {
    month: { type: String, required: true, unique: true }, // 'YYYY-MM'
    remark: { type: String, default: '', maxlength: 4000 },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updatedByName: { type: String, default: '' },
  },
  { timestamps: true }
);

export default mongoose.model('CrmMonthNote', crmMonthNoteSchema);
