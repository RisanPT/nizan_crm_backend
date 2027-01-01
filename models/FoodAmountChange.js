import mongoose from 'mongoose';

// A FOOD AMOUNT CHANGED BY HAND (the Forecast's split-up window, 2027-01-01): Accounts typed another amount, with a reason, for ONE
// person's meal on ONE work. It replaces the amount of the rules only while the rules still give that meal there
// (utils/scheduleFood.js foodForJobs). amount null = back to the rules; the record stays, so `history` always says who changed what.
const change = {
  amount: { type: Number, default: null, min: 0, max: 100000 }, // null = the rules' amount
  ruleAmount: { type: Number, default: null }, // what the rules gave when it was changed (null = no rate was set)
  reason: { type: String, default: '', trim: true, maxlength: 300 },
};
const foodAmountChangeSchema = new mongoose.Schema(
  {
    _id: { type: String }, // changeKey(): booking | day | person | meal, so a meal can never have two
    bookingId: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true },
    day: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ }, // the work day (IST)
    personKey: { type: String, required: true, maxlength: 120 }, // the employee's id, or n:<name> for someone with no record
    person: { type: String, default: '', trim: true, maxlength: 80 },
    meal: { type: String, enum: ['breakfast', 'lunch', 'snacks', 'dinner'], required: true },
    ...change,
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updatedByName: { type: String, default: '' },
    history: [{ _id: false, ...change, byName: { type: String, default: '' }, at: { type: Date, default: Date.now } }],
  },
  // the collection is made by the first amount somebody changes, not by starting the server
  { timestamps: true, autoCreate: false, autoIndex: false },
);

export default mongoose.model('FoodAmountChange', foodAmountChangeSchema);
