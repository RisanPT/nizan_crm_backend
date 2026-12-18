import mongoose from 'mongoose';

export const TRAINING_STATUSES = ['assigned', 'in_training', 'submitted', 'approved'];

const waState = () => ({
  status: { type: String, default: '' },
  error: { type: String, default: '' },
  sentAt: { type: Date, default: null },
  attempts: { type: Number, default: 0 }, // calls actually made to TeamN Chat
  reference: { type: String, default: '' }, // TeamN Chat reference of the last call
});

// Training & LMS (2026-12-04): one trainee's training on one course with a
// trainer and slot. Assigned → In training → Submitted (needs a result photo)
// → Approved by HR / a head over the trainee / the Artist Head — never by its
// trainer (2026-12-08) nor its trainee (2026-12-17). Result photos change
// only while In training (2026-12-17).
const trainingAssignmentSchema = new mongoose.Schema(
  {
    courseId: { type: mongoose.Schema.Types.ObjectId, ref: 'Course', required: true, index: true },
    courseTitle: { type: String, default: '' },
    subject: { type: String, default: '' },
    trainerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', required: true, index: true },
    trainerName: { type: String, default: '' },
    traineeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', required: true, index: true },
    traineeName: { type: String, default: '' },
    date: { type: Date, required: true },
    time: { type: String, default: '' }, // "10:00"
    status: { type: String, enum: TRAINING_STATUSES, default: 'assigned' },
    photos: {
      type: [{ url: String, uploadedAt: Date, byName: { type: String, default: '' }, _id: false }],
      default: [],
    },
    pathId: { type: mongoose.Schema.Types.ObjectId, ref: 'LearningPath', default: null },
    // Artist Training (2026-12-08): the rejected portfolio photo / video this training answers, when it was assigned from there —
    // the trainee sees it on My Training (only if she was on that work)
    portfolioItemId: { type: mongoose.Schema.Types.ObjectId, ref: 'PortfolioItem', default: null },
    notes: { type: String, default: '' },
    // 2026-12-17: the "training assigned" WhatsApp to the trainee (services/trainingWhatsApp.js). status '' = never tried
    // (switched off); sent | no_number | invalid_number | failed | unknown (timed out — may have gone through).
    whatsapp: waState(),
    // the same for the TRAINER's message (one per course + slot, naming the trainees; recorded on each training of the group)
    whatsappTrainer: waState(),
    approvedByName: { type: String, default: '' },
    approvedAt: { type: Date, default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

const TrainingAssignment = mongoose.model('TrainingAssignment', trainingAssignmentSchema);
export default TrainingAssignment;
