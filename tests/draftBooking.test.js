// Unit tests: node --test tests/draftBooking.test.js
// The Add Booking draft (preview line / Artist step) is read like the saved booking (audit 2026-12-01, B4, A1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { draftBookingOf } from '../services/artistAllocation.js';
import { workUnits } from '../utils/artistAllocation.js';

const D1 = '6a0000000000000000000001';
const D2 = '6a0000000000000000000002';

test('the draft takes the FIRST package\'s district, as the save does — even when it is the base price (empty)', () => {
  const items = [{ service: 'Bride', selectedDates: ['2026-12-12'], startTime: '08:00', endTime: '11:00', districtId: '' }, { service: 'Reception', selectedDates: ['2026-12-12'], startTime: '17:00', endTime: '20:00', districtId: D2 }];
  assert.equal(draftBookingOf({ pincode: '673001', bookingItems: items }).districtId, '');
  assert.equal(draftBookingOf({ pincode: '673001', bookingItems: [{ ...items[0], districtId: D1 }, items[1]] }).districtId, D1);
  assert.equal(draftBookingOf({ pincode: '673001', districtId: D2, bookingItems: items }).districtId, D2, 'an explicit one wins');
});

test('"time not fixed yet" and the untouched 9:00–10:00 reach the ranking as time NOT set', () => {
  const b = draftBookingOf({ pincode: '673001', bookingItems: [
    { service: 'Bride', selectedDates: ['2026-12-12'], startTime: '08:00', endTime: '11:00' },
    { service: 'Family', selectedDates: ['2026-12-12'], timeNotFixed: true },
    { service: 'Mother', selectedDates: ['2026-12-12'], startTime: '09:00', endTime: '10:00' },
  ] });
  assert.deepEqual(workUnits(b, {}).map((u) => u.days[0].timeSet), [true, false, false]);
});
