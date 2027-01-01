import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import Associate from '../models/Associate.js';
import AssociateWork from '../models/AssociateWork.js';
import AssociateTypedName from '../models/AssociateTypedName.js';
import AdminExpense, { ADMIN_PAYMENT_METHODS } from '../models/AdminExpense.js';
import Booking from '../models/Booking.js';
import ChartOfAccount from '../models/ChartOfAccount.js';
import { addDays, isDay, parseDayParam, todayIst, istMonthBounds } from '../utils/istDate.js';
import { hasModule, isFullAccess } from '../utils/hrAccess.js';
import { isCrmRole } from '../utils/crmAccess.js';
import { isLeadership } from '../utils/leadership.js';
import { applyMoneyAccount } from '../utils/moneyAccount.js';
import { buildRows, keyOf, parseTempStaff } from '../utils/tempStaffNames.js';
import Collection from '../models/Collection.js';
import { notify, notifyRoles } from '../utils/notify.js';
import { expectedOf } from '../utils/collectionCheck.js';
import { bookFee, feeExpense, unbookFee } from '../services/associatePayments.js';
import { BOOKING_FIELDS, choicesMap, holdPayment, recordsOf, worksBetween, worksOfBookings } from '../services/associates.js';
import { moveOldAssociates, oldAssociates } from '../services/associatesMove.js';
import * as A from '../utils/associates.js';

// ASSOCIATES — /api/associates. The list of outside and temporary artists, the works they did with the fee of each, and paying them. The
// rules are in utils/associates.js. It never touches an employee; only the one-time move (services/associatesMove.js) reads the old
// "associate" staff records.
//
// Who: names and works = CRM, managers, Artist Head, Accounts, leadership (read only). MONEY = Accounts and the owners; the CRM types the
// fee of the work they are assigning and sees that fee only, never what was paid. PAYING = Accounts, Finance Head, admin.

const bad = (res, message, status = 400) => {
  res.status(status);
  throw new Error(message);
};
const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const isId = (v) => /^[0-9a-f]{24}$/i.test(String(v ?? ''));
const roleOf = (u) => String(u?.role ?? '').trim().toLowerCase();
const nameOf = (u) => String(u?.name ?? '').trim();
const rupees = (n) => `₹${(Number(n) || 0).toLocaleString('en-IN')}`;

const MONEY_ROLES = new Set(['accounts', 'finance_head', 'admin', 'manager', 'artist_head']);
const PAY_ROLES = new Set(['admin', 'accounts', 'finance_head']);
// logins that work ON bookings but never plan them
const NOT_PLANNERS = new Set(['artist', 'assistant', 'driver', 'employee', 'client']);

const seesMoney = (u) => isLeadership(u) || MONEY_ROLES.has(roleOf(u)) || u?.artistHead === true || hasModule(u, 'payables');
const seesWorks = (u) => seesMoney(u) || isCrmRole(u);
const mayPay = (u) => PAY_ROLES.has(roleOf(u));
/// Put an associate on a booking, or change the list of people.
const mayEdit = (u) => !isLeadership(u) && (isFullAccess(u) || isCrmRole(u) || seesMoney(u) || (hasModule(u, 'bookings') && !NOT_PLANNERS.has(roleOf(u))));
const typesFee = (u) => mayEdit(u) && (seesMoney(u) || isCrmRole(u));

const FEES_LINK = '/finance/expenses?tab=associates';

const need = (ok, res, message) => { if (!ok) bad(res, message, 403); };
const MAX_DAYS = 366;
const EXPORT_CAP = 5000;

const periodOf = (req, res) => {
  const [y, m] = todayIst().split('-').map(Number);
  const month = istMonthBounds(y, m);
  const from = req.query.from ? parseDayParam(req.query.from) : month.from;
  const to = req.query.to ? parseDayParam(req.query.to) : month.to;
  if (!from || !to) bad(res, 'from / to must be days (YYYY-MM-DD)');
  if (from > to) bad(res, 'The "from" day is after the "to" day.');
  if (addDays(from, MAX_DAYS) < to) bad(res, 'Choose a period of a year or less.');
  return { from, to };
};
const view = (a) => ({ id: idOf(a), name: a.name, phone: a.phone ?? '', parts: a.parts ?? [], place: a.place ?? '', notes: a.notes ?? '', active: a.active !== false });
const rights = (u) => ({ canSeeMoney: seesMoney(u), canEdit: mayEdit(u), canTypeFee: typesFee(u), canPay: mayPay(u), canMove: isFullAccess(u) });

