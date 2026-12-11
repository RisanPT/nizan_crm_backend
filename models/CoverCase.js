import mongoose from 'mongoose';

// A WORK THAT NEEDS ANOTHER ARTIST (2026-12-07) — opened when an artist's leave falls on a work she is on (its main artist or an
// assistant): an EMERGENCY leave at once, a planned one when it is approved. It closes when someone else is put on the work ("covered"),
// when CRM marks it handled, or by itself when the leave is cancelled, the work moves off her leave days, the booking is cancelled, or
// someone changes the artist on Manage Booking. Rules: utils/leaveCover.js; the work: services/leaveCover.js.

export const COVER_STATUSES = ['open', 'covered', 'closed'];
export const COVER_OUTCOMES = ['', 'covered', 'handled', 'leave_cancelled', 'work_moved', 'booking_cancelled', 'changed_on_booking'];

const coverDaySchema = new mongoose.Schema(
  {
    day: { type: String, required: true }, // YYYY-MM-DD (India time)
    start: { type: String, default: '' }, // HH:MM
    end: { type: String, default: '' },
    half: { type: String, default: 'morning' },
    timeSet: { type: Boolean, default: true },
    place: { type: String, default: '' },
  },
  { _id: false },
);

const coverCaseSchema = new mongoose.Schema(
  {
    leaveId: { type: mongoose.Schema.Types.ObjectId, ref: 'LeaveRequest', required: true },
    employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', required: true }, // the artist on leave
    employeeName: { type: String, default: '', trim: true },
    emergency: { type: Boolean, default: false },
    leaveReason: { type: String, default: '' },
    leaveFrom: { type: String, required: true }, // YYYY-MM-DD
    leaveTo: { type: String, required: true },
    halfDay: { type: String, default: 'none' },

    bookingId: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true },
    bookingNumber: { type: String, default: '' },
    customerName: { type: String, default: '' },
    unitKey: { type: String, required: true }, // 'b' or 'i:<package index>'
    label: { type: String, default: '' }, // the package
    role: { type: String, enum: ['lead', 'assistant'], required: true },
    days: { type: [coverDaySchema], default: [] }, // the package's days her leave hits
    otherDays: { type: [String], default: [] }, // its days outside the leave (whoever covers takes them too)
    firstDay: { type: String, required: true },
    lastDay: { type: String, required: true },

    status: { type: String, enum: COVER_STATUSES, default: 'open' },
    outcome: { type: String, enum: COVER_OUTCOMES, default: '' },
    coverEmployeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', default: null },
    coverName: { type: String, default: '' },
    closeNote: { type: String, default: '' },
    closedAt: { type: Date, default: null },
    decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    decidedByName: { type: String, default: '' },

    openedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    openedByName: { type: String, default: '' },

    // PHASE 2 (2026-12-07)
    // the client: the booking's phone (for "Tell the client" — a WhatsApp message CRM sends by hand) and when they were told
    clientPhone: { type: String, default: '' },
    clientToldAt: { type: Date, default: null },
    clientToldByName: { type: String, default: '' },
    // a driver / vehicle is on the work that day: fleet is told when the artist changes and re-checks the trip (who is picked up)
    fleet: {
      involved: { type: Boolean, default: false },
      driverName: { type: String, default: '' },
      vehicle: { type: String, default: '' },
      changedAt: { type: Date, default: null }, // the artist changed (covered) — fleet asked to re-check
      checkedAt: { type: Date, default: null },
      checkedByName: { type: String, default: '' },
    },
  },
  { timestamps: true },
);

// one case per leave, work package and person — opening again (a retried hook) finds the case already there
coverCaseSchema.index({ leaveId: 1, bookingId: 1, unitKey: 1, employeeId: 1 }, { unique: true });
coverCaseSchema.index({ status: 1, lastDay: 1 });
coverCaseSchema.index({ employeeId: 1, status: 1 });
coverCaseSchema.index({ 'fleet.involved': 1, lastDay: 1 });
coverCaseSchema.index({ createdAt: 1 });

export default mongoose.model('CoverCase', coverCaseSchema);
