import test from 'node:test';
import assert from 'node:assert/strict';
import {
  asOutsideWorks, bookingDays, cleanAssociate, cleanDays, cleanFee, cleanPhoto, cleanReason, costOf, daysOn, filterRows, HISTORY_CAP, historyLine, HOLD_MS, keptRefusal,
  moneyOf, partsIn, payRefusal, phoneKey, pushHistory, stateOf, summarize, totalsByPerson, withoutMoney, workRows,
} from '../utils/associates.js';

const B = (over = {}) => ({ _id: 'b1', bookingNumber: 'BK1', customerName: 'Fathima', status: 'confirmed', serviceStart: '2026-12-10T04:00:00Z', selectedDates: ['2026-12-10', '2026-12-11'], district: 'Kozhikode', ...over });
const W = (over = {}) => ({ _id: 'b1_a1', bookingId: 'b1', associateId: 'a1', associateName: 'Safa', parts: ['Hair'], days: [], fee: 3500, payments: [], ...over });
const people = new Map([['a1', { name: 'Safa K', phone: '98950 11223' }], ['a2', { name: 'Meera', phone: '' }]]);
const exp = (id, amount, status = 'approved') => [id, { status, amount, date: '2026-12-12T06:00:00Z', paymentMethod: 'upi' }];
const rowsOf = (o) => workRows({ bookings: [B()], works: [], people, ...o });

test('what a person types: name, phone, parts, fee', () => {
  assert.equal(phoneKey('+91 98950 11223'), '9895011223');
  assert.equal(phoneKey('123'), '');
  assert.deepEqual(partsIn('hair & make up'), ['Makeup', 'Hair']);
  assert.deepEqual(partsIn('saree draping'), ['Saree draping']);
  assert.match(cleanAssociate({ name: 'A' }).error, /name/);
  assert.match(cleanAssociate({ name: 'Safa', phone: '12' }).error, /phone/);
  assert.deepEqual(cleanAssociate({ name: '  Safa  K ', phone: '98950 11223', parts: ['Hair', 'Dance'] }).value, { name: 'Safa K', phone: '98950 11223', phoneKey: '9895011223', parts: ['Hair'], place: '', notes: '' });
  assert.deepEqual(cleanAssociate({ place: 'Vadakara' }, { partial: true }).value, { place: 'Vadakara' });
  assert.deepEqual([cleanFee('').value, cleanFee(null).value, cleanFee('₹3,500').value, cleanFee(1200.555).value], [null, null, 3500, 1200.56]);
  for (const bad of ['0', '-5', 'abc', '99999999']) assert.ok(cleanFee(bad).error, bad);
});

test('days: all of them when none or all are chosen; a day the booking lost falls away', () => {
  assert.deepEqual(bookingDays(B()), ['2026-12-10', '2026-12-11']);
  assert.deepEqual(bookingDays(B({ selectedDates: [] })), ['2026-12-10']);
  assert.deepEqual(cleanDays(['2026-12-10', '2026-12-11'], B()), []);
  assert.deepEqual(cleanDays(['2026-12-11', '2027-01-01'], B()), ['2026-12-11']);
  assert.deepEqual(daysOn({ days: ['2026-12-11'] }, B()), ['2026-12-11']);
  assert.deepEqual(daysOn({ days: ['2026-12-25'] }, B()), ['2026-12-10', '2026-12-11']);
});