// ── the people ───────────────────────────────────────────────────────────────

// @route GET /api/associates?from&to         the list with each one's works and money of the period
// @route GET /api/associates?pick=1          the active ones only, for choosing on a booking
export const getAssociates = asyncHandler(async (req, res) => {
  const people = await Associate.find(req.query.pick ? { active: { $ne: false } } : {}).sort({ name: 1 }).lean();
  if (req.query.pick) {
    need(mayEdit(req.user) || seesWorks(req.user), res, 'Not authorized');
    return res.json({ items: people.map(view) });
  }
  need(seesWorks(req.user), res, 'Not authorized');
  const { from, to } = periodOf(req, res);
  const totals = A.totalsByPerson(await worksBetween(from, to));
  const money = seesMoney(req.user);
  const none = A.summarize([]);
  res.json({
    from, to, ...rights(req.user),
    items: people.map((p) => {
      const t = totals.get(idOf(p)) ?? { ...none, lastDay: '' };
      return { ...view(p), works: t.works, lastDay: t.lastDay, fee: money ? t.fee : null, paid: money ? t.paid : null, left: money ? t.left : null, noFee: money ? t.noFee : null };
    }),
  });
});

/// Somebody already on the list with this number (or, with no number, this name).
const twinOf = async ({ name, phoneKey }, exceptId) => {
  const not = exceptId ? { _id: { $ne: exceptId } } : {};
  if (phoneKey) return Associate.findOne({ ...not, phoneKey }).lean();
  return (await Associate.find(not).select('name phone').lean()).find((a) => keyOf(a.name) === keyOf(name)) ?? null;
};

// @route POST /api/associates { name, phone?, parts?, place?, notes? }  → 201 { associate, existing: false } · 200 when they are already there
export const createAssociate = asyncHandler(async (req, res) => {
  need(mayEdit(req.user), res, 'You are not allowed to add an associate.');
  const { value, error } = A.cleanAssociate(req.body);
  if (error) bad(res, error);
  const twin = await twinOf(value);
  if (twin) {
    // the same number under another name is a mistake to be looked at, not a second person
    if (value.phoneKey && keyOf(twin.name) !== keyOf(value.name)) return res.status(409).json({ message: `This number is already ${twin.name}'s.`, associate: view(twin) });
    if (twin.active === false) await Associate.updateOne({ _id: twin._id }, { $set: { active: true, updatedByName: nameOf(req.user) } });
    return res.json({ associate: view({ ...twin, active: true }), existing: true });
  }
  const made = await Associate.create({ ...value, active: true, createdBy: req.user._id, createdByName: nameOf(req.user) });
  res.status(201).json({ associate: view(made.toObject()), existing: false });
});

// @route PUT /api/associates/:id
export const updateAssociate = asyncHandler(async (req, res) => {
  need(mayEdit(req.user), res, 'You are not allowed to change an associate.');
  if (!isId(req.params.id)) bad(res, 'Associate not found', 404);
  const { value, error } = A.cleanAssociate(req.body, { partial: true });
  if (error) bad(res, error);
  if (value.phoneKey) {
    const twin = await twinOf({ phoneKey: value.phoneKey }, req.params.id);
    if (twin) bad(res, `This number is already ${twin.name}'s.`, 409);
  }
  const done = await Associate.findByIdAndUpdate(req.params.id, { $set: { ...value, updatedByName: nameOf(req.user) } }, { new: true }).lean();
  if (!done) bad(res, 'Associate not found', 404);
  res.json({ associate: view(done) });
});

