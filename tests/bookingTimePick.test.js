// Pure unit tests: node --test tests/bookingTimePick.test.js
// The user's rule (2026-12-01): a salesperson chooses the artist only AT BOOKING TIME; after that, CRM / the Artist Head.
import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { BOOKING_TIME_PICK_MIN, mayPickAtBooking } from '../utils/allocationAccess.js';
import { artistsChanged } from '../middleware/artistEditPermission.js';

const user = (role, id = new mongoose.Types.ObjectId()) => ({ _id: id, role, name: 'Arjun' });
/** A booking whose id says it was made [minAgo] minutes ago. */
const madeAgo = (minAgo, createdBy, extra = {}) => ({ _id: mongoose.Types.ObjectId.createFromTime(Math.floor((Date.now() - minAgo * 60_000) / 1000)), createdBy, ...extra });

test('a salesperson may choose the artist of HER booking, just made', () => {
  const me = user('sales');
  assert.equal(mayPickAtBooking(me, madeAgo(0, me._id)), true);
  assert.equal(mayPickAtBooking(me, madeAgo(BOOKING_TIME_PICK_MIN - 1, me._id)), true);
  assert.equal(mayPickAtBooking(user('sales_executive', me._id), madeAgo(5, me._id)), true);
});

test('…not later, not someone else\'s booking, not other roles (they have their own rights)', () => {
  const me = user('sales');
  assert.equal(mayPickAtBooking(me, madeAgo(BOOKING_TIME_PICK_MIN + 1, me._id)), false, 'too late');
  assert.equal(mayPickAtBooking(me, madeAgo(1, new mongoose.Types.ObjectId())), false, 'another salesperson');
  assert.equal(mayPickAtBooking(me, madeAgo(1, null)), false, 'no maker recorded');
  assert.equal(mayPickAtBooking(user('artist', me._id), madeAgo(1, me._id)), false, 'not sales');
  assert.equal(mayPickAtBooking(me, null), false);
});

test('the time comes from the booking id — a back-dated createdAt does not reopen it', () => {
  const me = user('sales');
  const old = madeAgo(120, me._id, { createdAt: new Date() });
  assert.equal(mayPickAtBooking(me, old), false);
  const fresh = madeAgo(2, me._id, { createdAt: new Date('2026-01-01') });
  assert.equal(mayPickAtBooking(me, fresh), true);
});

const staff = (id, roleType = 'lead') => ({ employeeId: id, artistName: id, roleType });

test('the edit lock: putting someone on or taking someone off a package is a change; the same people sent back are not', () => {
  const before = { bookingItems: [{ assignedStaff: [staff('L1'), staff('A1', 'assistant'), staff('D1', 'driver')] }, { assignedStaff: [] }], assignedStaff: [] };
  // unchanged (the app sends the staff with every save — in another order)
  assert.equal(artistsChanged(before, { ...before, bookingItems: [{ assignedStaff: [staff('A1', 'assistant'), staff('L1')] }, { assignedStaff: [] }] }), false);
  // a driver change is not an artist change
  assert.equal(artistsChanged(before, { ...before, bookingItems: [{ assignedStaff: [staff('L1'), staff('A1', 'assistant'), staff('D2', 'driver')] }, { assignedStaff: [] }] }), false);
  // a new lead, an assistant taken off, someone put on the second package
  assert.equal(artistsChanged(before, { ...before, bookingItems: [{ assignedStaff: [staff('L2'), staff('A1', 'assistant')] }, { assignedStaff: [] }] }), true);
  assert.equal(artistsChanged(before, { ...before, bookingItems: [{ assignedStaff: [staff('L1')] }, { assignedStaff: [] }] }), true);
  assert.equal(artistsChanged(before, { ...before, bookingItems: [{ assignedStaff: [staff('L1'), staff('A1', 'assistant')] }, { assignedStaff: [staff('L3')] }] }), true);
  // a booking with no packages: its own staff
  assert.equal(artistsChanged({ assignedStaff: [staff('L1')] }, { assignedStaff: [staff('L1')] }), false);
  assert.equal(artistsChanged({ assignedStaff: [staff('L1')] }, { assignedStaff: [] }), true);
});

test('the edit lock (audit C5): adding a package with nobody on it, reordering or moving the date is not an artist change', () => {
  const p1 = { service: 'Bride', selectedDates: ['2026-12-12'], startTime: '08:00', assignedStaff: [staff('L1'), staff('A1', 'assistant')] };
  const p2 = { service: 'Reception', selectedDates: ['2026-12-12'], startTime: '17:00', assignedStaff: [staff('L2')] };
  const before = { bookingItems: [p1, p2], assignedStaff: [staff('L1'), staff('A1', 'assistant'), staff('L2')] };
  assert.equal(artistsChanged(before, { ...before, bookingItems: [p1, p2, { service: 'Family', selectedDates: ['2026-12-12'] }] }), false, 'a new empty package');
  assert.equal(artistsChanged(before, { ...before, bookingItems: [p2, p1] }), false, 'reordered');
  assert.equal(artistsChanged(before, { ...before, bookingItems: [{ ...p1, selectedDates: ['2026-12-14'], startTime: '07:00' }, p2] }), false, 'moved');
  assert.equal(artistsChanged(before, { ...before, bookingItems: [p1] }), true, 'a package with its artist removed');
  assert.equal(artistsChanged(before, { ...before, bookingItems: [p1, { ...p2, assignedStaff: [staff('L3')] }] }), true, 'another artist');
});