test('the money of a work: paid, waiting for the CEO, rejected, deleted, and one being written now', () => {
  const now = Date.parse('2026-12-12T06:00:00Z');
  const pay = (id, amount, at = '2026-12-01T00:00:00Z') => ({ expenseId: id, amount, at });
  const money = (payments, records, fee = 3500) => moneyOf(W({ fee, payments }), new Map(records), now);
  assert.equal(money([], []).left, 3500);
  assert.deepEqual([money([pay('e1', 1000)], [exp('e1', 1000)])].map((m) => [m.paid, m.left])[0], [1000, 2500]);
  assert.deepEqual([money([pay('e1', 3500)], [exp('e1', 3500, 'pending')])].map((m) => [m.paid, m.waiting, m.left])[0], [0, 3500, 0]);
  assert.equal(money([pay('e1', 3500)], [exp('e1', 3500, 'rejected')]).left, 3500);
  assert.equal(money([pay('gone', 3500)], []).left, 3500, 'a deleted expense is owed again');
  assert.equal(money([pay('new', 3500, new Date(now - 1000))], []).left, 0, 'one being written now is held');
  assert.equal(money([pay('new', 3500, new Date(now - HOLD_MS - 1))], []).left, 3500);
  assert.equal(money([pay('e1', 0.1), pay('e2', 0.2)], [exp('e1', 0.1), exp('e2', 0.2)], 0.3).left, 0, 'paise add up');
  assert.equal(money([pay('e1', 1000)], [exp('e1', 1000)], null).left, 0, 'no fee, nothing to pay');
});

test('the state of a work', () => {
  const s = (fee, paid, waiting = 0, dead = false) => stateOf({ fee, paid, waiting, left: Math.max(0, (fee ?? 0) - paid - waiting), dead });
  assert.deepEqual([s(null, 0), s(3500, 0), s(3500, 1000), s(3500, 3500), s(3500, 0, 3500), s(3500, 1000, 0, true)], ['none', 'owed', 'part', 'paid', 'waiting', 'settle']);
});

test('the cost of the booking: the fee, or what was paid when that is more; never twice with an old payout', () => {
  const m = (paid, waiting = 0, old = 0) => ({ paid, waiting, old });
  assert.equal(costOf({ fee: 3500 }, m(0)), 350000);
  assert.equal(costOf({ fee: 3500 }, m(3500)), 350000);
  assert.equal(costOf({ fee: null }, m(1000)), 100000);
  assert.equal(costOf({ fee: 3500 }, m(1000), true), 100000, 'cancelled: only what went out');
  assert.equal(costOf({ fee: 3500 }, m(3500, 0, 3500)), 0, 'paid through Artist Payouts: counted there');
});

test('a cancelled or deleted booking: an unpaid fee is not a work any more, a paid one stays to settle', () => {
  const dead = { bookings: [B({ status: 'cancelled' })] };
  assert.equal(rowsOf({ ...dead, works: [W()] }).length, 0);
  const paid = { works: [W({ payments: [{ expenseId: 'e1', amount: 1000 }] })], records: new Map([exp('e1', 1000)]) };
  assert.deepEqual(rowsOf({ ...dead, ...paid }).map((r) => [r.state, r.paid]), [['settle', 1000]]);
  const gone = rowsOf({ bookings: [], works: [W({ ...paid.works[0], clientName: 'Fathima', workDate: '2026-12-10' })], records: paid.records });
  assert.deepEqual(gone.map((r) => [r.state, r.customerName, r.firstDay, r.status]), [['settle', 'Fathima', '2026-12-10', 'deleted']]);
  const s = summarize(rowsOf({ ...dead, ...paid }));
  assert.deepEqual([s.works, s.paid, s.left, s.settle], [0, 1000, 0, 1]);
});

test('names typed in the Temporary staff box: shown by themselves, and theirs once somebody says who it is', () => {
  const typed = { bookings: [B({ temporaryStaffDetails: 'Safa (hair), Rinu' })] };
  const none = rowsOf(typed);
  assert.deepEqual(none.map((r) => [r.associateName, r.typed, r.state]), [['Safa', true, 'typed'], ['Rinu', true, 'typed']]);
  const [k1, k2] = none.map((r) => r.typedKey);
  const chosen = rowsOf({ ...typed, choices: new Map([[k1, 'a1'], [k2, null]]) });
  assert.deepEqual(chosen.map((r) => [r.associateId, r.associateName, r.state, r.typed, r.parts]), [['a1', 'Safa K', 'none', false, ['Hair']]], 'one is Safa, the other is not a name');
  assert.equal(rowsOf({ ...typed, works: [W()], choices: new Map([[k1, 'a1'], [k2, null]]) }).length, 1, 'already on the booking: once');
  assert.equal(asOutsideWorks(none).length, 0, 'the weekly report counts a typed name only after somebody said who it is');
  assert.equal(asOutsideWorks(chosen)[0].associateName, 'Safa K');
});