// @route DELETE /api/associates/:id   only somebody with no work; the others are switched to "not working with us now"
export const deleteAssociate = asyncHandler(async (req, res) => {
  need(mayEdit(req.user), res, 'You are not allowed to remove an associate.');
  if (!isId(req.params.id)) bad(res, 'Associate not found', 404);
  const [work, typed, collected] = await Promise.all([AssociateWork.exists({ associateId: req.params.id }), AssociateTypedName.exists({ associateId: req.params.id }), Collection.exists({ associateId: req.params.id })]);
  if (work || typed || collected) bad(res, 'This associate has works, so they cannot be deleted. Mark them as not active instead.', 409);
  const gone = await Associate.findByIdAndDelete(req.params.id);
  if (!gone) bad(res, 'Associate not found', 404);
  res.json({ message: 'Associate removed' });
});

// ── the works ────────────────────────────────────────────────────────────────

// @route GET /api/associates/works?from&to&associateId&state&search&page&limit | &export=1
export const getWorks = asyncHandler(async (req, res) => {
  need(seesWorks(req.user), res, 'Not authorized');
  const { from, to } = periodOf(req, res);
  const money = seesMoney(req.user);
  const state = money ? String(req.query.state ?? '') : req.query.state === 'typed' ? 'typed' : '';
  if (state && state !== 'topay' && !A.STATES.includes(state)) bad(res, 'state is not valid');
  const associateId = String(req.query.associateId ?? '');
  if (associateId && !isId(associateId)) bad(res, 'associateId is not valid');
  let all = await worksBetween(from, to);
  // somebody who may not see money does not see a cancelled work that is only there because of its money
  if (!money) all = all.filter((r) => r.state !== 'settle');
  const s = A.summarize(all);
  const shown = A.sortRows(A.filterRows(all, { associateId, state, search: String(req.query.search ?? '').trim().slice(0, 80) })).map((r) => (money ? r : A.withoutMoney(r)));
  const people = [...new Map(all.filter((r) => r.associateId).map((r) => [r.associateId, { id: r.associateId, name: r.associateName }])).values()].sort((a, b) => a.name.localeCompare(b.name));
  const base = { from, to, ...rights(req.user), summary: money ? s : { works: s.works, associates: s.associates, typed: s.typed }, people, totalItems: shown.length };
  if (req.query.export === '1') return res.json({ ...base, items: shown.slice(0, EXPORT_CAP), page: 1, limit: EXPORT_CAP, totalPages: 1 });
  const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  res.json({ ...base, items: shown.slice((page - 1) * limit, page * limit), page, limit, totalPages: Math.max(1, Math.ceil(shown.length / limit)) });
});

// @route GET /api/associates/calendar?from&to   who is on which booking (no money), for the Calendar's badge, filter and report
export const getCalendar = asyncHandler(async (req, res) => {
  need(seesWorks(req.user) || mayEdit(req.user), res, 'Not authorized');
  const { from, to } = periodOf(req, res);
  // a booking of several days that began before [from] is still on the calendar
  const rows = await worksBetween(addDays(from, -31), to);
  res.json({
    items: rows.filter((r) => !r.typed && r.state !== 'settle' && r.days.some((d) => d >= from && d <= to))
      .map((r) => ({ bookingId: r.bookingId, associateId: r.associateId, name: r.associateName, phone: r.phone, parts: r.parts, days: r.days })),
  });
});

// ── on one booking (Manage Booking) ──────────────────────────────────────────

const bookingView = async (user, booking) => {
  const rows = await worksOfBookings([booking._id]);
  const money = seesMoney(user);
  const fee = money || typesFee(user);
  return {
    bookingId: idOf(booking), days: A.bookingDays(booking), typedText: String(booking.temporaryStaffDetails ?? '').trim(), cancelled: A.isDead(booking.status), ...rights(user),
    items: rows.filter((r) => !r.typed).map((r) => ({
      associateId: r.associateId, name: r.associateName, phone: r.phone, parts: r.parts, days: r.days, typedKey: r.typedKey,
      fee: fee ? r.fee : null,
      feeLocked: !money && (r.feeChecked || r.list.length > 0),
      // whoever typed the fee sees that it was rejected and why, so they can correct it
      rejected: fee && r.state === 'rejected',
      rejectedWhy: fee && r.state === 'rejected' ? r.decision?.note ?? '' : '',
      hasPayment: r.list.length > 0,
      ...(money ? { paid: r.paid, waiting: r.waiting, left: r.left, state: r.state } : {}),
    })),
    typed: rows.filter((r) => r.typed).map((r) => ({ key: r.typedKey, name: r.associateName, parts: r.parts })),
  };
};
const findBooking = async (req, res) => {
  const b = isId(req.params.bookingId) ? await Booking.findById(req.params.bookingId).select(BOOKING_FIELDS).lean() : null;
  if (!b) bad(res, 'Booking not found', 404);
  return b;
};

