import mongoose from 'mongoose';

// A SLOT FREED on a booked day (services/bookingIntel.js recordBookingChange): a booking was cancelled, postponed, moved to other dates,
// lost a package, or was deleted. One record per freed day-half. [leadDays] = how many days before the event it was freed — a slot freed
// close to the event is the hardest to sell again, so the dead-slot sweep raises it (kind late_freed). Kept for the KPIs ("late-freed
// slots resold"); written whatever the allocation mode.
const freedSlotSchema = new mongoose.Schema(
  {
    bookingId: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', default: null },
    bookingNumber: { type: String, default: '' },
    day: { type: String, required: true }, // 'YYYY-MM-DD' (IST)
    half: { type: String, enum: ['morning', 'evening'], required: true },
    regionId: { type: String, default: '' },
    districtId: { type: String, default: '' },
    pincode: { type: String, default: '' },
    package: { type: String, default: '' },
    cause: { type: String, enum: ['cancelled', 'postponed', 'other_status', 'moved', 'package_removed', 'deleted'], required: true },
    freedAt: { type: Date, default: Date.now },
    leadDays: { type: Number, default: null },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    byName: { type: String, default: '' },
  },
  { timestamps: true },
);
freedSlotSchema.index({ day: 1, freedAt: -1 });
freedSlotSchema.index({ bookingId: 1 });

export default mongoose.model('FreedSlot', freedSlotSchema);
