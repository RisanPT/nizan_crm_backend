import mongoose from 'mongoose';

// What the bride fills in on her booking page (utils/bridalDetails.js, controllers/bridalDetailsController.js) — one per booking, kept
// apart from the Booking so a public page never writes to it. Her answers and photos wait for the CRM; `approved` is the copy the CRM
// approved, and only that (with the approved photos and the CRM's voice notes) reaches the artists. `version` goes up whenever what the
// artists see changes, so each artist checks it again (`checks`).

const oid = mongoose.Schema.Types.ObjectId;

const answersSchema = new mongoose.Schema(
  {
    days: {
      type: [
        new mongoose.Schema(
          { day: String, outfit: String, outfitNote: String, draping: String, getReady: String, place: String, mapUrl: String },
          { _id: false }
        ),
      ],
      default: [],
    },
    addons: {
      type: [new mongoose.Schema({ service: String, from: String, to: String, place: String, mapUrl: String }, { _id: false })],
      default: [],
    },
    extraPhone: { type: String, default: '' },
    extension: { type: String, default: '' },
    requirements: { type: String, default: '' },
  },
  { _id: false }
);

const photoSchema = new mongoose.Schema({
  kind: { type: String, enum: ['bride', 'outfit', 'ornaments', 'hair'], required: true },
  url: { type: String, required: true },
  publicId: { type: String, default: '' },
  status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
  reason: { type: String, default: '' },
  at: { type: Date, default: Date.now },
  reviewedAt: { type: Date, default: null },
  reviewedByName: { type: String, default: '' },
});

const voiceSchema = new mongoose.Schema({
  url: { type: String, required: true },
  publicId: { type: String, default: '' }, // to delete the file with the note
  durationMs: { type: Number, default: 0 },
  day: { type: String, default: '' }, // '' = the whole booking
  by: { type: oid, ref: 'User', default: null },
  byName: { type: String, default: '' },
  at: { type: Date, default: Date.now },
});

const bridalDetailsSchema = new mongoose.Schema(
  {
    booking: { type: oid, ref: 'Booking', required: true, unique: true },
    answers: { type: answersSchema, default: null },
    submittedAt: { type: Date, default: null },
    rev: { type: Number, default: 0 }, // one more each time she sends her answers
    approved: { type: answersSchema, default: null },
    approvedRev: { type: Number, default: 0 },
    approvedAt: { type: Date, default: null },
    approvedByName: { type: String, default: '' },
    photos: { type: [photoSchema], default: [] },
    uploads: { type: Number, default: 0 }, // every upload ever, removed ones too (a cap on the public link)
    voices: { type: [voiceSchema], default: [] },
    version: { type: Number, default: 0 },
    checks: {
      type: [new mongoose.Schema({ employeeId: oid, name: String, version: Number, at: Date }, { _id: false })],
      default: [],
    },
    confirmedKey: { type: String, default: '' }, // the first event day she confirmed the details for
    confirmedAt: { type: Date, default: null },
    requests: {
      type: [
        new mongoose.Schema(
          { kind: String, topic: String, note: String, caseId: { type: oid, ref: 'CrmCase', default: null }, at: Date },
          { _id: false }
        ),
      ],
      default: [],
    },
    toldAt: { type: Date, default: null }, // when the CRM was last told that something is waiting
  },
  { timestamps: true }
);

export default mongoose.models.BridalDetails || mongoose.model('BridalDetails', bridalDetailsSchema);
