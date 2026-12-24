// Pure unit tests: node --test tests/myWorks.test.js
// An artist's "My works" list (utils/myWorks.js): one row per day she works, upcoming soonest first, a day that is over moves to
// Completed (flagged autoDone when the work was never marked completed), cancelled works never listed, and the figures above the list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { artistDays, dayCompleted, istTime, myWorkRows, myWorkSummary, workOnArtistDay } from '../utils/myWorks.js';

const ME = '64a000000000000000000001';
const OTHER = '64a000000000000000000002';
const DRIVER = '64a000000000000000000009';
const lead = (id) => ({ employeeId: id, artistName: 'x', roleType: 'lead' });
const asst = (id) => ({ employeeId: id, artistName: 'y', roleType: 'assistant' });
const TODAY = '2026-12-07';

// an IST wall-clock time on a day, as the booking stores serviceStart / serviceEnd
const at = (day, hhmm) => new Date(`${day}T${hhmm}:00+05:30`);
const work = (id, day, extra = {}) => ({
  _id: id,
  status: 'confirmed',
  totalPrice: 10000,
  selectedDates: [day],
  serviceStart: at(day, '06:00'),
  serviceEnd: at(day, '09:00'),
  assignedStaff: [lead(ME)],
  ...extra,
});

test('istTime gives the IST wall clock', () => {
  assert.equal(istTime(at('2026-12-07', '06:30')), '06:30');
  assert.equal(istTime(new Date('2026-12-07T20:00:00Z')), '01:30'); // the next IST day, after midnight
  assert.equal(istTime(null), '');
  assert.equal(istTime('nope'), '');
});

test('artistDays: a three-day work on the booking is three days, with the booking hours', () => {
  const b = work('b1', '2026-12-08', { selectedDates: ['2026-12-10', '2026-12-08', '2026-12-09'] });
  assert.deepEqual(artistDays(b, ME), [
    { day: '2026-12-08', start: '06:00', end: '09:00' },
    { day: '2026-12-09', start: '06:00', end: '09:00' },
    { day: '2026-12-10', start: '06:00', end: '09:00' },
  ]);
  assert.deepEqual(artistDays(b, OTHER), []);
  assert.deepEqual(artistDays(b, ''), []);
});

test('artistDays: on one package only → only that package days; package times win; time not fixed → blank', () => {
  const b = work('b2', '2026-12-10', {
    selectedDates: ['2026-12-10', '2026-12-12'],
    assignedStaff: [lead(ME), lead(OTHER)],
    bookingItems: [
      { service: 'Engagement', selectedDates: ['2026-12-10'], startTime: '16:00', endTime: '19:30', assignedStaff: [lead(OTHER)] },
      { service: 'Wedding', selectedDates: ['2026-12-12'], startTime: '05:00', endTime: '', assignedStaff: [lead(ME)] },
    ],
  });
  assert.deepEqual(artistDays(b, ME), [{ day: '2026-12-12', start: '05:00', end: '09:00' }]);
  assert.deepEqual(artistDays(b, OTHER), [{ day: '2026-12-10', start: '16:00', end: '19:30' }]);

  const loose = { ...b, bookingItems: b.bookingItems.map((it) => ({ ...it, timeNotFixed: true })) };
  assert.deepEqual(artistDays(loose, ME), [{ day: '2026-12-12', start: '', end: '' }]);
});

test('artistDays: two packages the same day → earliest start, latest end', () => {
  const b = work('b3', '2026-12-10', {
    bookingItems: [
      { service: 'Bride', startTime: '07:00', endTime: '10:00', assignedStaff: [lead(ME)] },
      { service: 'Mother', startTime: '05:30', endTime: '08:00', assignedStaff: [asst(ME)] },
    ],
  });
  assert.deepEqual(artistDays(b, ME), [{ day: '2026-12-10', start: '05:30', end: '10:00' }]);
});

test('artistDays: on the booking but on no package → every day; a driver is not the artist', () => {
  const b = work('b4', '2026-12-10', {
    selectedDates: ['2026-12-10', '2026-12-11'],
    assignedStaff: [lead(ME)],
    bookingItems: [{ service: 'Bride', selectedDates: ['2026-12-10'], assignedStaff: [lead(OTHER)] }],
  });
  // the item has its own team, so ME is a loose booking-level member → on the item's days
  assert.deepEqual(artistDays(b, ME).map((d) => d.day), ['2026-12-10']);
  const driving = work('b5', '2026-12-10', { assignedStaff: [{ employeeId: DRIVER, roleType: 'driver' }] });
  assert.deepEqual(artistDays(driving, DRIVER), []);
});

