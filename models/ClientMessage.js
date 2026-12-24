import mongoose from 'mongoose';

// One journey message to a client (utils/clientJourney.js): the T-30 verification, the 48 h greeting, the live "on the way / started /
// completed" updates. One row per booking + kind + key (key = the first event day for the scheduled ones — a new day is a new
// message — and the work visit's id for the live ones), so nothing is sent twice. The verification's link token is never sent to
// staff screens.

const sendSchema = new mongoose.Schema(
  {
    via: { type: String, enum: ['email', 'whatsapp'], required: true },
    ok: { type: Boolean, default: false },
    error: { type: String, default: '' },
    at: { type: Date, default: Date.now },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { _id: false }
);

const clientMessageSchema = new mongoose.Schema(
  {
    booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true, index: true },
    kind: { type: String, enum: ['verification', 'details_reminder', 'greeting', 'on_the_way', 'work_started', 'work_completed'], required: true },
    key: { type: String, required: true },
    // sending = claimed by a run; sent = at least one way reached her; failed = none did (retried a few times)
    status: { type: String, enum: ['sending', 'sent', 'failed'], default: 'sending' },
    attempts: { type: Number, default: 0 },
    lastTriedAt: { type: Date, default: null },
    sends: { type: [sendSchema], default: [] },
    updated: { type: Boolean, default: false }, // a verification sent again after the date changed
    token: { type: String, default: undefined, select: false },
    response: {
      answer: { type: String, enum: ['', 'correct', 'change'], default: '' },
      note: { type: String, default: '' },
      at: { type: Date, default: null },
      ip: { type: String, default: '' },
    },
    caseId: { type: mongoose.Schema.Types.ObjectId, ref: 'CrmCase', default: null },
  },
  { timestamps: true }
);

clientMessageSchema.index({ booking: 1, kind: 1, key: 1 }, { unique: true });
clientMessageSchema.index({ token: 1 }, { unique: true, sparse: true });
clientMessageSchema.index({ status: 1, lastTriedAt: 1 });

const ClientMessage = mongoose.model('ClientMessage', clientMessageSchema);

export default ClientMessage;