// @route GET /api/associates/booking/:bookingId
export const getBookingAssociates = asyncHandler(async (req, res) => {
  need(mayEdit(req.user) || seesWorks(req.user), res, 'Not authorized');
  res.json(await bookingView(req.user, await findBooking(req, res)));
});

// @route PUT /api/associates/booking/:bookingId/:associateId { parts?, days?, fee?, feeNote?, billImage?, reason? }   put them on the
//        booking, or change what is there. A typed fee is a pending entry for Accounts; a new fee after a rejection is pending again.
export const saveBookingAssociate = asyncHandler(async (req, res) => {
  need(mayEdit(req.user), res, 'You are not allowed to change the associates of a booking.');
  const booking = await findBooking(req, res);
  const person = isId(req.params.associateId) ? await Associate.findById(req.params.associateId).lean() : null;
  if (!person) bad(res, 'Associate not found', 404);
  const id = A.workId(booking._id, person._id);
  const old = await AssociateWork.findById(id).lean();
  const set = {
    associateName: person.name, clientName: booking.customerName ?? '', bookingNumber: booking.bookingNumber ?? '',
    workDate: booking.serviceStart ? A.bookingDays({ serviceStart: booking.serviceStart })[0] : A.bookingDays(booking)[0] ?? '', updatedByName: nameOf(req.user),
  };
  if (req.body?.parts !== undefined || !old) set.parts = A.cleanParts(req.body?.parts ?? person.parts);
  if (req.body?.days !== undefined) set.days = A.cleanDays(req.body.days, booking);
  const lines = [];
  const by = nameOf(req.user);
  let told = null; // Accounts hears of a new fee to approve
  if (req.body?.feeNote !== undefined || req.body?.billImage !== undefined) {
    need(typesFee(req.user), res, 'You are not allowed to change a fee.');
    if (req.body.feeNote !== undefined) set.feeNote = A.cleanNote(req.body.feeNote);
    if (req.body.billImage !== undefined) {
      const { value, error } = A.cleanPhoto(req.body.billImage);
      if (error) bad(res, error);
      if (value && (await AssociateWork.exists({ _id: { $ne: id }, billImage: value }))) bad(res, "This photo is already on another work. Attach this work's own photo.");
      if (value !== (old?.billImage ?? '')) lines.push(A.historyLine({ action: 'photo', note: value ? 'Photo added' : 'Photo removed', byName: by }));
      set.billImage = value;
    }
  }
  if (req.body?.fee !== undefined) {
    const { value: fee, error } = A.cleanFee(req.body.fee);
    if (error) bad(res, error);
    if ((old?.fee ?? null) !== fee) {
      need(typesFee(req.user), res, 'You are not allowed to change a fee.');
      const money = A.moneyOf(old ?? {}, old ? await recordsOf([old]) : new Map());
      const accounts = seesMoney(req.user);
      if (!accounts && (old?.feeChecked || money.list.length)) bad(res, 'Accounts has already checked this fee. Ask them to change it.', 409);
      const gone = money.paid + money.waiting;
      if (gone > 0 && (fee ?? 0) < gone) bad(res, `${rupees(gone)} is already paid for this work, so the fee cannot be less than that.`, 409);
      // like an approved artist expense: once money went out, the amount is only changed with a reason
      let note = A.cleanNote(req.body.reason);
      if (gone > 0) {
        const why = A.cleanReason(req.body.reason, 'the fee of a paid work is changed');
        if (why.error) bad(res, why.error);
        note = why.value;
      }
      set.fee = fee;
      set.askedFee = null;
      set.feeBy = req.user._id;
      set.decision = { status: '', note: '', byName: '', at: null };
      set.feeChecked = accounts && fee != null;
      lines.push(A.historyLine({ action: fee == null ? 'fee_removed' : 'fee', from: old?.fee ?? null, to: fee, note, byName: by }));
      if (!accounts && fee != null) told = { fee, again: A.isRejected(old) };
    }
  }
  const push = lines.length ? { $push: A.pushHistory(...lines) } : {};
  // the fee is checked against what was paid: if a payment came in meanwhile, look again instead of writing over it
  if (old) {
    const done = await AssociateWork.updateOne({ _id: id, rev: old.rev }, { $set: set, $inc: { rev: 1 }, ...push });
    if (done.matchedCount !== 1) bad(res, 'Somebody else changed this work just now. Refresh and try again.', 409);
  } else {
    try {
      await AssociateWork.create({ _id: id, bookingId: booking._id, associateId: person._id, ...set, history: lines, createdByName: nameOf(req.user) });
    } catch (e) {
      if (e?.code !== 11000) throw e; // two taps at once: it is there
    }
  }
  if (told) {
    await notifyRoles({
      roles: ['accounts', 'finance_head', 'admin'], type: 'expense_recorded', title: told.again ? 'Associate fee corrected' : 'Associate fee to approve',
      body: `${person.name}, ${booking.customerName ?? 'a work'}${booking.bookingNumber ? ` (${booking.bookingNumber})` : ''}: ${rupees(told.fee)}.`,
      bookingId: booking._id, link: FEES_LINK, createdBy: req.user._id, excludeUserId: req.user._id,
    });
  }
  res.status(old ? 200 : 201).json(await bookingView(req.user, booking));
});

