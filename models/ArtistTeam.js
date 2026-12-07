import mongoose from 'mongoose';

// An in-house ARTIST TEAM for the smart booking allocation (utils/artistAllocation.js): its main artist (the lead put on a work), her
// assistants, where she prefers to work, where she sits in the rotation, and her slots a day (2 morning + 1 evening by default).
// Set up on the CRM's Artist Management screen (routes/artistTeamRoutes.js). Kept apart from Employee: the team is the CRM's to arrange,
// while the employee record belongs to HR.
const artistTeamSchema = new mongoose.Schema(
  {
    name: { type: String, default: '', trim: true, maxlength: 80 },
    leadEmployeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', required: true },
    assistantEmployeeIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Employee' }], default: [] },
    rotationOrder: { type: Number, default: 0 },
    active: { type: Boolean, default: true },
    slots: {
      morning: { type: Number, default: 2, min: 0, max: 4 },
      evening: { type: Number, default: 1, min: 0, max: 4 },
    },
    extraAllowed: { type: Boolean, default: true }, // may take an EXTRA (4th) slot on a peak day
    // The region the team works in (Calicut, Kochi…) — automatic allocation gives her new works only in this region (2026-12-02).
    // Empty = the main artist's region in HR (services/artistTeams.js loadTeams).
    regionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Region', default: null },
    preferredDistrictIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'District' }], default: [] },
    preferredPincodes: { type: [String], default: [] },
    // Where she starts her day (home or studio) — the first work of her day goes to the nearest free team when the base rule is on
    // (AllocationSettings.baseLocation). Placed when saved (services/artistTeams.js): from a map link, else the pincode's centre. Only
    // the distance is ever shown to sales, never the place.
    base: {
      pincode: { type: String, default: '' },
      mapUrl: { type: String, default: '', maxlength: 500 },
      lat: { type: Number, default: null },
      lng: { type: Number, default: null },
      precision: { type: String, enum: ['pin', 'pincode', ''], default: '' },
      label: { type: String, default: '', maxlength: 120 },
      setAt: { type: Date, default: null },
    },
    notes: { type: String, default: '', trim: true, maxlength: 500 },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updatedByName: { type: String, default: '' },
  },
  { timestamps: true },
);

// one active team per main artist
artistTeamSchema.index({ leadEmployeeId: 1 }, { unique: true, partialFilterExpression: { active: true } });
artistTeamSchema.index({ active: 1, rotationOrder: 1 });

export default mongoose.model('ArtistTeam', artistTeamSchema);
