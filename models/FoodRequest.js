import mongoose from 'mongoose';

// FOOD OUTSIDE THE RULES (the Excel's "Requests" sheet): a meal the schedule does not pay — "client delayed; travelled back late" —
// asked for one person on one day. Only APPROVED requests are added to her food (utils/scheduleFood.js summarise). Accounts adds and
// decides them on the Artist Food screen. Deciding is kept (who, when, a note); a decided request can be changed back to waiting.
const foodRequestSchema = new mongoose.Schema(
  {
    employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', default: null },
    person: { type: String, required: true, trim: true, maxlength: 80 },
    day: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ }, // the work day (IST)
    meal: { type: String, enum: ['breakfast', 'lunch', 'snacks', 'dinner', 'other'], required: true },
    reason: { type: String, required: true, trim: true, maxlength: 300 },
    amount: { type: Number, required: true, min: 0, max: 100000 },
    status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
    decisionNote: { type: String, default: '', trim: true, maxlength: 300 },
    decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    decidedByName: { type: String, default: '' },
    decidedAt: { type: Date, default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    createdByName: { type: String, default: '' },
  },
  { timestamps: true },
);
foodRequestSchema.index({ day: 1, status: 1 });
foodRequestSchema.index({ employeeId: 1, day: 1 });

const FoodRequest = mongoose.model('FoodRequest', foodRequestSchema);
export default FoodRequest;
