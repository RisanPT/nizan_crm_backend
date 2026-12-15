import mongoose from 'mongoose';

// BOOKING INTELLIGENCE settings (one record — services/bookingIntel.js). Every value is a default for the owner to sign (Implementation
// Guide, decisions 17–30); utils/bookingIntel.js normalizeIntelSettings keeps them in range. Changed by managers, the CRM Head, the
// Artist Head and the Sales Manager (utils/bookingIntelAccess.js).
const bookingIntelSettingsSchema = new mongoose.Schema(
  {
    singleton: { type: String, default: 'booking-intel', unique: true },
    watchDays: { type: Number, default: 60 },
    actDays: { type: Number, default: 30 },
    lastMinuteDays: { type: Number, default: 7 },
    teamSlotWithinDays: { type: Number, default: 30 },
    quietShare: { type: Number, default: 0.6 },
    quietWithinDays: { type: Number, default: 45 },
    lateQuietShare: { type: Number, default: 0.5 },
    lateQuietWithinDays: { type: Number, default: 14 },
    lateFreedDays: { type: Number, default: 21 },
    lateFreedHotDays: { type: Number, default: 7 },
    lastSlotsMax: { type: Number, default: 2 },
    lastSlotsShare: { type: Number, default: 0.2 },
    fillingShare: { type: Number, default: 0.5 },
    rates: {
      Hot: { type: Number, default: 0.5 },
      Warm: { type: Number, default: 0.25 },
      Nurture: { type: Number, default: 0.1 },
      Cold: { type: Number, default: 0 },
    },
    learnRates: { type: Boolean, default: true },
    minLeadsToLearn: { type: Number, default: 30 },
    countTrials: { type: Boolean, default: true },
    // notifications to sales / CRM / marketing about slots freed late and quiet days — off until the owner switches them on
    alertsOn: { type: Boolean, default: false },
    offerCooldownDays: { type: Number, default: 3 },
    // the last dead-slot sweep (one at a time, across processes)
    sweptAt: { type: Date, default: null },
    sweepingSince: { type: Date, default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updatedByName: { type: String, default: '' },
  },
  { timestamps: true },
);

export default mongoose.model('BookingIntelSettings', bookingIntelSettingsSchema);
