import mongoose from 'mongoose';
import AdminExpense, { ADMIN_PAYMENT_METHODS } from '../models/AdminExpense.js';
import { holdForLeadership, mustGoToLeadership } from '../controllers/adminExpenseController.js';
import { postDoc, safePost, unpostDoc } from './posting.js';
import { withdrawFor } from './decisions.js';
import { changeHeld, dropPayment, holdPayment, worksOfBookings } from './associates.js';
import * as A from '../utils/associates.js';

// PAYING AN ASSOCIATE'S FEE: the entry in the books (Associate Expenses, head ASC-01), made when Accounts approves the fee
// (controllers/associatesController.js) or when a collection out of which the associate kept the fee is verified
// (controllers/collectionController.js). The amount is always held on the work first (holdPayment), so it is never paid twice.

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const nameOf = (u) => String(u?.name ?? '').trim();

/** The Associate Expenses entry of one payment; not saved. [row] = the work (utils/associates.js workRows). */
export const feeExpense = ({ _id, row, amount, date, method, user, account = {}, ...rest }) =>
  new AdminExpense({
    ...(_id ? { _id } : {}),
    title: `Associate: ${row.associateName}, ${row.customerName}`, department: 'Operations', category: 'other', expenseHead: A.ASSOCIATE_HEAD, vendor: row.associateName,
    costTag: [row.customerName, row.bookingNumber].filter(Boolean).join(' · '), amount, date, paymentMethod: ADMIN_PAYMENT_METHODS.includes(method) ? method : 'other',
    createdBy: user?._id ?? null, status: 'approved', approvedBy: user?._id ?? null, approvedAt: new Date(), source: 'associate', associateWorkId: row.id, fixedOff: true,
    ...rest, ...account,
  });

/** Save an entry whose amount is already held: into the books, or to the CEO / Executive Director when it is above their limit → 'paid' |
 *  'waiting'. If it cannot be written, the held amount is given back. */
export const bookFee = async (expense, user, note) => {
  try {
    if ((await mustGoToLeadership(expense, expense.amount)) && (await holdForLeadership(expense, user, note))) return 'waiting';
    Object.assign(expense, { status: 'approved', approvedBy: user?._id ?? null, approvedAt: new Date() });
    await expense.save();
  } catch (e) {
    await AdminExpense.deleteOne({ _id: expense._id });
    await dropPayment(expense._id);
    throw e;
  }
  await safePost(() => postDoc('AdminExpense', expense.toObject(), user?._id ?? null));
  return 'paid';
};

/** Take a payment out of the books and off the work: the fee is pending again. */
export const unbookFee = async (expenseId, { user, reason = '' } = {}) => {
  const gone = await AdminExpense.findByIdAndDelete(expenseId);
  await dropPayment(expenseId, { byName: nameOf(user) || 'Accounts', note: reason });
  if (!gone) return;
  await withdrawFor('spend_expense', expenseId, { user, reason: 'The payment was taken back' }).catch(() => null);
  await safePost(() => unpostDoc('AdminExpense', expenseId));
};

// ── the fee an associate kept from what the bride paid ───────────────────────

const workOf = async (collection) =>
  (await worksOfBookings([collection.bookingId])).find((r) => r.associateId === idOf(collection.associateId) && !r.typed) ?? null;

/** Hold the fee kept out of [collection] on the associate's work (once; again after it was rejected) → an error message, or null. */
export const holdKeptFee = async (collection, user) => {
  if (!(collection.feeKept > 0)) return null;
  const held = await holdPayment({
    id: A.workId(collection.bookingId, collection.associateId), expenseId: collection.feeExpenseId, amount: collection.feeKept, collectionId: collection._id, byName: nameOf(user),
    note: 'Kept from the bride’s payment',
  });
  return held.refused ?? null;
};

/** The same, after checking it against the work and the amount collected: for a new or a changed collection. */
export const checkKeptFee = async (collection, kept) => A.keptRefusal({ row: await workOf(collection), amount: collection.amount, kept });

/** Accounts changes what they kept on a collection that is not in the books. It sets feeKept / feeExpenseId on [collection] (not saved here) →
 *  an error message, or null. A rejected collection holds nothing until it is verified. */
export const changeKeptFee = async (collection, kept, user) => {
  const before = collection.feeKept ?? 0;
  const id = A.workId(collection.bookingId, collection.associateId);
  const held = collection.status === 'pending';
  if (held && before > 0 && kept > 0) {
    const no = await changeHeld({ id, expenseId: collection.feeExpenseId, amount: kept, byName: nameOf(user) });
    if (!no) collection.feeKept = kept;
    return no;
  }
  if (kept === 0) {
    if (held) await releaseKeptFee(collection, user, 'They handed over the full amount');
    collection.set({ feeKept: 0, feeExpenseId: null });
    return null;
  }
  if (!held) {
    collection.set({ feeKept: kept, feeExpenseId: collection.feeExpenseId ?? new mongoose.Types.ObjectId() });
    return null;
  }
  collection.set({ feeKept: kept, feeExpenseId: new mongoose.Types.ObjectId() });
  return (await checkKeptFee(collection, kept)) ?? holdKeptFee(collection, user);
};

/** The collection is verified: the fee they kept goes into the books, out of the account the collection went into. */
export const bookKeptFee = async (collection, user) => {
  if (!(collection.feeKept > 0)) return;
  const account = { moneyAccount: collection.moneyAccount, ledgerAccount: collection.ledgerAccount, paymentRef: collection.paymentRef ?? '' };
  const date = collection.verifiedAt ?? collection.date;
  const method = collection.paymentMode;
  const there = await AdminExpense.findById(collection.feeExpenseId);
  if (there) {
    // verified again, into another account or on another day: the fee follows it
    Object.assign(there, { ...account, date, paymentMethod: method });
    await there.save();
    await safePost(() => postDoc('AdminExpense', there.toObject(), user?._id ?? null));
    return;
  }
  const row = await workOf(collection);
  await bookFee(
    feeExpense({
      _id: collection.feeExpenseId, row, amount: collection.feeKept, date, method, user, account, associateCollectionId: collection._id, receiptImage: collection.attachmentUrl ?? '',
      notes: `Kept from the payment of ₹${Number(collection.amount).toLocaleString('en-IN')} collected from the bride`,
    }),
    user,
    'Kept from a collection',
  );
};

/** The collection was rejected, changed or deleted: nothing was kept from it. */
export const releaseKeptFee = async (collection, user, reason) => {
  if (collection.feeExpenseId) await unbookFee(collection.feeExpenseId, { user, reason });
};
