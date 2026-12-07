import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dueDayOf, expectedOf, stateOf, checkRows, checkTotals, checkByArtist, rowHasArtist, accountForMode, responsibleOf, isCollectable,
} from '../utils/collectionCheck.js';

const lead = (id, name) => ({ employeeId: id, artistName: name, roleType: 'lead' });
const asst = (id, name) => ({ employeeId: id, artistName: name, roleType: 'assistant' });
const bk = (o) => ({ _id: o.id, bookingNumber: `B-${o.id}`, customerName: o.name ?? `Bride ${o.id}`, status: 'confirmed', totalPrice: 40000, discountAmount: 0, advanceAmount: 10000, assignedStaff: [lead('a1', 'Asha')], ...o });
const col = (o) => ({ _id: o.id, bookingId: o.booking, employeeId: { _id: o.by ?? 'a1', name: o.byName ?? 'Asha' }, amount: o.amount, date: new Date(o.date ?? '2026-12-05T10:00:00Z'), paymentMode: o.mode ?? 'cash', status: o.status ?? 'pending' });
const FROM = '2026-12-01';
const TO = '2026-12-31';
const TODAY = '2026-12-10';

test('the due day is the last work day; a booking with no dates falls on its first day', () => {
  assert.equal(dueDayOf({ selectedDates: ['2026-12-20', '2026-12-05'] }), '2026-12-20');
  assert.equal(dueDayOf({ selectedDates: [], bookingItems: [{ selectedDates: ['2026-12-03'] }, { selectedDates: ['2026-12-09T00:00:00.000'] }] }), '2026-12-09');
  assert.equal(dueDayOf({ serviceStart: new Date('2026-12-04T03:00:00Z') }), '2026-12-04');
  assert.equal(dueDayOf({}), '');
});

test('expected = price − discount − advance, never below zero', () => {
  assert.equal(expectedOf({ totalPrice: 40000, discountAmount: 2000, advanceAmount: 10000 }), 28000);
  assert.equal(expectedOf({ totalPrice: 10000, advanceAmount: 12000 }), 0);
  assert.equal(expectedOf({}), 0);
});

test('the state: waiting beats everything; then nothing due, settled, upcoming, not logged, short', () => {
  const base = { expected: 30000, due: '2026-12-05', today: TODAY };
  assert.equal(stateOf({ ...base, pending: 100, verified: 30000 }).state, 'waiting');
  assert.equal(stateOf({ ...base, expected: 0.4, pending: 0, verified: 0 }).state, 'nothing_due');
  assert.equal(stateOf({ ...base, pending: 0, verified: 29999.6 }).state, 'settled');
  assert.equal(stateOf({ ...base, due: '2026-12-15', pending: 0, verified: 5000 }).state, 'upcoming');
  const nl = stateOf({ ...base, pending: 0, verified: 0 });
  assert.equal(nl.state, 'not_logged');
  assert.equal(nl.daysLate, 5);
  assert.equal(nl.remaining, 30000);
  const sh = stateOf({ ...base, pending: 0, verified: 20000 });
  assert.equal(sh.state, 'short');
  assert.equal(sh.remaining, 10000);
  // the due day itself counts as passed
  assert.equal(stateOf({ ...base, due: TODAY, pending: 0, verified: 0 }).state, 'not_logged');
  // logged more than expected is flagged
  assert.equal(stateOf({ ...base, pending: 0, verified: 31000 }).overBy, 1000);
});

test('only confirmed work is checked', () => {
  for (const s of ['cancelled', 'Cancelled', 'pending', 'lost', 'draft', 'rejected', 'postponed']) assert.equal(isCollectable({ status: s }), false, s);
  for (const s of ['confirmed', 'completed', 'in_progress', '']) assert.equal(isCollectable({ status: s }), true, s);
});

