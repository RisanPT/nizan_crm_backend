import mongoose from 'mongoose';
import { moneyAccountFields } from '../utils/moneyAccount.js';

const collectionSchema = mongoose.Schema(
  {
    // A collection attaches to EITHER a booking OR a trial (validated in the
    // controller). Both are optional at the schema level so trial payments can
    // be recorded without a booking.
    bookingId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Booking',
      default: null,
    },
    trialId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Trial',
      default: null,
    },
    // Who brought it in: an artist / staff member, or an associate (an outside artist, not an employee) — one of the two.
    employeeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Employee',
      default: null,
      required: [function needsArtist() { return !this.associateId; }, 'Please specify the artist'],
    },
    // Entered by Accounts only. The name is kept so the entry still reads if they are removed.
    associateId: { type: mongoose.Schema.Types.ObjectId, ref: 'Associate', default: null },
    associateName: { type: String, default: '', trim: true },
    // The part of [amount] the associate kept as their fee (0 = handed over in full), and its entry in the books: an Associate Expenses
    // payment of that work, written when the collection is verified (services/associatePayments.js).
    feeKept: { type: Number, default: 0, min: 0 },
    feeExpenseId: { type: mongoose.Schema.Types.ObjectId, ref: 'AdminExpense', default: null },
    amount: {
      type: Number,
      required: [true, 'Please add an amount'],
      min: 0,
    },
    date: {
      type: Date,
      required: true,
      default: Date.now,
    },
    paymentMode: {
      type: String,
      enum: ['cash', 'upi', 'bank_transfer', 'other'],
      default: 'cash',
    },
    notes: {
      type: String,
      default: '',
      trim: true,
    },
    status: {
      type: String,
      enum: ['pending', 'verified', 'rejected'],
      default: 'pending',
    },
    verifiedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    verifiedAt: {
      type: Date,
      default: null,
    },
    attachmentUrl: {
      type: String,
      default: null,
    },
    ocrAmountFound: {
      type: Number,
      default: null,
    },
    ocrStatus: {
      type: String,
      enum: ['match', 'mismatch', 'skipped', 'pending'],
      default: 'pending',
    },
    ocrRawText: {
      type: String,
      default: '',
    },
    // Bank / cash account chosen when Accounts verified it.
    ...moneyAccountFields,
  },
  {
    timestamps: true,
  }
);

// the Accounts lists: newest first, narrowed by status / artist / month
collectionSchema.index({ date: -1 });
collectionSchema.index({ status: 1, date: -1 });
collectionSchema.index({ employeeId: 1, date: -1 });

const Collection = mongoose.model('Collection', collectionSchema);

export default Collection;
