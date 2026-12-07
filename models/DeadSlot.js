import mongoose from 'mongoose';

// A DEAD SLOT found by the booking-intelligence sweep (services/bookingIntel.js): artist capacity that will go unsold unless someone acts.
//   team_slot  a team's free morning / evening slot within teamSlotWithinDays
//   quiet_day  a region with most of its slots free (isQuietDay)
//   late_freed a slot freed by a cancellation / postponement / date move / delete close to the event (FreedSlot)
// One record per key (day + kind + team / region / freed slot); the sweep keeps it current and closes it when it fills or the day passes.
//   status: open → offered (someone acted on it) → filled (booked) | filler (trial / shoot / training put in it) | expired (day passed)
//           | merged (a team slot folded into its region's quiet day — the quiet day is the one to work)
const noteSchema = new mongoose.Schema(
  {
    at: { type: Date, default: Date.now },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    byName: { type: String, default: '' },
    action: { type: String, enum: ['offered', 'filler', 'note', 'reopened'], default: 'note' },
    text: { type: String, default: '', maxlength: 500 },
  },
  { _id: false },
);

const deadSlotSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    kind: { type: String, enum: ['team_slot', 'quiet_day', 'late_freed'], required: true },
    day: { type: String, required: true }, // 'YYYY-MM-DD' (IST)
    half: { type: String, enum: ['', 'morning', 'evening'], default: '' },
    regionId: { type: String, default: '' },
    regionName: { type: String, default: '' },
    teamId: { type: String, default: '' },
    teamName: { type: String, default: '' },
    free: { type: Number, default: 0 },
    planned: { type: Number, default: 0 },
    window: { type: String, default: '' },
    hot: { type: Boolean, default: false },
    freedSlotId: { type: mongoose.Schema.Types.ObjectId, ref: 'FreedSlot', default: null },
    fromBookingId: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', default: null },
    status: { type: String, enum: ['open', 'offered', 'filled', 'filler', 'expired', 'merged'], default: 'open' },
    firstSeenAt: { type: Date, default: Date.now },
    lastSeenAt: { type: Date, default: Date.now },
    closedAt: { type: Date, default: null },
    notes: { type: [noteSchema], default: [] },
  },
  { timestamps: true },
);
deadSlotSchema.index({ status: 1, day: 1 });
deadSlotSchema.index({ day: 1, kind: 1 });

export default mongoose.model('DeadSlot', deadSlotSchema);
