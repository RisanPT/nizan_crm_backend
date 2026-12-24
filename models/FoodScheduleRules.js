import mongoose from 'mongoose';

// THE FOOD-BY-SCHEDULE RULES (one record; utils/scheduleFood.js): when a work earns breakfast, lunch, a snack or dinner, and the travel
// minutes added to a work's end for "back at the hostel". The rates are the food allowance per head (models/FoodAllowance.js).
// Finance changes them on the Artist Food screen; with no record the user's Excel rules apply (DEFAULT_FOOD_RULES).
const HM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const time = (def) => ({ type: String, default: def, match: HM });

const foodScheduleRulesSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'default', unique: true },
    breakfastFrom: time('00:00'),
    breakfastUpTo: time('06:00'),
    lunchCutoff: time('13:00'),
    snackFrom: time('16:00'),
    snackUntil: time('19:00'),
    dinnerFrom: time('20:00'),
    travelMinutes: { type: Number, default: 0, min: 0, max: 600 },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updatedByName: { type: String, default: '' },
  },
  { timestamps: true },
);

const FoodScheduleRules = mongoose.model('FoodScheduleRules', foodScheduleRulesSchema);
export default FoodScheduleRules;
