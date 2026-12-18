// The Sales Dashboard's booking check: one rule for which bookings it counts and why the others are left out.
//   node --test tests/salesBookingCheck.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { bookingBucket, bookingCheck, CHECK_BUCKETS } from '../utils/salesBookingCheck.js';
import { isSale } from '../controllers/dashboardController.js';

test('a booking is counted exactly when the dashboard calls it a sale and its creator counts', () => {
  const statuses = ['', 'confirmed', 'Confirmed', 'completed', 'in progress', 'pending', 'Pending', 'draft', 'cancelled', 'Canceled', 'rejected', 'lost', ' Cancelled '];
  for (const status of statuses) {
    for (const counts of [true, false]) {
      const bucket = bookingBucket(status, counts);
      assert.ok(CHECK_BUCKETS.includes(bucket));
      assert.equal(bucket === 'counted', isSale({ status }) && counts, `${status} / ${counts}`);
    }
  }
});

test('the reasons: waiting, cancelled, not counted', () => {
  assert.equal(bookingBucket('pending'), 'waiting');
  assert.equal(bookingBucket('draft', false), 'waiting', 'not confirmed comes first');
  assert.equal(bookingBucket('Rejected', false), 'cancelled');
  assert.equal(bookingBucket('confirmed', false), 'not_counted');
  assert.equal(bookingBucket(undefined), 'counted', 'an old booking with no status is a sale, as everywhere else');
});

test('the check adds up to every booking', () => {
  const c = bookingCheck([
    { status: 'confirmed', counts: true },
    { status: 'completed', counts: true },
    { status: 'pending', counts: true },
    { status: 'cancelled', counts: true },
    { status: 'confirmed', counts: false },
  ]);
  assert.deepEqual(c, { total: 5, counted: 2, waiting: 1, cancelled: 1, nonPaying: 0, notCounted: 1, valueGiven: 0 });
  assert.equal(c.counted + c.waiting + c.cancelled + c.notCounted, c.total);
});
