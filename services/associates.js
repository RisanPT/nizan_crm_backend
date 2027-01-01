import Associate from '../models/Associate.js';
import AssociateWork from '../models/AssociateWork.js';
import AssociateTypedName from '../models/AssociateTypedName.js';
import AdminExpense from '../models/AdminExpense.js';
import ArtistPayout from '../models/ArtistPayout.js';
import Booking from '../models/Booking.js';
import Collection from '../models/Collection.js';
import { istDayKey, istEnd, istStart } from '../utils/istDate.js';
import { toPaise, toRupees } from '../utils/expenseAllocation.js';
import * as A from '../utils/associates.js';

// ASSOCIATES — the database half; the rules are in utils/associates.js. Nothing here reads or writes an employee.

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
export const BOOKING_FIELDS =
  'bookingNumber customerName service status serviceStart selectedDates bookingItems.service bookingItems.selectedDates district region temporaryStaffDetails tempStaffConverted';

/** Map(payment id → its record) for the payments of [works]. */
export const recordsOf = async (works) => {
  const all = works.flatMap((w) => w.payments ?? []);
  const expenses = all.map((p) => p.expenseId).filter(Boolean);
  const payouts = all.map((p) => p.payoutId).filter(Boolean);
  const [e, p] = await Promise.all([
    expenses.length ? AdminExpense.find({ _id: { $in: expenses } }).select('status amount date paymentMethod paymentRef receiptImage').lean() : [],
    payouts.length ? ArtistPayout.find({ _id: { $in: payouts } }).select('status amount date paidAt paymentMode paymentRef').lean() : [],
  ]);
  const records = new Map([...e, ...p.map((x) => ({ ...x, date: x.paidAt ?? x.date }))].map((x) => [idOf(x), x]));
  // kept from a collection Accounts has not verified yet: not in the books, but not to be paid again either
  const kept = all.filter((x) => x.collectionId && !records.has(idOf(x.expenseId)));
  if (kept.length) {
    const open = await Collection.find({ _id: { $in: kept.map((x) => x.collectionId) }, status: 'pending' }).select('date paymentMode attachmentUrl').lean();
    const byId = new Map(open.map((c) => [idOf(c), c]));
    for (const x of kept) {
      const c = byId.get(idOf(x.collectionId));
      if (c) records.set(idOf(x.expenseId), { status: 'pending', unverified: true, amount: x.amount, date: c.date, paymentMethod: c.paymentMode, receiptImage: c.attachmentUrl ?? '' });
    }
  }
  return records;
};

/** Map(work id → what that associate collected from the bride, oldest first); rejected collections are left out. */
const collectedBy = async (works) => {
  const by = new Map();
  if (!works.length) return by;
  const list = await Collection.find({ bookingId: { $in: [...new Set(works.map((w) => idOf(w.bookingId)))] }, associateId: { $ne: null }, status: { $ne: 'rejected' } })
    .select('bookingId associateId amount feeKept status date paymentMode').sort({ date: 1 }).lean();
  for (const c of list) {
    const k = A.workId(c.bookingId, c.associateId);
    by.set(k, [...(by.get(k) ?? []), { id: idOf(c), amount: c.amount, kept: c.feeKept ?? 0, status: c.status, day: c.date ? istDayKey(new Date(c.date)) : '', mode: c.paymentMode ?? '' }]);
  }
  return by;
};

export const peopleMap = async () => new Map((await Associate.find().select('name phone parts place notes active').lean()).map((a) => [idOf(a), a]));
export const choicesMap = async () => new Map((await AssociateTypedName.find().select('associateId').lean()).map((c) => [c._id, idOf(c.associateId) || null]));

/** Every associate work (and typed name) whose booking's first day is in [from, to]. */
export const worksBetween = async (from, to) => {
  const [bookings, people, choices] = await Promise.all([
    Booking.find({ serviceStart: { $gte: istStart(from), $lte: istEnd(to) } }).select(BOOKING_FIELDS).lean(),
    peopleMap(),
    choicesMap(),
  ]);
  const works = bookings.length ? await AssociateWork.find({ bookingId: { $in: bookings.map((b) => b._id) } }).lean() : [];
  // paid for a booking that was deleted since: the money went out, so it stays listed
  const mayBeGone = await AssociateWork.find({ 'payments.0': { $exists: true }, workDate: { $gte: from, $lte: to }, bookingId: { $nin: bookings.map((b) => b._id) } }).lean();
  if (mayBeGone.length) {
    const there = new Set((await Booking.find({ _id: { $in: mayBeGone.map((w) => w.bookingId) } }).select('_id').lean()).map(idOf));
    works.push(...mayBeGone.filter((w) => !there.has(idOf(w.bookingId))));
  }
  const [records, collected] = await Promise.all([recordsOf(works), collectedBy(works)]);
  return A.workRows({ bookings, works, people, choices, records, collected });
};

/** The rows of these bookings only, typed names included → [] when there is none. */
export const worksOfBookings = async (bookingIds) => {
  if (!bookingIds.length) return [];
  const [bookings, works, people, choices] = await Promise.all([
    Booking.find({ _id: { $in: bookingIds } }).select(BOOKING_FIELDS).lean(),
    AssociateWork.find({ bookingId: { $in: bookingIds } }).lean(),
    peopleMap(),
    choicesMap(),
  ]);
  const [records, collected] = await Promise.all([recordsOf(works), collectedBy(works)]);
  return A.workRows({ bookings, works, people, choices, records, collected });
};

