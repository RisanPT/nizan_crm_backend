import Associate from '../models/Associate.js';
import AssociateWork from '../models/AssociateWork.js';
import ArtistPayout from '../models/ArtistPayout.js';
import Booking from '../models/Booking.js';
import Employee from '../models/Employee.js';
import * as A from '../utils/associates.js';
import { toPaise, toRupees } from '../utils/expenseAllocation.js';
import { istDayKey } from '../utils/istDate.js';

// THE ONE-TIME MOVE — associates who were saved as staff before the Associates list existed (Employee.isAssociate). An admin or a manager
// chooses them one by one; nothing moves by itself. For each: they get a place in the Associates list, their works come with them, they
// come off the booking teams (the rows taken off are kept on the associate: Associate.moved.assignments), and the staff record is closed.
// The staff record and its paid payouts STAY, so the books do not change. Somebody with a payout still waiting is not moved.

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const onTeam = (id) => ({ $or: [{ 'assignedStaff.employeeId': id }, { 'bookingItems.assignedStaff.employeeId': id }] });
const FIELDS = 'bookingNumber customerName serviceStart selectedDates assignedStaff bookingItems.selectedDates bookingItems.assignedStaff';

/** Who can still be moved → [{ id, name, phone, code, works, unpaid }] */
export const oldAssociates = async () => {
  const list = await Employee.find({ isAssociate: true, movedToAssociate: null }).select('name phone employeeCode').sort({ name: 1 }).lean();
  const out = [];
  for (const e of list) {
    const [works, unpaid] = await Promise.all([Booking.countDocuments(onTeam(e._id)), ArtistPayout.countDocuments({ employeeId: e._id, status: 'pending' })]);
    out.push({ id: idOf(e), name: e.name, phone: e.phone ?? '', code: e.employeeCode ?? '', works, unpaid });
  }
  return out;
};

const moveOne = async (e, user) => {
  if (await ArtistPayout.exists({ employeeId: e._id, status: 'pending' })) return { name: e.name, moved: false, why: 'A payout is still waiting to be paid. Pay or cancel it first.' };
  const bookings = await Booking.find(onTeam(e._id)).select(FIELDS).lean();
  const payouts = await ArtistPayout.find({ employeeId: e._id, status: 'paid', bookingId: { $ne: null } }).select('bookingId amount paidAt').lean();
  const mine = (s) => idOf(s?.employeeId) === idOf(e);
  const taken = bookings.map((b) => ({
    bookingId: b._id, onBooking: (b.assignedStaff ?? []).filter(mine), onItems: (b.bookingItems ?? []).map((i, n) => ({ n, rows: (i?.assignedStaff ?? []).filter(mine) })).filter((x) => x.rows.length),
  }));

  // the same phone number is the same person
  const key = A.phoneKey(e.phone);
  let a = (await Associate.findOne({ 'moved.employeeId': e._id })) ?? (key ? await Associate.findOne({ phoneKey: key }) : null);
  const parts = A.partsIn(`${e.specialization ?? ''} ${(e.skills ?? []).join(' ')} ${(e.works ?? []).join(' ')}`);
  if (!a) a = new Associate({ name: e.name, phone: e.phone ?? '', phoneKey: key, parts, createdBy: user?._id ?? null, createdByName: user?.name ?? '' });
  if (!a.moved) a.moved = { employeeId: e._id, at: new Date(), byName: user?.name ?? '', assignments: taken };
  await a.save();

  for (const b of bookings) {
    const row = taken.find((t) => idOf(t.bookingId) === idOf(b));
    const roles = [...row.onBooking, ...row.onItems.flatMap((x) => x.rows)].map((s) => `${s.role ?? ''} ${s.specialization ?? ''}`).join(' ');
    // on one package only → that package's days; on the booking → every day
    const days = row.onBooking.length ? [] : A.cleanDays(row.onItems.flatMap((x) => b.bookingItems[x.n]?.selectedDates ?? []), b);
    const paid = payouts.filter((p) => idOf(p.bookingId) === idOf(b));
    const fee = paid.length ? toRupees(paid.reduce((s, p) => s + toPaise(p.amount), 0)) : null;
    await AssociateWork.updateOne(
      { _id: A.workId(b, a) },
      {
        $setOnInsert: {
          bookingId: b._id, associateId: a._id, associateName: a.name, clientName: b.customerName ?? '', bookingNumber: b.bookingNumber ?? '',
          workDate: b.serviceStart ? istDayKey(new Date(b.serviceStart)) : '', parts: A.partsIn(roles).length ? A.partsIn(roles) : parts, days, fee, feeChecked: fee != null,
          payments: paid.map((p) => ({ payoutId: p._id, amount: p.amount, at: p.paidAt ?? new Date() })), rev: 0, createdByName: user?.name ?? '',
        },
      },
      { upsert: true },
    );
    // written straight to the record: a booking's normal save works its price out again
    const set = {};
    if (row.onBooking.length) set.assignedStaff = { employeeId: e._id };
    for (const x of row.onItems) set[`bookingItems.${x.n}.assignedStaff`] = { employeeId: e._id };
    await Booking.collection.updateOne({ _id: b._id }, { $pull: set });
  }
  // last, so a move that stopped half-way can simply be run again
  await Employee.updateOne({ _id: e._id }, { $set: { movedToAssociate: a._id, isAssociate: false, status: 'inactive' } });
  return { name: e.name, moved: true, works: bookings.length };
};

export const moveOldAssociates = async (ids, user) => {
  const people = await Employee.find({ _id: { $in: ids }, isAssociate: true, movedToAssociate: null }).lean();
  const results = [];
  for (const e of people) results.push(await moveOne(e, user));
  return { results, left: await oldAssociates() };
};
