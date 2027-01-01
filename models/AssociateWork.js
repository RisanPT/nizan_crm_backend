import mongoose from 'mongoose';

// ONE ASSOCIATE ON ONE BOOKING, and the fee agreed for THAT work (never a fixed rate on the person). The booking itself is not touched: its
// bride, dates, place and status are read from it. Rules: utils/associates.js.
const associateWorkSchema = new mongoose.Schema(
  {
    _id: { type: String }, // `${bookingId}_${associateId}`, so an associate is on a booking once
    bookingId: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true },
    associateId: { type: mongoose.Schema.Types.ObjectId, ref: 'Associate', required: true },
    // kept so a payment still reads when the booking or the person is gone
    associateName: { type: String, default: '' },
    clientName: { type: String, default: '' },
    bookingNumber: { type: String, default: '' },
    workDate: { type: String, default: '' }, // YYYY-MM-DD
    parts: { type: [String], default: [] },
    days: { type: [String], default: [] }, // [] = every day of the booking
    fee: { type: Number, default: null, min: 0 }, // null = not agreed yet
    feeChecked: { type: Boolean, default: false }, // Accounts set, corrected or paid it: the CRM cannot change it any more
    feeBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }, // who typed it, told when Accounts rejects it
    feeNote: { type: String, default: '' },
    billImage: { type: String, default: '' }, // the associate's own bill, or a photo of it
    // Accounts approved a smaller amount as final: what was asked before (else null)
    askedFee: { type: Number, default: null },
    // Accounts' answer to the fee as it stands: rejected, with why ('' = not rejected; approving is a payment)
    decision: { status: { type: String, enum: ['', 'rejected'], default: '' }, note: { type: String, default: '' }, byName: { type: String, default: '' }, at: { type: Date, default: null } },
    history: [{ _id: false, action: String, from: Number, to: Number, note: String, byName: String, at: Date }],
    // The payments. The MONEY is the AdminExpense each one points at (its amount and status), so the books and this list cannot disagree.
    payments: [
      {
        _id: false,
        expenseId: { type: mongoose.Schema.Types.ObjectId, ref: 'AdminExpense' },
        payoutId: { type: mongoose.Schema.Types.ObjectId, ref: 'ArtistPayout' }, // paid through Artist Payouts before this list existed
        amount: { type: Number, required: true },
        collectionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Collection' }, // kept by them from what the bride paid
        final: { type: Boolean }, // paid as the final amount, less than the fee asked (askedFee)
        requestId: { type: String, default: '' }, // the tap that made it: the same tap never pays twice
        at: { type: Date },
      },
    ],
    rev: { type: Number, default: 0 }, // goes up with every change to the fee or the payments
    createdByName: { type: String, default: '' },
    updatedByName: { type: String, default: '' },
  },
  { timestamps: true, autoCreate: false, autoIndex: false },
);

export default mongoose.model('AssociateWork', associateWorkSchema);
