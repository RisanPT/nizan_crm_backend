// ASSOCIATES — outside and temporary artists, kept apart from the company's employees (2026-12-31). Pure: tests/associates.test.js.
//
//  • THE FEE IS PER WORK. An associate has no rate: each work carries the fee agreed for it, or none yet ("No fee yet"). Nothing is guessed
//    from an earlier work.
//  • WHO TYPES IT: the CRM when they put the associate on the booking; Accounts can correct it before paying. Once Accounts has set or paid
//    it, the CRM cannot change it.
//  • THE FEE IS AN ENTRY LIKE AN ARTIST'S EXPENSE (2027-01-01): a typed fee is PENDING until Accounts decides. APPROVING it pays it (the day,
//    how, and from which account); Accounts may approve LESS as the final amount, and what was asked is kept beside it (askedFee) with the
//    reason. REJECTING it (with a reason) means nothing is owed; a new fee, or "open again", makes it pending once more. Every step is kept
//    in the work's history. Associates have no food, fuel or travel bills.
//  • KEPT FROM THE BRIDE'S PAYMENT: when an associate collected the bride's balance and kept their fee from it, the collection records the
//    full amount and the fee kept is one of the fee's payments (collectionId). It waits while the collection is not verified.
//  • PAID is what is in the books: each payment is one Associate Expenses entry (AdminExpense, head ASC-01). A payment above the CEO /
//    Executive Director's limit WAITS for them and is not paid yet, but it is not left to pay either. A rejected or deleted one is nothing.
//  • LEFT TO PAY = fee − paid − waiting, never below 0. More than what is left cannot be paid.
//  • A CANCELLED booking's fee is no longer owed. If something was already paid for it, the work stays listed ('settle') until Accounts
//    takes the payment back; if not, it is not a work at all. The same for a booking that was deleted.
//  • A NAME TYPED in the booking's "Temporary staff" box is a work too (typed: true). It has no fee until somebody says who it is.
//  • A work counts ONCE, on the booking's first day, like the dashboards and Work Profit.
//  Money is added in paise so the parts always add back to the whole.

import { toPaise, toRupees } from './expenseAllocation.js';
import { isDay, istDayKey } from './istDate.js';
import { DEAD_STATUSES, isPending, parseTempStaff } from './tempStaffNames.js';

export const ASSOCIATE_HEAD = 'ASC-01';
export const PARTS = ['Makeup', 'Hair', 'Saree draping', 'Other'];
export const STATES = ['none', 'owed', 'part', 'waiting', 'paid', 'rejected', 'settle', 'typed'];
export const MAX_FEE = 1000000;
/// A payment being written right now (its entry is not in the books yet) is held this long, so two taps cannot both pay it.
export const HOLD_MS = 2 * 60 * 1000;
export const HISTORY_CAP = 50;
const REASON_MIN = 5;
const NOTE_MAX = 300;

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const str = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const uniq = (list) => [...new Set(list)];
const digits = (v) => String(v ?? '').replace(/\D/g, '');

/** '' when it is not a phone number long enough to tell people apart. */
export const phoneKey = (v) => (digits(v).length >= 7 ? digits(v).slice(-10) : '');
export const isDead = (status) => DEAD_STATUSES.has(String(status ?? '').trim().toLowerCase());
export const workId = (bookingId, associateId) => `${idOf(bookingId)}_${idOf(associateId)}`;

const LOOKS = [[/drap|saree|sari/i, 'Saree draping'], [/make\s*-?\s*up|mua/i, 'Makeup'], [/hair/i, 'Hair']];
/** The parts a free text names ("Saree draping", "hair & makeup") — [] when it names none. */
export const partsIn = (text) => PARTS.filter((p) => LOOKS.some(([re, part]) => part === p && re.test(String(text ?? ''))));
export const cleanParts = (v) => (Array.isArray(v) ? PARTS.filter((p) => v.includes(p)) : []);

