import mongoose from 'mongoose';

// An AUSPICIOUS (muhurtham) wedding day, kept by hand each year (Implementation Guide decision 29). Demand bunches on these days, so the
// booking-intelligence forecast marks them and never calls them quiet early.
const auspiciousDaySchema = new mongoose.Schema(
  {
    day: { type: String, required: true, unique: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    name: { type: String, default: '', trim: true, maxlength: 120 },
    note: { type: String, default: '', trim: true, maxlength: 300 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

export default mongoose.model('AuspiciousDay', auspiciousDaySchema);