test('the rows: one per booking due in the month, every collection of it counted whatever its date', () => {
  const bookings = [
    bk({ id: 'b1', selectedDates: ['2026-12-05'] }), // logged + verified in full
    bk({ id: 'b2', selectedDates: ['2026-12-06'] }), // nothing logged → not logged
    bk({ id: 'b3', selectedDates: ['2026-12-20'] }), // ahead → upcoming
    bk({ id: 'b4', selectedDates: ['2026-11-28', '2026-12-02'] }), // due in Dec; part collected in Nov
    bk({ id: 'b5', selectedDates: ['2026-12-30', '2027-01-02'] }), // due in January → not in December
    bk({ id: 'b6', selectedDates: ['2026-12-07'], status: 'cancelled' }),
    bk({ id: 'b7', selectedDates: ['2026-12-08'], advanceAmount: 40000 }), // paid up front
    bk({ id: 'b8', selectedDates: ['2026-12-09'] }), // only a rejected one → not logged
  ];
  const collections = [
    col({ id: 'c1', booking: 'b1', amount: 30000, status: 'verified' }),
    col({ id: 'c2', booking: 'b4', amount: 10000, status: 'verified', date: '2026-11-28T10:00:00Z' }),
    col({ id: 'c3', booking: 'b4', amount: 20000, status: 'pending', mode: 'upi', by: 'a2', byName: 'Bina' }),
    col({ id: 'c4', booking: 'b8', amount: 30000, status: 'rejected' }),
  ];
  const rows = checkRows({ bookings, collections, from: FROM, to: TO, today: TODAY, reminded: new Map([['b2', new Date('2026-12-09T05:00:00Z')]]) });
  assert.deepEqual(rows.map((r) => [r.bookingId, r.state]), [
    ['b4', 'waiting'],
    ['b1', 'settled'],
    ['b2', 'not_logged'],
    ['b7', 'nothing_due'],
    ['b8', 'not_logged'],
    ['b3', 'upcoming'],
  ]);
  const b4 = rows.find((r) => r.bookingId === 'b4');
  assert.equal(b4.dueDay, '2026-12-02');
  assert.deepEqual(b4.days, ['2026-11-28', '2026-12-02']);
  assert.equal(b4.verified, 10000);
  assert.equal(b4.pending, 20000);
  assert.equal(b4.logged, 30000);
  assert.equal(b4.remaining, 0);
  assert.deepEqual(b4.collections.map((c) => [c.id, c.status, c.by, c.mode]), [['c2', 'verified', 'Asha', 'cash'], ['c3', 'pending', 'Bina', 'upi']]);
  assert.equal(rows.find((r) => r.bookingId === 'b8').rejected, 30000);
  assert.equal(rows.find((r) => r.bookingId === 'b2').remindedAt.toISOString(), '2026-12-09T05:00:00.000Z');
  assert.equal(rows.find((r) => r.bookingId === 'b2').daysLate, 4);

  const t = checkTotals(rows);
  assert.equal(t.works, 6);
  assert.equal(t.expected, 150000); // 5 × 30,000 + 0
  assert.equal(t.verified, 40000);
  assert.equal(t.pending, 20000);
  assert.equal(t.notLogged, 60000);
  assert.equal(t.upcoming, 30000);
  assert.equal(t.short, 0);
  assert.equal(t.counts.not_logged, 2);
  assert.equal(t.counts.waiting, 1);
  assert.equal(t.pendingCollections, 1);
  assert.deepEqual(t.pendingByMode, { upi: { count: 1, amount: 20000 } });
  assert.equal(t.verifiedPct, 27);
});

test('who should log: the leads, else the whole team; the per-artist table counts a work under its first lead', () => {
  const two = bk({ id: 'x', selectedDates: ['2026-12-03'], assignedStaff: [asst('a3', 'Cia'), lead('a1', 'Asha'), lead('a2', 'Bina'), { employeeId: 'd1', roleType: 'driver' }] });
  assert.deepEqual(responsibleOf(two).map((a) => a.employeeId), ['a1', 'a2']);
  const noLead = bk({ id: 'y', selectedDates: ['2026-12-04'], assignedStaff: [asst('a3', 'Cia')] });
  assert.deepEqual(responsibleOf(noLead).map((a) => a.employeeId), ['a3']);
  const none = bk({ id: 'z', selectedDates: ['2026-12-04'], assignedStaff: [] });
  const rows = checkRows({ bookings: [two, noLead, none], collections: [], from: FROM, to: TO, today: TODAY });
  const by = checkByArtist(rows);
  assert.deepEqual(by.map((a) => [a.name, a.works, a.notLoggedCount]), [['Asha', 1, 1], ['Cia', 1, 1], ['No artist assigned', 1, 1]]);
  assert.equal(rowHasArtist(rows[0], 'a3'), true);
  assert.equal(rowHasArtist(rows[0], 'zz'), false);
  assert.equal(rowHasArtist(rows[0], ''), true);
});

test('the account for a payment mode in "Verify all": its own, else Other\'s, else none', () => {
  assert.equal(accountForMode({ cash: 'C', upi: 'U', other: 'O' }, 'cash'), 'C');
  assert.equal(accountForMode({ cash: 'C', other: 'O' }, 'bank_transfer'), 'O');
  assert.equal(accountForMode({ cash: 'C' }, 'upi'), '');
  assert.equal(accountForMode(null, 'cash'), '');
});
