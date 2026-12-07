import mongoose from 'mongoose';

// HR-editable exit clearance checklist (2026-12-03). One default (department '')
// plus optional per-department templates; a new exit copies the department's
// template → the default → the built-in list. An item with a docKey is ticked
// automatically when that exit document is issued.
const offboardingTemplateSchema = new mongoose.Schema(
  {
    department: { type: String, default: '', trim: true },
    deptKey: { type: String, default: '', unique: true },
    items: {
      type: [
        {
          label: { type: String, required: true, trim: true },
          docKey: { type: String, default: '' },
          _id: false,
        },
      ],
      default: [],
    },
    updatedByName: { type: String, default: '' },
  },
  { timestamps: true }
);

const OffboardingTemplate = mongoose.model('OffboardingTemplate', offboardingTemplateSchema);
export default OffboardingTemplate;