// @route DELETE /api/associates/booking/:bookingId/:associateId
export const removeBookingAssociate = asyncHandler(async (req, res) => {
  need(mayEdit(req.user), res, 'You are not allowed to change the associates of a booking.');
  const booking = await findBooking(req, res);
  const old = await AssociateWork.findById(A.workId(booking._id, req.params.associateId)).lean();
  if (old) {
    const money = A.moneyOf(old, await recordsOf([old]));
    if (money.list.length) bad(res, `${rupees(money.paid + money.waiting)} is already paid for this work, so it cannot be removed.`, 409);
    const done = await AssociateWork.deleteOne({ _id: old._id, rev: old.rev });
    if (done.deletedCount !== 1) bad(res, 'Somebody else changed this work just now. Refresh and try again.', 409);
  }
  res.json(await bookingView(req.user, booking));
});

// ── Accounts decides: approve (and pay), or reject ───────────────────────────

// @route POST /api/associates/review { bookingId, associateId, action: 'reject' | 'reopen', reason?, expectedFee? }
//        reject: nothing is owed for the work, and whoever typed the fee is told why. reopen: pending again.
export const reviewFee = asyncHandler(async (req, res) => {
  need(mayPay(req.user), res, 'Only Accounts can approve or reject a fee.');
  const { bookingId, associateId, action } = req.body ?? {};
  if (!['reject', 'reopen'].includes(action)) bad(res, 'Choose reject or open again.');
  const w = isId(bookingId) && isId(associateId) ? await AssociateWork.findById(A.workId(bookingId, associateId)).lean() : null;
  if (!w) bad(res, 'This work has no fee yet.', 404);
  const by = nameOf(req.user);
  let set;
  let line;
  if (action === 'reject') {
    if (w.fee == null) bad(res, 'This work has no fee yet.');
    if (A.isRejected(w)) return res.json({ message: 'Already rejected' });
    if (req.body.expectedFee !== undefined && req.body.expectedFee !== null && Number(req.body.expectedFee) !== w.fee) bad(res, `The fee was changed to ${rupees(w.fee)}. Refresh and look again.`, 409);
    const money = A.moneyOf(w, await recordsOf([w]));
    if (money.list.length) bad(res, `${rupees(money.paid + money.waiting)} is already paid for this work. Take the payment back first, or change the fee to what was paid.`, 409);
    const why = A.cleanReason(req.body.reason, 'it is rejected');
    if (why.error) bad(res, why.error);
    set = { decision: { status: 'rejected', note: why.value, byName: by, at: new Date() }, feeChecked: false };
    line = A.historyLine({ action: 'rejected', from: w.fee, note: why.value, byName: by });
  } else {
    if (!A.isRejected(w)) return res.json({ message: 'It is not rejected' });
    set = { decision: { status: '', note: '', byName: '', at: null } };
    line = A.historyLine({ action: 'reopened', to: w.fee, note: A.cleanNote(req.body.reason), byName: by });
  }
  const done = await AssociateWork.updateOne({ _id: w._id, rev: w.rev }, { $set: { ...set, updatedByName: by }, $push: A.pushHistory(line), $inc: { rev: 1 } });
  if (done.matchedCount !== 1) bad(res, 'Somebody else changed this work just now. Refresh and try again.', 409);
  if (action === 'reject' && w.feeBy) {
    await notify({
      recipients: [w.feeBy], type: 'expense_recorded', title: 'Associate fee rejected', body: `${w.associateName}, ${w.clientName}: ${rupees(w.fee)}. ${set.decision.note}`,
      bookingId: w.bookingId, link: `/booking/manage/${idOf(w.bookingId)}`, createdBy: req.user._id, excludeUserId: req.user._id,
    });
  }
  res.json({ message: action === 'reject' ? 'Fee rejected' : 'Fee opened again' });
});

