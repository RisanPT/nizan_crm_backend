import mongoose from 'mongoose';

// WHO A NAME TYPED IN A BOOKING'S "TEMPORARY STAFF" BOX IS. One row per name (its letters only — utils/tempStaffNames.js keyOf): the
// associate it means, or null for "not a name". The text in the bookings is never changed.
const associateTypedNameSchema = new mongoose.Schema(
  {
    _id: { type: String }, // the name's key
    name: { type: String, default: '' }, // as it was typed
    associateId: { type: mongoose.Schema.Types.ObjectId, ref: 'Associate', default: null },
    byName: { type: String, default: '' },
  },
  { timestamps: true, autoCreate: false, autoIndex: false },
);

export default mongoose.model('AssociateTypedName', associateTypedNameSchema);
