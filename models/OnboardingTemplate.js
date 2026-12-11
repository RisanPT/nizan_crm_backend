import mongoose from 'mongoose';

// HR-editable onboarding template (2026-12-02). One default (department '')
// plus optional per-department templates. A new onboarding copies the
// department's template, else the default, else the built-in list.
const onboardingTemplateSchema = new mongoose.Schema(
  {
    // '' = the default template used by every department without its own.
    department: { type: String, default: '', trim: true },
    // Lower-cased department, unique — one template per department.
    deptKey: { type: String, default: '', unique: true },
    tasks: {
      type: [
        {
          title: { type: String, required: true, trim: true },
          // Ticking this step assigns the department's orientation plan (C).
          assignsOrientation: { type: Boolean, default: false },
          _id: false,
        },
      ],
      default: [],
    },
    documents: {
      type: [
        {
          name: { type: String, required: true, trim: true },
          required: { type: Boolean, default: true },
          _id: false,
        },
      ],
      default: [],
    },
    updatedByName: { type: String, default: '' },
  },
  { timestamps: true }
);

const OnboardingTemplate = mongoose.model('OnboardingTemplate', onboardingTemplateSchema);
export default OnboardingTemplate;