// @route GET /api/associates/:id/to-collect   the works of one associate, for entering what they collected: the balance of each bride, and the
//        fee still to pay (what they may have kept). From about a year back to a month ahead, the latest first.
export const getToCollect = asyncHandler(async (req, res) => {
  need(mayPay(req.user), res, 'Only Accounts enters what an associate collected.');
  const person = isId(req.params.id) ? await Associate.findById(req.params.id).lean() : null;
  if (!person) bad(res, 'Associate not found', 404);
  const today = todayIst();
  const rows = (await worksBetween(addDays(today, -335), addDays(today, 30))).filter((r) => r.associateId === idOf(person) && r.state !== 'settle');
  const ids = rows.map((r) => r.bookingId);
  const [bookings, collections] = ids.length
    ? await Promise.all([
      Booking.find({ _id: { $in: ids } }).select('totalPrice discountAmount advanceAmount').lean(),
      Collection.find({ bookingId: { $in: ids }, status: { $ne: 'rejected' } }).select('bookingId amount').lean(),
    ])
    : [[], []];
  const logged = new Map();
  for (const c of collections) logged.set(idOf(c.bookingId), (logged.get(idOf(c.bookingId)) ?? 0) + (Number(c.amount) || 0));
  const price = new Map(bookings.map((b) => [idOf(b), b]));
  res.json({
    associate: view(person),
    items: A.sortRows(rows).map((r) => {
      const collected = Math.round((logged.get(r.bookingId) ?? 0) * 100) / 100;
      return {
        bookingId: r.bookingId, bookingNumber: r.bookingNumber, customerName: r.customerName, firstDay: r.firstDay, services: r.services,
        collected, balance: Math.max(0, Math.round((expectedOf(price.get(r.bookingId)) - collected) * 100) / 100),
        fee: r.fee, left: r.left, state: r.state,
      };
    }),
  });
});

