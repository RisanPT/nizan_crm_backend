import mongoose from 'mongoose';

// THE CRM WEEKLY REPORT of the new CRM report (2026-12-14, the user's PDF): one per week (Monday–Sunday). The figures come from the
// registers (utils/crmReportFigures.js); this keeps what was typed (counts typed over the registers, reasons, remarks) and the workflow:
//   draft → submitted (the CRM hands it in; the figures are kept as they were) → approved (a manager approves: the week is LOCKED — its
//   register rows can no longer change) → reopened (back to draft) by the CRM Head or management.
const actor = { userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }, name: { type: String, default: '' } };

const crmWeekReportSchema = new mongoose.Schema(
  {
    weekFrom: { type: String, required: true, unique: true }, // the Monday, 'YYYY-MM-DD'
    weekTo: { type: String, required: true },
    status: { type: String, enum: ['draft', 'submitted', 'approved'], default: 'draft' },
    typed: {
      overrides: { type: mongoose.Schema.Types.Mixed, default: {} },
      notes: { type: mongoose.Schema.Types.Mixed, default: {} },
      mainPendingReason: { type: String, default: '' },
      staffAllocatedUpTo: { type: String, default: '' },
    },
    snapshot: { type: mongoose.Schema.Types.Mixed, default: null }, // the figures as handed in
    preparedBy: actor,
    reviewedBy: actor,
    submittedAt: { type: Date, default: null },
    approvedAt: { type: Date, default: null },
    history: {
      type: [
        new mongoose.Schema(
          { action: String, at: { type: Date, default: Date.now }, by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, byName: String, note: String },
          { _id: false }
        ),
      ],
      default: [],
    },
  },
  { timestamps: true, minimize: false }
);

export default mongoose.model('CrmWeekReport', crmWeekReportSchema);