/** The fields of an associate from a form → { value } or { error }. Only what is in [body] is returned when [partial]. */
export const cleanAssociate = (body, { partial = false } = {}) => {
  const b = body ?? {};
  const has = (k) => !partial || b[k] !== undefined;
  const value = {};
  if (has('name')) {
    value.name = str(b.name, 200);
    if (value.name.length < 2 || value.name.length > 80) return { error: "Give the associate's name (2 to 80 letters)." };
  }
  if (has('phone')) {
    const d = digits(b.phone);
    if (String(b.phone ?? '').trim() && (d.length < 7 || d.length > 15)) return { error: 'The phone number does not look right.' };
    value.phone = str(b.phone, 20);
    value.phoneKey = phoneKey(b.phone);
  }
  if (has('parts')) value.parts = cleanParts(b.parts);
  if (has('place')) value.place = str(b.place, 60);
  if (has('notes')) value.notes = String(b.notes ?? '').trim().slice(0, 300);
  if (b.active !== undefined) value.active = b.active !== false && b.active !== 'false';
  return { value };
};

/** A typed fee → { value: number | null (not agreed yet) } or { error }. */
export const cleanFee = (v) => {
  if (v === null || v === undefined || String(v).trim() === '') return { value: null };
  const n = Number(String(v).replace(/[₹,\s]/g, ''));
  if (!Number.isFinite(n) || n <= 0) return { error: 'The fee must be more than ₹0. Leave it empty if it is not agreed yet.' };
  if (n > MAX_FEE) return { error: 'The fee looks too large. Please check it.' };
  return { value: toRupees(toPaise(n)) };
};

/** A reason that says something → { value } or { error }. */
export const cleanReason = (v, what) => {
  const value = str(v, NOTE_MAX);
  return value.length < REASON_MIN ? { error: `Say why ${what} (a few words).` } : { value };
};
export const cleanNote = (v) => str(v, NOTE_MAX);

/** The link of an uploaded photo → { value: '' | link } or { error }. */
export const cleanPhoto = (v) => {
  const value = String(v ?? '').trim();
  if (!value) return { value: '' };
  return /^https?:\/\/\S+$/i.test(value) && value.length <= 1000 ? { value } : { error: 'The photo did not upload properly. Add it again.' };
};

/** One line of a work's history: fee · fee_removed · photo · approved · kept · taken_back · rejected · reopened. */
export const historyLine = ({ action, from = null, to = null, note = '', byName = '', at = new Date() }) => ({ action, from, to, note: str(note, NOTE_MAX), byName, at });
/** ...as a Mongo update that keeps the last ones. */
export const pushHistory = (...lines) => ({ history: { $each: lines, $slice: -HISTORY_CAP } });

/** Accounts said no to the fee, and nobody opened it again. */
export const isRejected = (work) => work?.decision?.status === 'rejected';

/** The booking's days: its dates when it has them, else its first day. */
export const bookingDays = (b) => {
  const all = [...(b?.selectedDates ?? []), ...(b?.bookingItems ?? []).flatMap((i) => i?.selectedDates ?? [])].map((d) => String(d).slice(0, 10)).filter(isDay);
  if (all.length) return uniq(all).sort();
  const first = b?.serviceStart ? new Date(b.serviceStart) : null;
  return first && Number.isFinite(first.getTime()) ? [istDayKey(first)] : [];
};
const firstDayOf = (b) => (b?.serviceStart ? istDayKey(new Date(b.serviceStart)) : bookingDays(b)[0] ?? '');

/** The days the associate is on: the chosen ones the booking still has, else all of them. */
export const daysOn = (work, booking) => {
  const all = bookingDays(booking);
  const own = all.filter((d) => (work?.days ?? []).includes(d));
  return own.length ? own : all;
};
/** The chosen days as they are saved: [] (every day) when none or all of them are chosen. */
export const cleanDays = (v, booking) => {
  const all = bookingDays(booking);
  const own = all.filter((d) => (Array.isArray(v) ? v : []).map((x) => String(x).slice(0, 10)).includes(d));
  return own.length === all.length ? [] : own;
};

/**
 * What was paid for a work, from the payments and the records they point at.
 * @param {{ fee, payments }} work
 * @param {Map<string, { status, amount, date, paymentMethod, paymentRef, receiptImage }>} records  expense / payout id → the record
 *        (a fee kept from a collection that is not verified yet has no entry in the books: services/associates.js gives a pending one for it)
 * @returns {{ paid, waiting, checking, left, old, list }} rupees; checking = the part of waiting that waits for a collection to be verified
 *          (the rest waits for the CEO); old = the part paid through Artist Payouts before this list existed
 */