// @route POST /api/associates/pay { requestId, associateId, items: [{ bookingId, amount, final?, note?, expectedFee? }], paidOn, paymentMode, moneyAccountId?, paymentRef?, receiptImage?, notes? }
//        Approving the fee and paying it. One associate, one or several works; each work gets its own Associate Expenses entry, so each
//        booking keeps its own cost. Less than what is left: a part payment (the rest stays pending), or with `final` the whole fee from
//        now on, with a note why.
export const payAssociate = asyncHandler(async (req, res) => {
  need(mayPay(req.user), res, 'Only Accounts can pay an associate.');
  const { associateId, items, paidOn, paymentMode } = req.body ?? {};
  const requestId = String(req.body?.requestId ?? '').trim().slice(0, 60);
  const person = isId(associateId) ? await Associate.findById(associateId).lean() : null;
  if (!person) bad(res, 'Associate not found', 404);
  if (!Array.isArray(items) || !items.length || items.length > 50) bad(res, 'Choose the works to pay (up to 50).');
  if (items.some((i) => !isId(i?.bookingId)) || new Set(items.map((i) => String(i.bookingId))).size !== items.length) bad(res, 'Each work can be in the payment once.');
  if (!isDay(paidOn)) bad(res, 'Choose the day it was paid.');
  if (paidOn > todayIst()) bad(res, 'The paid date cannot be in the future.');
  if (!ADMIN_PAYMENT_METHODS.includes(paymentMode)) bad(res, 'Choose how it was paid.');
  if (!(await ChartOfAccount.exists({ code: A.ASSOCIATE_HEAD, status: { $ne: 'archived' } }))) bad(res, 'The expense head "Associate Expenses" is missing or archived. Turn it on in Administrative Expenses, Heads.', 409);

  // look at every work before writing anything: all of them can be paid, or none is
  const rows = new Map((await worksOfBookings(items.map((i) => i.bookingId))).filter((r) => r.associateId === idOf(person)).map((r) => [r.bookingId, r]));
  const works = new Map((await AssociateWork.find({ _id: { $in: items.map((i) => A.workId(i.bookingId, person._id)) } }).lean()).map((w) => [idOf(w.bookingId), w]));
  const todo = items.filter((i) => !(requestId && works.get(String(i.bookingId))?.payments.some((p) => p.requestId === requestId)));
  for (const i of todo) {
    const row = rows.get(String(i.bookingId));
    const no = row && works.has(String(i.bookingId)) ? A.payRefusal({ row, amount: i.amount, expectedFee: i.expectedFee }) : `${person.name}: add the fee of this work first.`;
    if (no) bad(res, no, 409);
    if (i.final && Number(i.amount) < row.left) {
      const why = A.cleanReason(i.note, 'less is approved');
      if (why.error) bad(res, why.error);
    }
  }
  const account = {};
  const accountError = await applyMoneyAccount(account, { ...req.body, paymentMode }, { modeField: 'paymentMethod', modes: ADMIN_PAYMENT_METHODS });
  if (accountError) bad(res, accountError);

  let paid = 0;
  let waiting = 0;
  const problems = [];
  for (const i of todo) {
    const row = rows.get(String(i.bookingId));
    const amount = Number(Number(i.amount).toFixed(2));
    const expense = feeExpense({
      row, amount, date: new Date(`${paidOn}T12:00:00+05:30`), method: paymentMode, user: req.user, account,
      receiptImage: String(req.body.receiptImage ?? '').trim().slice(0, 1000), invoiceNumber: String(req.body.paymentRef ?? '').trim().slice(0, 80),
      notes: String(req.body.notes ?? '').trim().slice(0, 500),
    });
    const held = await holdPayment({ id: row.id, expenseId: expense._id, amount, requestId, byName: nameOf(req.user), final: i.final === true, note: A.cleanNote(i.note) });
    if (held.refused) { problems.push(held.refused); continue; }
    if (held.already) continue;
    // above the CEO / Executive Director's limit it waits for them, like any other expense of Accounts
    if ((await bookFee(expense, req.user, 'Paid from Associates')) === 'waiting') waiting += 1;
    else paid += 1;
  }
  if (problems.length && !paid && !waiting) bad(res, problems[0], 409);
  res.json({ paid, waiting, problems });
});

// @route DELETE /api/associates/payments/:expenseId   a payment typed by mistake (or given back): out of the books, and owed again
export const removePayment = asyncHandler(async (req, res) => {
  need(mayPay(req.user), res, 'Only Accounts can take a payment back.');
  const e = isId(req.params.expenseId) ? await AdminExpense.findOne({ _id: req.params.expenseId, source: 'associate' }) : null;
  if (!e) bad(res, 'Payment not found', 404);
  if (e.associateCollectionId) bad(res, 'This fee was kept from a collection. Change or delete that collection in Artist Collections.', 409);
  await unbookFee(e._id, { user: req.user, reason: A.cleanNote(req.query.reason) });
  res.json({ message: 'Payment removed' });
});

// ── the names typed in the "Temporary staff" box ─────────────────────────────

