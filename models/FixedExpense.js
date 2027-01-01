import mongoose from 'mongoose';

// A cost that comes back every month (or every 2, 3, 6 or 12 months): rent, electricity, internet, insurance… (Administrative Expenses →
// Fixed expenses, 2026-12-31). It is a FORECAST only: nothing here is in the books. The real bill is still recorded as an AdminExpense,
// and that is what shows a month as paid. Rules: utils/fixedExpenses.js.
const fixedExpenseSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    department: { type: String, default: 'General', trim: true },
    expenseHead: { type: String, required: true, trim: true }, // the code of an expense ledger, as on AdminExpense
    vendor: { type: String, default: '', trim: true }, // who is paid; a bill with the same head and vendor counts by itself
    // 'fixed' = the same amount every time; 'average' = the average of the last 3 bills (the typed amount until there are bills)
    basis: { type: String, enum: ['fixed', 'average'], default: 'fixed' },
    // The amount and the month it counts from, oldest first: a rent rise adds a row, so the months before keep what they were.
    rates: [{ _id: false, from: { type: String, required: true }, amount: { type: Number, required: true, min: 0 } }],
    // One month's own amount (0 = not due that month).
    overrides: [{ _id: false, month: { type: String, required: true }, amount: { type: Number, required: true, min: 0 } }],
    everyMonths: { type: Number, enum: [1, 2, 3, 6, 12], default: 1 },
    dueDay: { type: Number, min: 1, max: 31, default: 1 }, // 29–31 = the last day in a shorter month
    startMonth: { type: String, required: true }, // 'YYYY-MM'
    endMonth: { type: String, default: '' }, // 'YYYY-MM', '' = goes on
    notes: { type: String, default: '', trim: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    createdByName: { type: String, default: '' },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updatedByName: { type: String, default: '' },
  },
  // the collection is made by the first fixed expense somebody saves, not by starting the server
  { timestamps: true, autoCreate: false, autoIndex: false },
);

export default mongoose.model('FixedExpense', fixedExpenseSchema);
