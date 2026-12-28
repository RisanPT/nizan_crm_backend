// Pure unit tests: node --test tests/visitCompletion.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { completionAfterVisit } from '../utils/visitCompletion.js';

const lead = (id) => ({ employeeId: id, artistName: id, roleType: 'lead' });
const line = (days, id, extra = {}) => ({ service: 'S', selectedDates: days, assignedStaff: [lead(id)], status: 'confirmed', ...extra });
const D1 = '2027-01-02';
const D2 = '2027-01-03';

test('one work: only when the server says the booking is done', () => {
  const b = { status: 'confirmed', selectedDates: [D1], bookingItems: [line([D1], 'a')] };
  assert.equal(completionAfterVisit(b, D1, ['a']), null);
  assert.deepEqual(completionAfterVisit(b, D1, ['a'], { bookingDone: true }), { lines: [0], booking: true });
  const none = { status: 'confirmed', selectedDates: [D1], assignedStaff: [lead('a')], bookingItems: [] };
  assert.deepEqual(completionAfterVisit(none, D1, ['a'], { bookingDone: true }), { lines: [], booking: true });
});

test('several works: only the closed lead’s package of that day', () => {
  const b = { status: 'confirmed', bookingItems: [line([D1], 'a'), line([D1], 'b'), line([D2], 'a')] };
  assert.deepEqual(completionAfterVisit(b, D1, ['a']), { lines: [0], booking: false });
  assert.deepEqual(completionAfterVisit(b, D1, new Set(['a', 'b'])), { lines: [0, 1], booking: false });
  assert.equal(completionAfterVisit(b, D1, []), null, 'nobody closed');
});

test('the booking is completed once every package is over', () => {
  const b = { status: 'confirmed', bookingItems: [line([D1], 'a'), line([D2], 'a', { status: 'completed' }), line([D2], 'b', { status: 'Cancelled' })] };
  assert.deepEqual(completionAfterVisit(b, D1, ['a']), { lines: [0], booking: true });
  assert.deepEqual(completionAfterVisit({ status: 'confirmed', bookingItems: [line([D1], 'a'), line([D2], 'a')] }, D2, ['a'], { bookingDone: true }), { lines: [1], booking: true });
});

test('a postponed or cancelled package is left as it is', () => {
  const b = { status: 'confirmed', bookingItems: [line([D1], 'a', { status: 'postponed' }), line([D1], 'a', { status: 'cancelled' }), line([D2], 'a')] };
  assert.equal(completionAfterVisit(b, D1, ['a']), null);
});

test('one package over two dates is completed on its last', () => {
  const b = { status: 'confirmed', bookingItems: [line([D1, D2], 'a'), line(['2027-01-05'], 'b')] };
  assert.equal(completionAfterVisit(b, D1, ['a']), null);
  assert.deepEqual(completionAfterVisit(b, D2, ['a']), { lines: [0], booking: false });
});

test('a completed booking is not touched again', () => {
  assert.equal(completionAfterVisit({ status: 'Completed', bookingItems: [line([D1], 'a')] }, D1, ['a'], { bookingDone: true }), null);
  assert.equal(completionAfterVisit(null, D1, ['a']), null);
});