export const moneyOf = (work, records, now = Date.now()) => {
  let paid = 0;
  let waiting = 0;
  let checking = 0;
  let old = 0;
  const list = [];
  for (const p of work?.payments ?? []) {
    const id = idOf(p.expenseId ?? p.payoutId);
    const rec = records?.get?.(id);
    const amount = toPaise(rec ? rec.amount : p.amount);
    let state;
    if (p.payoutId) state = rec?.status === 'paid' ? 'paid' : '';
    else if (!rec) state = p.at && now - new Date(p.at).getTime() < HOLD_MS ? 'waiting' : '';
    else state = rec.status === 'approved' ? 'paid' : rec.status === 'pending' ? 'waiting' : '';
    if (!state) continue; // rejected or deleted: no money
    if (state === 'paid') paid += amount;
    else waiting += amount;
    if (state === 'waiting' && p.collectionId && (!rec || rec.unverified)) checking += amount;
    if (p.payoutId) old += amount;
    list.push({
      id, state, old: Boolean(p.payoutId), kept: Boolean(p.collectionId), unverified: state === 'waiting' && Boolean(p.collectionId && (!rec || rec.unverified)), amount: toRupees(amount), day: rec?.date ? istDayKey(new Date(rec.date)) : '',
      method: rec?.paymentMethod ?? rec?.paymentMode ?? '', ref: rec?.paymentRef ?? '', proof: rec?.receiptImage ?? '',
    });
  }
  const left = work?.fee == null || isRejected(work) ? 0 : Math.max(0, toPaise(work.fee) - paid - waiting);
  return { paid: toRupees(paid), waiting: toRupees(waiting), checking: toRupees(checking), left: toRupees(left), old: toRupees(old), list };
};

/** none (no fee yet) · owed (pending) · part (partly paid) · waiting (with the CEO, or in a collection not verified yet) · paid · rejected ·
 *  settle (cancelled, but money was paid) */
export const stateOf = ({ fee, paid, waiting, left, dead = false, rejected = false }) => {
  if (dead) return 'settle';
  if (rejected && paid <= 0 && waiting <= 0) return 'rejected';
  if (fee == null) return paid > 0 || waiting > 0 ? 'paid' : 'none';
  if (left > 0) return paid > 0 || waiting > 0 ? 'part' : 'owed';
  return waiting > 0 ? 'waiting' : 'paid';
};

/** What a work costs the booking, in PAISE: the agreed fee, or what was paid when that is more; less what Artist Payouts already counts. */
export const costOf = (work, money, dead = false) => {
  const spent = toPaise(money.paid) + toPaise(money.waiting);
  const whole = dead || isRejected(work) ? spent : Math.max(toPaise(work?.fee ?? 0), spent);
  return Math.max(0, whole - toPaise(money.old));
};

const servicesOf = (b) => {
  const items = (b?.bookingItems ?? []).map((i) => str(i?.service, 80)).filter(Boolean);
  return items.length ? uniq(items) : [str(b?.service, 80)].filter(Boolean);
};

const base = (b, work) => ({
  bookingId: idOf(b ?? work?.bookingId),
  bookingNumber: b?.bookingNumber ?? work?.bookingNumber ?? '',
  customerName: b?.customerName ?? work?.clientName ?? '',
  services: servicesOf(b),
  place: [b?.district, b?.region].map((x) => str(x, 60)).filter(Boolean)[0] ?? '',
  status: b ? String(b.status ?? '') : 'deleted',
  firstDay: b ? firstDayOf(b) : work?.workDate ?? '',
});

/**
 * The rows of the Works list.
 * @param {object} o
 *   bookings  those of the period (lean, with temporaryStaffDetails + tempStaffConverted for the typed names)
 *   works     the AssociateWork rows of those bookings, and paid ones whose booking is gone
 *   people    Map(associate id → { name, phone, parts })
 *   choices   Map(typed key → associate id, or null for "not a name")
 *   records   Map(expense / payout id → record), for the money
 *   collected Map(work id → [{ id, amount, kept, status, day, mode }]): what the associate collected from the bride
 */
