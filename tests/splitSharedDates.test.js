// A booking's dates that share one record get one package line each, the bill unchanged: node --test tests/splitSharedDates.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { billedTotal, istHhmm, sharesDates, splitSharedDates } from '../utils/splitSharedDates.js';

const team = [
  { employeeId: 'e1', artistName: 'Lead One', role: 'Lead Artist' },
  { employeeId: 'e2', artistName: 'Assistant Two', role: 'Assistant' },
];

// a bride's booking as stored: 26 + 27 Dec, no package lines, a map per date, ₹35,000 + ₹3,000 for the 2nd date
const twoDates = (extra = {}) => ({
  _id: 'b1',
  packageId: 'pkg-airbrush',
  service: 'Airbrush',
  eventSlot: 'mrng slot',
  selectedDates: ['2026-12-26', '2026-12-27'],
  bookingDate: new Date('2026-12-26T00:00:00.000Z'),
  serviceStart: new Date('2026-12-25T21:30:00.000Z'),
  serviceEnd: new Date('2026-12-27T01:30:00.000Z'),
  totalPrice: 38000,
  advanceAmount: 3000,
  mapUrl: '',
  dateMaps: { '2026-12-26': 'https://maps.example/hall-26', '2026-12-27': 'https://maps.example/home-27' },
  outfitDetails: 'SAREE',
  staffInstructions: 'saree draping and long hair extension',
  internalRemarks: '',
  assignedStaff: team,
  districtId: 'd1',
  addons: [],
  bookingItems: [],
  ...extra,
});

test('India time of a stored instant', () => {
  assert.equal(istHhmm(new Date('2026-12-25T21:30:00.000Z')), '03:00');
  assert.equal(istHhmm(new Date('2026-12-27T01:30:00.000Z')), '07:00');
  assert.equal(istHhmm(null), '');
});

test('a booking without package lines on 2 dates → one line per date; the bill, the advance and each date stay the same', () => {
  const b = twoDates();
  assert.equal(sharesDates(b), true);
  const { bookingItems, addons } = splitSharedDates(b);
  assert.deepEqual(addons, []);
  assert.deepEqual(
    bookingItems.map((i) => [i.selectedDates, i.packageId, i.totalPrice, i.advanceAmount, i.mapUrl, i.startTime, i.endTime]),
    [
      [['2026-12-26'], 'pkg-airbrush', 35000, 3000, 'https://maps.example/hall-26', '03:00', '07:00'],
      [['2026-12-27'], null, 3000, 0, 'https://maps.example/home-27', '03:00', '07:00'],
    ],
  );
  for (const it of bookingItems) {
    assert.equal(it.service, 'Airbrush');
    assert.equal(it.eventSlot, 'mrng slot');
    assert.equal(it.outfitDetails, 'SAREE');
    assert.equal(it.staffInstructions, 'saree draping and long hair extension');
    assert.deepEqual(it.assignedStaff.map((s) => s.artistName), ['Lead One', 'Assistant Two']);
    assert.equal(it.districtId, 'd1');
    assert.equal(it.status, '', 'inherits the booking status');
  }
  assert.notEqual(bookingItems[0].assignedStaff, bookingItems[1].assignedStaff, 'each line its own team list');
  assert.equal(billedTotal({ ...b, bookingItems, addons }), billedTotal(b));
});

test("the booking's add-ons move onto the first date's line; the bill is unchanged", () => {
  const b = twoDates({ totalPrice: 38000 + 1500 + 2 * 2000, addons: [
    { service: 'Hair extension', amount: 1500, persons: 1 },
    { service: 'Guest makeup', amount: 2000, persons: 2 },
  ] });
  const next = splitSharedDates(b);
  assert.deepEqual(next.bookingItems.map((i) => [i.totalPrice, i.addons.length]), [[35000, 2], [3000, 0]]);
  assert.equal(billedTotal({ ...b, ...next }), billedTotal(b));
});

test('one package line on 2 dates + another line → 3 lines; the further date of the line is ₹0 (billed once)', () => {
  const b = {
    _id: 'b2',
    selectedDates: ['2026-12-26', '2026-12-27'],
    totalPrice: 55000,
    addons: [],
    bookingItems: [
      { packageId: 'pkg-bridal', service: 'Bridal', selectedDates: ['2026-12-26', '2026-12-27'], totalPrice: 35000, advanceAmount: 5000, startTime: '06:00', endTime: '09:00', internalRemarks: 'both days', assignedStaff: team, addons: [] },
      { packageId: 'pkg-party', service: 'Party', selectedDates: ['2026-12-26'], totalPrice: 20000, advanceAmount: 3000, startTime: '13:00', endTime: '16:00', addons: [] },
    ],
  };
  const next = splitSharedDates(b);
  assert.deepEqual(
    next.bookingItems.map((i) => [i.service, i.packageId, i.selectedDates[0], i.totalPrice, i.advanceAmount, i.startTime, i.internalRemarks ?? '']),
    [
      ['Bridal', 'pkg-bridal', '2026-12-26', 35000, 5000, '06:00', 'both days'],
      ['Bridal', null, '2026-12-27', 0, 0, '06:00', 'both days'],
      ['Party', 'pkg-party', '2026-12-26', 20000, 3000, '13:00', ''],
    ],
  );
  assert.equal(billedTotal({ ...b, ...next }), billedTotal(b));
});

test('a booking where no date shares is left alone', () => {
  assert.equal(splitSharedDates(twoDates({ selectedDates: ['2026-12-26'] })), null);
  assert.equal(
    splitSharedDates({ selectedDates: ['2026-12-26'], bookingItems: [{ service: 'Platinum', selectedDates: ['2026-12-26'], totalPrice: 20000 }] }),
    null,
  );
});
