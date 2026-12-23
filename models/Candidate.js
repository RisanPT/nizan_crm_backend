import mongoose from 'mongoose';
import { stampStage } from '../utils/hrStamps.js';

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
    // Every stage the candidate has been in, stamped by the server (HR metrics, 2026-12-18).
    // Older candidates have no history; metrics treat them as unknown, not as zero.
    stageHistory: {
      type: [{ stage: String, at: Date, _id: false }],
      default: [],
    },
    // Walk-in interview (HR metrics Phase 3, 2026-12-18). walkInCalledAt is stamped by the server the first
    // time a walk-in is scheduled; walkInDate is the day HR set.
    walkInCalledAt: { type: Date, default: null },
    walkInDate: { type: Date, default: null },
    walkInStatus: { type: String, enum: ['', 'scheduled', 'attended', 'no_show'], default: '' },
    rating: { type: Number, default: 0 }, // 0..5
    resumeUrl: { type: String, default: '' },
    notes: { type: String, default: '' },
    appliedOn: { type: Date, default: Date.now },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

candidateSchema.index({ jobPostId: 1, stage: 1 });

// Saves (create + edit) stamp the stage history. Bulk updates that bypass save push their own entry.
candidateSchema.pre('save', async function stampStageHistory() {
  stampStage(this);
});

const Candidate = mongoose.model('Candidate', candidateSchema);
export default Candidate;
