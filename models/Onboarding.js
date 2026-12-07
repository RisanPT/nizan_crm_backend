import mongoose from 'mongoose';

export const ONBOARDING_STATUSES = ['in_progress', 'completed'];

export const DEFAULT_ONBOARDING_TASKS = [
  'Offer letter signed',
  'ID & address proof uploaded',
  'Welcome email sent',
  'Buddy assigned',
  'Bank & PF details collected',
  'Kit & workstation ready',
  'Day-1 orientation booked',
];

const taskSchema = new mongoose.Schema(
  {
    title: { type: String, required: true },
    done: { type: Boolean, default: false },
    owner: { type: String, default: '' },
    dueDate: { type: Date, default: null },
    note: { type: String, default: '' },
    // Ticking this step assigns the department's orientation plan (2026-12-02).
    assignsOrientation: { type: Boolean, default: false },
  },
  { _id: false }
);

// A new hire's onboarding checklist. Auto-created when an offer is accepted.
const onboardingSchema = new mongoose.Schema(
  {
    employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', required: true, index: true },
    employeeName: { type: String, default: '' },
    department: { type: String, default: '' },
    role: { type: String, default: '' },
    joiningDate: { type: Date, default: null },
    candidateId: { type: mongoose.Schema.Types.ObjectId, ref: 'Candidate', default: null },
    offerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Offer', default: null },
    startedOn: { type: Date, default: Date.now },
    completedOn: { type: Date, default: null },
    status: { type: String, enum: ONBOARDING_STATUSES, default: 'in_progress' },
    tasks: { type: [taskSchema], default: [] },
    // Seeded from an HR-editable template (2026-12-02): the orientation step is
    // the flagged one. Older rows match the step by its title instead.
    fromTemplate: { type: Boolean, default: false },
    documents: {
      type: [
        {
          name: { type: String, default: '' },
          owner: { type: String, default: '' },
          required: { type: Boolean, default: true },
          status: { type: String, default: 'Pending' }, // 'Received', 'Pending', 'Not required'
        },
      ],
      default: [
        { name: 'Signed offer letter', required: true, status: 'Pending' },
        { name: 'Aadhaar & PAN', required: true, status: 'Pending' },
        { name: 'Bank account proof', required: true, status: 'Pending' },
        { name: 'Previous experience letter', required: false, status: 'Pending' },
        { name: 'Education certificates', required: true, status: 'Pending' },
      ],
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

const Onboarding = mongoose.model('Onboarding', onboardingSchema);
export default Onboarding;