test('upcoming: soonest day first whatever order the works were entered in, then by start time; past days gone', () => {
  const bookings = [
    work('late', '2026-12-28'), // entered last week
    work('tomorrow', '2026-12-08', { serviceStart: at('2026-12-08', '14:00') }),
    work('tomorrowEarly', '2026-12-08', { serviceStart: at('2026-12-08', '05:00') }),
    work('today', TODAY),
    work('past', '2026-12-05'),
    work('done', '2026-12-09', { status: 'completed' }),
    work('cancelled', '2026-12-09', { status: 'Cancelled' }),
  ];
  const rows = myWorkRows(bookings, ME, { view: 'upcoming', todayKey: TODAY });
  assert.deepEqual(rows.map((r) => r.booking._id), ['today', 'tomorrowEarly', 'tomorrow', 'late']);
  assert.ok(rows.every((r) => r.autoDone === false));
});

test('upcoming: a multi-day work whose first day has passed still lists its days left', () => {
  const b = work('multi', '2026-12-06', { selectedDates: ['2026-12-06', '2026-12-07', '2026-12-08'] });
  const rows = myWorkRows([b], ME, { view: 'upcoming', todayKey: TODAY });
  assert.deepEqual(rows.map((r) => [r.day, r.dayIndex, r.dayCount]), [['2026-12-07', 2, 3], ['2026-12-08', 3, 3]]);
  const done = myWorkRows([b], ME, { view: 'completed', todayKey: TODAY, month: '2026-12' });
  assert.deepEqual(done.map((r) => [r.day, r.dayIndex, r.autoDone]), [['2026-12-06', 1, true]]);
});

test('completed: marked completed or day over (not pending/postponed), newest first, month only, autoDone flagged', () => {
  const bookings = [
    work('timerDone', '2026-12-03', { status: 'completed' }),
    work('dayOver', '2026-12-05'),
    work('doneEarly', '2026-12-09', { status: 'completed' }), // finished on the day ahead of the list
    work('pendingPast', '2026-12-04', { status: 'pending' }),
    work('postponed', '2026-12-04', { status: 'postponed' }),
    work('lost', '2026-12-04', { status: 'lost' }),
    work('lastMonth', '2026-11-28', { status: 'completed' }),
    work('todayOpen', TODAY), // today is not over yet
  ];
  const rows = myWorkRows(bookings, ME, { view: 'completed', todayKey: TODAY, month: '2026-12' });
  assert.deepEqual(rows.map((r) => [r.booking._id, r.autoDone]), [['doneEarly', false], ['dayOver', true], ['timerDone', false]]);
  const nov = myWorkRows(bookings, ME, { view: 'completed', todayKey: TODAY, month: '2026-11' });
  assert.deepEqual(nov.map((r) => r.booking._id), ['lastMonth']);
});

test('summary: next, today, tomorrow, week, month, total and each booking value once', () => {
  const bookings = [
    work('today', TODAY, { totalPrice: 50000, serviceStart: at(TODAY, '04:30') }),
    work('tmr', '2026-12-08', { totalPrice: 25000 }),
    work('three', '2026-12-13', { selectedDates: ['2026-12-13', '2026-12-14'], totalPrice: 100000 }),
    work('jan', '2027-01-03', { totalPrice: 20000 }),
  ];
  const rows = myWorkRows(bookings, ME, { view: 'upcoming', todayKey: TODAY });
  const s = myWorkSummary(rows, 'upcoming', TODAY);
  assert.deepEqual(s.next, { day: TODAY, start: '04:30', bookingId: 'today' });
  assert.equal(s.today, 1);
  assert.equal(s.tomorrow, 1);
  assert.equal(s.thisWeek, 3); // 7th, 8th, 13th (the 14th is the 8th day)
  assert.equal(s.thisMonth, 4);
  assert.equal(s.total, 5);
  assert.equal(s.bookingValue, 195000); // the three-day work counted once

  assert.deepEqual(myWorkSummary([], 'upcoming', TODAY).next, null);
  const done = myWorkRows([work('x', '2026-12-01', { totalPrice: 7000 })], ME, { view: 'completed', todayKey: TODAY, month: '2026-12' });
  assert.deepEqual(myWorkSummary(done, 'completed', TODAY), { done: 1, autoDone: 1, bookingValue: 7000 });
});