test('cards, filters and the list of people', () => {
  const bookings = [B(), B({ _id: 'b2', bookingNumber: 'BK2', customerName: 'Anjali', selectedDates: ['2026-12-20'], serviceStart: '2026-12-20T04:00:00Z', temporaryStaffDetails: 'Rinu' })];
  const works = [W({ payments: [{ expenseId: 'e1', amount: 1000 }] }), W({ _id: 'b2_a1', bookingId: 'b2', fee: null }), W({ _id: 'b2_a2', bookingId: 'b2', associateId: 'a2', fee: 2000 })];
  const rows = workRows({ bookings, works, people, records: new Map([exp('e1', 1000)]) });
  const s = summarize(rows);
  assert.deepEqual([s.works, s.associates, s.typed, s.fee, s.paid, s.left, s.noFee], [4, 3, 1, 5500, 1000, 4500, 1]);
  assert.equal(filterRows(rows, { state: 'topay' }).length, 2);
  assert.equal(filterRows(rows, { state: 'none' }).length, 1);
  assert.equal(filterRows(rows, { associateId: 'a2' })[0].customerName, 'Anjali');
  assert.equal(filterRows(rows, { search: 'safa anjali' }).length, 1);
  assert.deepEqual([totalsByPerson(rows).get('a1').works, totalsByPerson(rows).get('a1').lastDay], [2, '2026-12-20']);
  const hidden = withoutMoney(rows[0]);
  assert.deepEqual([hidden.fee, hidden.paid, hidden.left, hidden.list, hidden.state, hidden.cost], [null, null, null, [], '', null]);
});

test('what cannot be paid', () => {
  const row = (over) => ({ associateName: 'Safa', customerName: 'Fathima', fee: 3500, left: 2500, state: 'part', ...over });
  assert.equal(payRefusal({ row: row(), amount: 2500 }), null);
  assert.match(payRefusal({ row: row(), amount: 2501 }), /only ₹2,500 is left/);
  assert.match(payRefusal({ row: row({ left: 0, state: 'paid' }), amount: 1 }), /nothing is left/);
  assert.match(payRefusal({ row: row({ fee: null }), amount: 1 }), /add the fee first/);
  assert.match(payRefusal({ row: row({ state: 'settle' }), amount: 1 }), /cancelled/);
  for (const a of [0, -1, 'x', null]) assert.match(payRefusal({ row: row(), amount: a }), /type the amount/);
});

// ── the fee as an entry Accounts approves or rejects (2027-01-01) ────────────

test('a rejected fee: nothing owed, no cost, not in the totals; a payment already made still shows', () => {
  const no = { status: 'rejected', note: 'Agreed ₹2,500', byName: 'Anu', at: '2026-12-12T06:00:00Z' };
  const [r] = rowsOf({ works: [W({ decision: no })] });
  assert.deepEqual([r.state, r.fee, r.left, r.cost, r.decision.note, r.decision.day], ['rejected', 3500, 0, 0, 'Agreed ₹2,500', '2026-12-12']);
  const s = summarize([r]);
  assert.deepEqual([s.works, s.fee, s.left, s.pending, s.rejected, s.rejectedFee], [1, 0, 0, 0, 1, 3500]);
  assert.match(payRefusal({ row: r, amount: 100 }), /rejected/);
  assert.equal(filterRows([r], { state: 'topay' }).length, 0);
  assert.equal(filterRows([r], { state: 'rejected' }).length, 1);
  assert.equal(asOutsideWorks([r]).length, 1, 'the work was still done by somebody from outside');
  assert.equal(stateOf({ fee: 3500, paid: 100, waiting: 0, left: 0, rejected: true }), 'paid');
});