/** Who comes from outside, for the artists of the same work: booking id → [{ name, phone, parts, days }] (no money, no typed names). */
export const outsideTeams = async (bookingIds) => {
  const by = new Map();
  for (const w of await worksOfBookings(bookingIds)) {
    if (w.typed || w.state === 'settle') continue;
    by.set(w.bookingId, [...(by.get(w.bookingId) ?? []), { name: w.associateName, phone: w.phone, parts: w.parts, days: w.days }]);
  }
  return by;
};

/** For the CRM weekly report: associates' works in [from, to] as utils/associateWorks.js workRows gives them. */
export const outsideWorks = async (from, to) => A.asOutsideWorks(await worksBetween(from, to));

/** For Work Profit: [{ bookingId, cost, checked }] — cost in rupees, checked = Accounts set or paid it. */
export const associateCosts = async (bookingIds) => {
  const works = bookingIds.length ? await AssociateWork.find({ bookingId: { $in: bookingIds } }).lean() : [];
  if (!works.length) return [];
  const records = await recordsOf(works);
  return works
    .map((w) => {
      const money = A.moneyOf(w, records);
      return { bookingId: idOf(w.bookingId), cost: toRupees(A.costOf(w, money)), checked: w.feeChecked === true || money.paid > 0 };
    })
    .filter((x) => x.cost > 0);
};

/** Forget the payment an expense stood for (it was deleted, taken back, or never written). If it was paid as a smaller final amount, the
 *  fee goes back to what was asked. [byName] = somebody did it on purpose, so the history says so. */
export const dropPayment = async (expenseId, { byName = '', note = '' } = {}) => {
  for (let i = 0; i < 5; i += 1) {
    const w = await AssociateWork.findOne({ 'payments.expenseId': expenseId }).lean();
    if (!w) return;
    const gone = w.payments.find((p) => idOf(p.expenseId) === idOf(expenseId));
    const back = gone.final && w.askedFee != null ? { fee: w.askedFee, askedFee: null } : {};
    const done = await AssociateWork.updateOne(
      { _id: w._id, rev: w.rev },
      {
        $pull: { payments: { expenseId } }, $inc: { rev: 1 }, $set: { ...back, ...(byName ? { updatedByName: byName } : {}) },
        ...(byName ? { $push: A.pushHistory(A.historyLine({ action: 'taken_back', from: gone.amount, note, byName })) } : {}),
      },
    );
    if (done.modifiedCount === 1) return;
  }
  throw new Error('Somebody else is changing this work. Try again.');
};

/**
 * Hold [amount] on a work before its expense is written, so two people (or two taps) can never pay the same money.
 *   final         this is the whole fee from now on, though less than what was asked ([note] says why)
 *   collectionId  the associate kept it from this collection
 * → { ok, already } or { refused: message }
 */
export const holdPayment = async ({ id, expenseId, amount, requestId = '', byName, collectionId = null, final = false, note = '', tries = 3 }) => {
  for (let i = 0; i < tries; i += 1) {
    const w = await AssociateWork.findById(id).lean();
    if (!w) return { refused: 'This work was removed. Refresh the list.' };
    if (requestId && w.payments.some((p) => p.requestId === requestId)) return { ok: true, already: true };
    if (collectionId && w.payments.some((p) => idOf(p.collectionId) === idOf(collectionId))) return { ok: true, already: true };
    const money = A.moneyOf(w, await recordsOf([w]));
    if (A.isRejected(w)) return { refused: `${w.associateName}, ${w.clientName}: the fee was rejected. Open it again first.` };
    if (w.fee == null || toPaise(amount) > toPaise(money.left)) return { refused: `${w.associateName}, ${w.clientName}: only ₹${toRupees(toPaise(money.left)).toLocaleString('en-IN')} is left to pay. Refresh the list.` };
    const less = final && toPaise(amount) < toPaise(money.left);
    const whole = toRupees(toPaise(money.paid) + toPaise(money.waiting) + toPaise(amount));
    const line = A.historyLine({ action: collectionId ? 'kept' : 'approved', from: less ? w.fee : null, to: amount, note, byName });
    const done = await AssociateWork.updateOne(
      { _id: id, rev: w.rev },
      {
        $push: { payments: { expenseId, amount, requestId, at: new Date(), ...(collectionId ? { collectionId } : {}), ...(less ? { final: true } : {}) }, ...A.pushHistory(line) },
        $set: { feeChecked: true, updatedByName: byName, ...(less ? { fee: whole, askedFee: w.askedFee ?? w.fee } : {}) },
        $inc: { rev: 1 },
      },
    );
    if (done.modifiedCount === 1) return { ok: true };
  }
  return { refused: 'Somebody else changed this work just now. Refresh and try again.' };
};

/** Change an amount that is held but not in the books yet (the fee kept from a collection that is still to be verified) → an error message, or null. */
export const changeHeld = async ({ id, expenseId, amount, byName }) => {
  for (let i = 0; i < 3; i += 1) {
    const w = await AssociateWork.findById(id).lean();
    const mine = w?.payments.find((p) => idOf(p.expenseId) === idOf(expenseId));
    if (!mine) return 'This work was changed. Refresh and try again.';
    const most = toPaise(A.moneyOf(w, await recordsOf([w])).left) + toPaise(mine.amount);
    if (toPaise(amount) > most) return `${w.associateName}, ${w.clientName}: only ₹${toRupees(most).toLocaleString('en-IN')} is left to pay.`;
    const done = await AssociateWork.updateOne(
      { _id: id, rev: w.rev, 'payments.expenseId': mine.expenseId },
      { $set: { 'payments.$.amount': amount, updatedByName: byName }, $push: A.pushHistory(A.historyLine({ action: 'kept', from: mine.amount, to: amount, note: 'Changed on the collection', byName })), $inc: { rev: 1 } },
    );
    if (done.modifiedCount === 1) return null;
  }
  return 'Somebody else changed this work just now. Refresh and try again.';
};