export const workRows = ({ bookings, works, people, choices = new Map(), records = new Map(), collected = new Map(), now = Date.now() }) => {
  const rows = [];
  const byBooking = new Map();
  for (const w of works) {
    const k = idOf(w.bookingId);
    if (!byBooking.has(k)) byBooking.set(k, []);
    byBooking.get(k).push(w);
  }
  const push = (b, w, extra = {}) => {
    const person = people.get(idOf(w.associateId));
    const money = moneyOf(w, records, now);
    const dead = !b || isDead(b.status);
    if (dead && money.paid + money.waiting <= 0) return; // a cancelled booking's unpaid fee is not owed
    rows.push({
      id: workId(w.bookingId, w.associateId),
      ...base(b, w),
      associateId: idOf(w.associateId),
      associateName: person?.name ?? w.associateName ?? '',
      phone: person?.phone ?? '',
      parts: w.parts ?? [],
      days: b ? daysOn(w, b) : [w.workDate].filter(Boolean),
      fee: w.fee ?? null,
      feeChecked: w.feeChecked === true,
      askedFee: w.askedFee ?? null,
      feeNote: w.feeNote ?? '',
      billImage: w.billImage ?? '',
      decision: w.decision?.status ? { status: w.decision.status, note: w.decision.note ?? '', byName: w.decision.byName ?? '', day: w.decision.at ? istDayKey(new Date(w.decision.at)) : '' } : null,
      history: [...(w.history ?? [])].reverse(),
      collected: collected.get(workId(w.bookingId, w.associateId)) ?? [],
      ...money,
      state: stateOf({ fee: w.fee ?? null, ...money, dead, rejected: isRejected(w) }),
      cost: toRupees(costOf(w, money, dead)),
      typed: false,
      typedKey: '',
      ...extra,
    });
  };
  const known = new Set();
  for (const b of bookings) {
    const k = idOf(b);
    known.add(k);
    const mine = byBooking.get(k) ?? [];
    for (const w of mine) push(b, w);
    if (!isPending(b)) continue;
    const on = new Set(mine.map((w) => idOf(w.associateId)));
    for (const t of parseTempStaff(b.temporaryStaffDetails)) {
      const parts = partsIn(t.role);
      if (choices.has(t.key)) {
        const who = idOf(choices.get(t.key));
        if (!who || on.has(who) || !people.has(who)) continue; // not a name, or already on this booking
        on.add(who);
        push(b, { bookingId: b._id, associateId: who, parts, days: [], fee: null, payments: [] }, { typedKey: t.key });
      } else {
        rows.push({
          id: `${k}_t_${t.key}`, ...base(b), associateId: '', associateName: t.name, phone: t.phone, parts, days: bookingDays(b), fee: null, feeChecked: false,
          askedFee: null, feeNote: '', billImage: '', decision: null, history: [], collected: [],
          paid: 0, waiting: 0, checking: 0, left: 0, old: 0, list: [], state: 'typed', cost: 0, typed: true, typedKey: t.key,
        });
      }
    }
  }
  for (const w of works) if (!known.has(idOf(w.bookingId))) push(null, w);
  return withLookAlikes(rows);
};

/** Flag (never refuse) a fee that looks entered twice: the same associate, a day in common and the same fee on another booking. */
const withLookAlikes = (rows) => {
  const by = new Map();
  const counts = (r) => r.associateId && r.fee > 0 && r.state !== 'settle' && r.state !== 'rejected';
  for (const r of rows) {
    if (!counts(r)) continue;
    const k = `${r.associateId}|${toPaise(r.fee)}`;
    by.set(k, [...(by.get(k) ?? []), r]);
  }
  return rows.map((r) => {
    const twins = counts(r) ? by.get(`${r.associateId}|${toPaise(r.fee)}`).filter((x) => x !== r && x.days.some((d) => r.days.includes(d))) : [];
    return { ...r, sameAs: twins.map((x) => ({ bookingId: x.bookingId, bookingNumber: x.bookingNumber, customerName: x.customerName, day: x.firstDay })) };
  });
};

/** Latest work first, then by associate. */
export const sortRows = (rows) =>
  [...rows].sort((a, b) => b.firstDay.localeCompare(a.firstDay) || a.associateName.localeCompare(b.associateName) || a.bookingNumber.localeCompare(b.bookingNumber));