test('the approver names the fee they saw: refused when it changed since', () => {
  const [row] = rowsOf({ works: [W()] });
  assert.equal(payRefusal({ row, amount: 3500, expectedFee: 3500 }), null);
  assert.equal(payRefusal({ row, amount: 3500 }), null, 'an older app does not send it');
  assert.match(payRefusal({ row, amount: 3000, expectedFee: 3000 }), /changed to ₹3,500/);
});

test('kept from the bride’s payment: waits for the collection, then paid; never more than was collected or is left', () => {
  const now = Date.parse('2026-12-20T06:00:00Z');
  const kept = { expenseId: 'e1', collectionId: 'c1', amount: 3500, at: '2026-12-12T00:00:00Z' };
  const of = (rec) => moneyOf(W({ payments: [kept] }), new Map(rec ? [['e1', rec]] : []), now);
  const open = of({ status: 'pending', unverified: true, amount: 3500 });
  assert.deepEqual([open.waiting, open.checking, open.left, open.list[0].kept, open.list[0].unverified], [3500, 3500, 0, true, true]);
  const ceo = of({ status: 'pending', amount: 3500 });
  assert.deepEqual([ceo.waiting, ceo.checking], [3500, 0], 'verified, but above the CEO’s limit');
  const paid = of({ status: 'approved', amount: 3500 });
  assert.deepEqual([paid.paid, paid.checking, paid.list[0].unverified], [3500, 0, false]);
  assert.equal(of(null).left, 3500, 'the collection was rejected: pending again');
  const [row] = rowsOf({ works: [W()] });
  assert.equal(keptRefusal({ row, amount: 20000, kept: 3500 }), null);
  assert.match(keptRefusal({ row, amount: 20000, kept: 3600 }), /only ₹3,500/);
  assert.match(keptRefusal({ row, amount: 3000, kept: 3500 }), /cannot keep more/);
  assert.match(keptRefusal({ row: null, amount: 1, kept: 1 }), /not on that booking/);
  assert.match(keptRefusal({ row: rowsOf({ works: [W({ fee: null })] })[0], amount: 20000, kept: 100 }), /add the fee first/);
});

test('the same associate, day and fee on two bookings is flagged, never refused', () => {
  const b2 = B({ _id: 'b2', bookingNumber: 'BK2', customerName: 'Aysha', selectedDates: ['2026-12-11'], serviceStart: '2026-12-11T04:00:00Z' });
  const two = (over) => workRows({ bookings: [B(), b2], works: [W(), W({ _id: 'b2_a1', bookingId: 'b2', ...over })], people });
  assert.deepEqual(two({}).map((r) => r.sameAs.map((x) => x.customerName)), [['Aysha'], ['Fathima']]);
  for (const over of [{ fee: 3000 }, { associateId: 'a2' }, { decision: { status: 'rejected' } }, { fee: null }]) assert.deepEqual(two(over).map((r) => r.sameAs.length), [0, 0], JSON.stringify(over));
});

test('reasons, photos and history lines', () => {
  assert.ok(cleanReason('no', 'it is rejected').error);
  assert.equal(cleanReason('  too   much ', 'x').value, 'too much');
  assert.ok(cleanPhoto('javascript:alert(1)').error);
  assert.deepEqual([cleanPhoto('').value, cleanPhoto('https://x.test/a.jpg').value], ['', 'https://x.test/a.jpg']);
  const { history } = pushHistory(historyLine({ action: 'fee', from: null, to: 3500, byName: 'Asha' }));
  assert.deepEqual([history.$slice, history.$each[0].action, history.$each[0].to], [-HISTORY_CAP, 'fee', 3500]);
  const hidden = withoutMoney(rowsOf({ works: [W({ feeNote: 'x', billImage: 'https://x.test/a.jpg', history: [{ action: 'fee', to: 3500 }] })] })[0]);
  assert.deepEqual([hidden.feeNote, hidden.billImage, hidden.history, hidden.collected, hidden.decision, hidden.sameAs], ['', '', [], [], null, []]);
});
