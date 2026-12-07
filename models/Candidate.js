import mongoose from 'mongoose';

export const CANDIDATE_STAGES = ['applied', 'screening', 'interview', 'offer', 'hired', 'rejected'];

export const CANDIDATE_SOURCES = [
  'website',
  'referral',
  'job_portal',
  'agency',
  'walk-in',
  'social',
  'linkedin',
  'meta',
  'instagram',
  'facebook',
  'campus',
  'other',
];

// An applicant in the recruitment pipeline (the CV bank). Moves through stages;
// reaching "offer" is where an Offer is raised, and "hired" when accepted.
const candidateSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, default: '' },
    phone: { type: String, default: '' },
    jobPostId: { type: mongoose.Schema.Types.ObjectId, ref: 'JobPost', default: null },
    jobTitle: { type: String, default: '' },
    source: { type: String, enum: CANDIDATE_SOURCES, default: 'website' },
    referrer: { type: String, default: '' },
    stage: { type: String, enum: CANDIDATE_STAGES, default: 'applied' },
    // Interview rounds (2026-12-03): the round the candidate is in while in the
    // Interview stage (1-based, rounds from their job post), whether HR put them
    // on hold, and every round decision.
    interviewRound: { type: Number, default: 1 },
    roundStatus: { type: String, enum: ['pending', 'hold'], default: 'pending' },
    roundHistory: {
      type: [
        {
          round: Number,
          roundName: String,
          decision: { type: String, enum: ['shortlist', 'hold', 'reject'] },
          rating: { type: Number, default: 0 },
          notes: { type: String, default: '' },
          byName: { type: String, default: '' },
          at: Date,
          _id: false,
        },
      ],
      default: [],
    },
    rating: { type: Number, default: 0 }, // 0..5
    resumeUrl: { type: String, default: '' },
    notes: { type: String, default: '' },
    appliedOn: { type: Date, default: Date.now },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

candidateSchema.index({ jobPostId: 1, stage: 1 });

const Candidate = mongoose.model('Candidate', candidateSchema);
export default Candidate;