test('workOnArtistDay: a later day of a multi-day work is a work ON that day, at that day\'s hours', () => {
  const b = work('m', '2026-12-08', { selectedDates: ['2026-12-08', '2026-12-09', '2026-12-10'] });
  const day2 = workOnArtistDay(b, ME, '2026-12-09');
  assert.equal(istTime(day2.serviceStart), '06:00');
  assert.equal(day2.serviceStart.toISOString(), at('2026-12-09', '06:00').toISOString());
  assert.equal(day2.serviceEnd.toISOString(), at('2026-12-09', '09:00').toISOString());
  assert.equal(day2._id, 'm', 'the same booking');
  assert.equal(b.serviceStart.toISOString(), at('2026-12-08', '06:00').toISOString(), 'the booking itself is not changed');
  assert.equal(workOnArtistDay(b, ME, '2026-12-11'), null, 'not one of its days');
  assert.equal(workOnArtistDay(b, OTHER, '2026-12-09'), null, 'not her work');
});

test('workOnArtistDay: her package\'s own hours that day; a time not fixed falls back to the booking\'s; past midnight ends next day', () => {
  const b = work('p', '2026-12-10', {
    selectedDates: ['2026-12-10', '2026-12-12'],
    bookingItems: [
      { service: 'Engagement', selectedDates: ['2026-12-10'], startTime: '16:00', endTime: '19:30', assignedStaff: [lead(OTHER)] },
      { service: 'Wedding', selectedDates: ['2026-12-12'], startTime: '05:00', endTime: '08:00', assignedStaff: [lead(ME)] },
    ],
  });
  const w = workOnArtistDay(b, ME, '2026-12-12');
  assert.deepEqual([istTime(w.serviceStart), istTime(w.serviceEnd)], ['05:00', '08:00']);
  assert.equal(workOnArtistDay(b, ME, '2026-12-10'), null, 'the engagement is not hers');

  const loose = { ...b, bookingItems: b.bookingItems.map((it) => ({ ...it, timeNotFixed: true })) };
  assert.deepEqual([istTime(workOnArtistDay(loose, ME, '2026-12-12').serviceStart)], ['06:00']);

  const late = work('n', '2026-12-10', { bookingItems: [{ service: 'Reception', startTime: '22:00', endTime: '01:00', assignedStaff: [lead(ME)] }] });
  const n = workOnArtistDay(late, ME, '2026-12-10');
  assert.equal(n.serviceEnd - n.serviceStart, 3 * 3600e3);
});

// 2026-12-22: a bride with works on two days (one package line per day). The artist's timer completes one day's work at a time
// (its line), and the booking itself once every line is; the other day stays on her list.
test('a booking of several works: the day whose own line is completed is done, the other day stays upcoming', () => {
  const line = (day, extra = {}) => ({ service: 'Airbrush', selectedDates: [day], assignedStaff: [lead(ME)], status: '', ...extra });
  const b = work('bride', '2026-12-07', {
    selectedDates: ['2026-12-07', '2026-12-08'],
    bookingItems: [line('2026-12-07', { status: 'completed' }), line('2026-12-08')],
  });
  assert.equal(dayCompleted(b, ME, '2026-12-07'), true);
  assert.equal(dayCompleted(b, ME, '2026-12-08'), false);
  const up = myWorkRows([b], ME, { view: 'upcoming', todayKey: TODAY });
  assert.deepEqual(up.map((r) => r.day), ['2026-12-08']);
  const done = myWorkRows([b], ME, { view: 'completed', todayKey: TODAY, month: '2026-12' });
  assert.deepEqual(done.map((r) => [r.day, r.autoDone]), [['2026-12-07', false]]);
  // the booking completed: every day done
  assert.equal(dayCompleted({ ...b, status: 'completed' }, ME, '2026-12-08'), true);
  // a line with no status of its own has the booking's; one line alone follows the booking
  assert.equal(dayCompleted(work('one', '2026-12-07', { bookingItems: [line('2026-12-07', { status: 'completed' })] }), ME, '2026-12-07'), false);
});

test('a day of two lines: done only when every line she is on that day is completed (all of the day\'s when she is on none)', () => {
  const b = work('twoSlots', '2026-12-08', {
    bookingItems: [
      { service: 'Morning', selectedDates: ['2026-12-08'], assignedStaff: [lead(ME)], status: 'completed' },
      { service: 'Evening', selectedDates: ['2026-12-08'], assignedStaff: [lead(OTHER)], status: '' },
    ],
  });
  assert.equal(dayCompleted(b, ME, '2026-12-08'), true); // her line is done; the other artist's is not hers
  assert.equal(dayCompleted(b, OTHER, '2026-12-08'), false);
  assert.equal(dayCompleted(b, DRIVER, '2026-12-08'), false); // on no line: all of the day's lines
});
