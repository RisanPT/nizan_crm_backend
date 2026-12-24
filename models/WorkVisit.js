import mongoose from 'mongoose';

// One lead artist's work day on a booking — the day-of flow (utils/workVisit.js): Start Trip → arrival code → timer → Complete →
// instant review → completion code. Times are the server's, so the work time is known even when the phone changes or is offline.
// The codes (otp) are NEVER sent to staff screens: select: false, and staffView() leaves them out.

const gateSchema = new mongoose.Schema(
  {
    otp: { type: String, default: '', select: false },
    expiresAt: { type: Date, default: null },
    attempts: { type: Number, default: 0 },
    lockedUntil: { type: Date, default: null },
  },
  { _id: false }
);

const sendSchema = new mongoose.Schema(
  {
    via: { type: String, enum: ['email', 'whatsapp'], required: true },
    ok: { type: Boolean, default: false },
    error: { type: String, default: '' },
    at: { type: Date, default: Date.now },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { _id: false }
);

const bypassSchema = new mongoose.Schema(
  {
    reason: { type: String, enum: ['no_mobile', 'no_share', 'trust', 'other'], required: true },
    note: { type: String, default: '' },
    at: { type: Date, default: Date.now },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    byName: { type: String, default: '' },
  },
  { _id: false }
);

const workVisitSchema = new mongoose.Schema(
  {
    booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true, index: true },
    bookingNumber: { type: String, default: '' },
    customerName: { type: String, default: '' },
    day: { type: String, required: true }, // IST 'YYYY-MM-DD'
    leadId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', required: true, index: true },
    leadName: { type: String, default: '' },
    packages: { type: [String], default: [] },
    // a non-paying work (complimentary / influencer / marketing shoot): no codes, no review
    noCodes: { type: Boolean, default: false },

    tripStartedAt: { type: Date, default: null },
    startedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    // started while already at the venue (Start Trip pressed late): travel time unknown
    startedAtVenue: { type: Boolean, default: false },
    arrivalGate: { type: gateSchema, default: () => ({}) },
    arrivalSends: { type: [sendSchema], default: [] },
    lastArrivalWhatsAppAt: { type: Date, default: null },
    arrivalWhatsAppCount: { type: Number, default: 0 },
    arrivedAt: { type: Date, default: null }, // the work timer starts here
    arrivalBypass: { type: bypassSchema, default: undefined },

    completeRequestedAt: { type: Date, default: null },
    paymentMode: { type: String, enum: ['', 'cash', 'upi', 'later', 'none'], default: '' },
    reviewToken: { type: String, default: undefined, select: false },
    reviewSends: { type: [sendSchema], default: [] },
    lastReviewWhatsAppAt: { type: Date, default: null },
    reviewWhatsAppCount: { type: Number, default: 0 },
    review: {
      artistRating: { type: Number, default: 0 },
      makeupRating: { type: Number, default: 0 },
      note: { type: String, default: '' },
      submittedAt: { type: Date, default: null },
      ip: { type: String, default: '' },
      userAgent: { type: String, default: '' },
    },
    completionGate: { type: gateSchema, default: () => ({}) },
    closedAt: { type: Date, default: null },
    completionBypass: { type: bypassSchema, default: undefined },
  },
  { timestamps: true }
);

workVisitSchema.index({ booking: 1, day: 1, leadId: 1 }, { unique: true });
workVisitSchema.index({ reviewToken: 1 }, { unique: true, sparse: true });
workVisitSchema.index({ day: 1 });

const WorkVisit = mongoose.model('WorkVisit', workVisitSchema);

export default WorkVisit;