const typedRows = async () => {
  const [bookings, people, choices] = await Promise.all([
    Booking.find({ temporaryStaffDetails: { $regex: /\S/ } }).select(BOOKING_FIELDS).lean(),
    Associate.find().select('name phone').sort({ name: 1 }).lean(),
    choicesMap(),
  ]);
  const rows = buildRows(bookings, people).rows;
  const names = new Map(people.map((p) => [idOf(p), p.name]));
  const item = (r) => ({
    key: r.key, name: r.name, bookings: r.count, variants: r.variants, parts: A.partsIn(r.roleHint), phone: r.phone, similar: r.similar.map((k) => rows.find((x) => x.key === k)?.name ?? k),
    suggestion: r.suggestion ? { associateId: r.suggestion.employeeId, name: r.suggestion.name } : null,
    samples: r.samples.map((s) => ({ bookingNumber: s.bookingNumber, customerName: s.customerName, day: s.day, text: s.text })),
  });
  return {
    waiting: rows.filter((r) => !choices.has(r.key)).map(item),
    done: rows.filter((r) => choices.has(r.key)).map((r) => ({ ...item(r), associateId: choices.get(r.key) ?? '', associateName: names.get(choices.get(r.key)) ?? '' })),
  };
};

// @route GET /api/associates/typed
export const getTyped = asyncHandler(async (req, res) => {
  need(seesWorks(req.user), res, 'Not authorized');
  res.json({ ...(await typedRows()), ...rights(req.user) });
});

// @route POST /api/associates/typed { key, action: 'new' | 'same' | 'skip' | 'undo', associateId?, name?, phone?, parts? }
export const chooseTyped = asyncHandler(async (req, res) => {
  need(mayEdit(req.user) && seesWorks(req.user), res, 'You are not allowed to do this.');
  const key = keyOf(req.body?.key);
  const action = String(req.body?.action ?? '');
  if (!key) bad(res, 'Which name?');
  if (!['new', 'same', 'skip', 'undo'].includes(action)) bad(res, 'Choose who this is.');
  // once a work under this name has its own record (a fee, say), the name cannot become somebody else's
  const before = await AssociateTypedName.findById(key).lean();
  if (before?.associateId && idOf(before.associateId) !== String(req.body.associateId ?? '')) {
    const named = (await Booking.find({ temporaryStaffDetails: { $regex: /\S/ } }).select('temporaryStaffDetails').lean()).filter((b) => parseTempStaff(b.temporaryStaffDetails).some((p) => p.key === key));
    const saved = await AssociateWork.countDocuments({ _id: { $in: named.map((b) => A.workId(b._id, before.associateId)) } });
    if (saved) bad(res, `${saved} ${saved === 1 ? 'work' : 'works'} under this name already ${saved === 1 ? 'has' : 'have'} a fee or details. Remove the associate from ${saved === 1 ? 'that booking' : 'those bookings'} first.`, 409);
  }
  if (action === 'undo') {
    await AssociateTypedName.deleteOne({ _id: key });
    return res.json(await typedRows());
  }
  let associateId = null;
  if (action === 'same') {
    const person = isId(req.body.associateId) ? await Associate.findById(req.body.associateId).lean() : null;
    if (!person) bad(res, 'Choose the associate it is the same as.');
    associateId = person._id;
  }
  if (action === 'new') {
    const { value, error } = A.cleanAssociate(req.body);
    if (error) bad(res, error);
    const twin = await twinOf(value);
    if (twin) return res.status(409).json({ message: `${twin.name} is already on the list. Choose "Same person as" if it is them.`, associate: view(twin) });
    associateId = (await Associate.create({ ...value, active: true, createdBy: req.user._id, createdByName: nameOf(req.user) }))._id;
  }
  await AssociateTypedName.updateOne({ _id: key }, { $set: { associateId, name: String(req.body.typed ?? req.body.name ?? key).slice(0, 80), byName: nameOf(req.user) } }, { upsert: true });
  res.json(await typedRows());
});

// ── the ones saved as staff before this list existed ─────────────────────────

// @route GET /api/associates/old
export const getOld = asyncHandler(async (req, res) => {
  need(isFullAccess(req.user), res, 'Only an admin or a manager can move associates out of the staff list.');
  res.json({ items: await oldAssociates() });
});

// @route POST /api/associates/old/move { employeeIds: [] }
export const moveOld = asyncHandler(async (req, res) => {
  need(isFullAccess(req.user), res, 'Only an admin or a manager can move associates out of the staff list.');
  const ids = (Array.isArray(req.body?.employeeIds) ? req.body.employeeIds : []).filter(isId);
  if (!ids.length) bad(res, 'Choose who to move.');
  res.json(await moveOldAssociates(ids, req.user));
});