/** [state] 'topay' = everything with money left (owed or partly paid). */
export const filterRows = (rows, { associateId = '', state = '', search = '' } = {}) => {
  const words = String(search ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((r) => {
    if (associateId && r.associateId !== associateId) return false;
    if (state === 'topay' ? !(r.left > 0 && r.state !== 'settle') : state && r.state !== state) return false;
    if (!words.length) return true;
    const hay = `${r.customerName} ${r.bookingNumber} ${r.associateName} ${r.phone} ${r.parts.join(' ')} ${r.place}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
};

const sum = (rows, k) => toRupees(rows.reduce((s, r) => s + toPaise(r[k] ?? 0), 0));
/** What the cards show. `left` and `fee` leave out cancelled works and rejected fees; `paid` is all the money that went out. */
export const summarize = (rows) => {
  const live = rows.filter((r) => r.state !== 'settle');
  const counted = live.filter((r) => r.state !== 'rejected');
  return {
    works: live.length,
    associates: new Set(live.map((r) => r.associateId || `t:${r.typedKey}`)).size,
    typed: new Set(rows.filter((r) => r.typed).map((r) => r.typedKey)).size,
    fee: sum(counted, 'fee'),
    paid: sum(rows, 'paid'),
    waiting: sum(live, 'waiting'),
    checking: sum(live, 'checking'),
    left: sum(live, 'left'),
    noFee: live.filter((r) => r.state === 'none').length,
    pending: live.filter((r) => r.left > 0).length,
    paidWorks: live.filter((r) => r.state === 'paid').length,
    rejected: live.length - counted.length,
    rejectedFee: sum(live.filter((r) => r.state === 'rejected'), 'fee'),
    settle: rows.length - live.length,
  };
};

/** Map(associate id → their totals of [rows]) for the People list. */
export const totalsByPerson = (rows) => {
  const by = new Map();
  for (const r of rows) if (r.associateId) by.set(r.associateId, [...(by.get(r.associateId) ?? []), r]);
  return new Map([...by].map(([id, list]) => [id, { ...summarize(list), lastDay: list.reduce((m, r) => (r.firstDay > m ? r.firstDay : m), '') }]));
};

/** Take the money out of a row for somebody who may not see it. */
export const withoutMoney = (row) => ({
  ...row, fee: null, paid: null, waiting: null, checking: null, left: null, old: null, cost: null, list: [], state: row.typed ? 'typed' : '',
  askedFee: null, feeNote: '', billImage: '', decision: null, history: [], collected: [], sameAs: [],
});

/** Check a payment for one work → an error message, or null. */
export const payRefusal = ({ row, amount, expectedFee }) => {
  const who = `${row.associateName}, ${row.customerName}`;
  if (row.state === 'settle') return `${who}: the booking is cancelled, so nothing is left to pay.`;
  if (row.fee == null) return `${who}: add the fee first.`;
  if (row.state === 'rejected') return `${who}: the fee was rejected. Open it again first.`;
  // the fee the approver was looking at: refused if somebody changed it since
  if (expectedFee !== undefined && expectedFee !== null && toPaise(expectedFee) !== toPaise(row.fee)) return `${who}: the fee was changed to ₹${row.fee.toLocaleString('en-IN')}. Refresh and look again.`;
  const n = Number(amount);
  if (!Number.isFinite(n) || toPaise(n) <= 0) return `${who}: type the amount to pay.`;
  if (toPaise(n) > toPaise(row.left)) return row.left > 0 ? `${who}: only ₹${row.left.toLocaleString('en-IN')} is left to pay.` : `${who}: nothing is left to pay.`;
  return null;
};

/** The same rows as utils/associateWorks.js workRows gives, for the CRM weekly report's outsource works. A typed name counts only once
 *  somebody said who it is. */
export const asOutsideWorks = (rows) =>
  rows
    .filter((r) => !r.typed && r.state !== 'settle')
    .map((r) => ({
      associateId: r.associateId, associateName: r.associateName, phone: r.phone, bookingId: r.bookingId, bookingNumber: r.bookingNumber, customerName: r.customerName,
      services: r.services, role: r.parts.join(', '), roleType: 'assistant', firstDay: r.firstDay, days: r.days.length, place: r.place, status: r.status,
    }));

// ── a fee kept from what the bride paid ──────────────────────────────────────

/** Check "kept their fee" on a collection of [amount] → an error message, or null. [row] = the associate's work on that booking. */
export const keptRefusal = ({ row, amount, kept }) => {
  if (!row) return 'This associate is not on that booking. Add them to the booking first, with their fee.';
  const no = payRefusal({ row, amount: kept });
  if (no) return no;
  if (toPaise(kept) > toPaise(amount)) return `They cannot keep more (₹${Number(kept).toLocaleString('en-IN')}) than they collected.`;
  return null;
};
