import mongoose from 'mongoose';
import { stampOfferSent } from '../utils/hrStamps.js';
import { letterSectionSchema } from './OfferLetterTemplate.js';

export const OFFER_STATUSES = ['draft', 'sent', 'accepted', 'declined', 'withdrawn'];

// An offer extended to a candidate. On acceptance the recruitment controller
// creates the Employee (and kicks off onboarding) and links employeeId here.
const offerSchema = new mongoose.Schema(
  {
    candidateId: { type: mongoose.Schema.Types.ObjectId, ref: 'Candidate', required: true },
    candidateName: { type: String, default: '' },
    jobPostId: { type: mongoose.Schema.Types.ObjectId, ref: 'JobPost', default: null },
    designation: { type: String, default: '' },
    designationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Designation', default: null },
    department: { type: String, default: '' },
    salary: { type: Number, default: 0 }, // monthly net / ctc
    basicSalary: { type: Number, default: 0 },
    hra: { type: Number, default: 0 },
    incentive: { type: Number, default: 0 },
    incentiveNote: { type: String, default: '' },
    reportingTo: { type: String, default: 'HR Manager' },
    // 0 = no probation (2026-12-16; HR picks 0/1/2/3/6 per offer).
    probationMonths: { type: Number, default: 3, min: 0 },
    // Printed as "After probation your salary will be revised to …" (0 = not shown).
    salaryAfterProbation: { type: Number, default: 0 },
    // One per line. A line starting with "- " is a bullet under the heading above it (2026-12-16).
    responsibilities: [{ type: String }],
    // This offer's own letter layout (2026-12-23): a copy of HR's template taken when the offer is
    // created, so later template changes never alter it. Empty = the app's standard layout.
    letterSections: { type: [letterSectionSchema], default: [] },
    letterCustomized: { type: Boolean, default: false },
    joiningDate: { type: Date, default: null },
    status: { type: String, enum: OFFER_STATUSES, default: 'draft' },
    letterUrl: { type: String, default: '' },
    notes: { type: String, default: '' },
    employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', default: null },
    decidedAt: { type: Date, default: null },
    // Stamped by the server when the offer is first marked sent / when the candidate did not turn up after accepting
    // (HR metrics, 2026-12-18).
    sentAt: { type: Date, default: null },
    noShowAt: { type: Date, default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

offerSchema.pre('save', async function stampOfferDates() {
  stampOfferSent(this);
});

const Offer = mongoose.model('Offer', offerSchema);
export default Offer;
