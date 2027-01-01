import mongoose from 'mongoose';

// AN ASSOCIATE: an outside or temporary artist who works a booking and is paid for that work (2026-12-31, the owner: "separate feature for
// associate management that do not effect the company employees"). Never an Employee: not in the Staff Directory, HR, attendance, payroll,
// leave or the food forecast, and no login. What they worked and earned is in AssociateWork. Rules: utils/associates.js.
const associateSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    phone: { type: String, default: '', trim: true },
    phoneKey: { type: String, default: '' }, // the last 10 digits: the same number typed another way is the same person
    parts: { type: [String], default: [] }, // what they usually do (Makeup, Hair, Saree draping, Other)
    place: { type: String, default: '', trim: true },
    notes: { type: String, default: '', trim: true },
    active: { type: Boolean, default: true }, // false = not offered for new works; their past works stay
    // Set when they were an "associate" staff record before this list existed: which one, and the team rows taken off the bookings.
    moved: {
      type: new mongoose.Schema(
        { employeeId: mongoose.Schema.Types.ObjectId, at: Date, byName: String, assignments: { type: [mongoose.Schema.Types.Mixed], default: [] } },
        { _id: false },
      ),
      default: undefined,
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    createdByName: { type: String, default: '' },
    updatedByName: { type: String, default: '' },
  },
  // the collection is made by the first associate somebody saves, not by starting the server
  { timestamps: true, autoCreate: false, autoIndex: false },
);

export default mongoose.model('Associate', associateSchema);
