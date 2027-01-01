import mongoose from 'mongoose';

// ONE MONTH OF THE CRM REPORT: its own remark (the report shows the weeks' remarks plus this one) and, since 2027-01-01, THE MONTHLY FORM
// (the user: "needed monthly also same as the weekly"). It works like a week (models/CrmWeekReport.js): the counts come from the same
// register rows, only the month's reasons are typed. The form's "Remarks" box is [remark].
const crmMonthNoteSchema = new mongoose.Schema(
  {
    month: { type: String, required: true, unique: true }, // 'YYYY-MM'
    remark: { type: String, default: '', maxlength: 4000 },
    typed: {
      notes: { type: mongoose.Schema.Types.Mixed, default: {} }, // the month's own reasons (the remark is above)
      mainPendingReason: { type: String, default: '' },
      staffAllocatedUpTo: { type: String, default: '' },
    },
    history: {
      type: [
        new mongoose.Schema(
          { action: String, at: { type: Date, default: Date.now }, by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, byName: String, note: String },
          { _id: false }
        ),
      ],
      default: [],
    },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updatedByName: { type: String, default: '' },
  },
  { timestamps: true, minimize: false }
);

export default mongoose.model('CrmMonthNote', crmMonthNoteSchema);
