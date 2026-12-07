import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../utils/leaveCover.js';

// The leave-cover rules (utils/leaveCover.js): emergency dates, which works a leave takes her off, how free a stand-in is, the swap.

const job = (o) => ({ bookingId: 'other', bookingNumber: 'BK-9', start: '09:00', end: '11:00', startMin: 540, endMin: 660, place: { label: 'Calicut' }, ...o });
const day = (d, start = '09:00', end = '11:00', half = 'morning') => {
  const [h1, m1] = start.split(':').map(Number);
  const [h2, m2] = end.split(':').map(Number);
  return { day: d, start, end, startMin: h1 * 60 + m1, endMin: h2 * 60 + m2, half, place: { label: 'Feroke' } };
};
const unit = (o = {}) => ({ bookingId: 'b1', bookingNumber: 'BK-1', unitKey: 'i:0', label: 'Bridal', staff: [{ employeeId: 'her', artistName: 'Nihala', roleType: 'lead' }, { employeeId: 'asst', artistName: 'Asst', roleType: 'assistant' }, { employeeId: 'drv', artistName: 'Driver', roleType: 'driver' }], days: [day('2026-12-08')], ...o });

test('emergency dates: today or tomorrow, at most 7 days, a half day is one day', () => {
  const today = '2026-12-07';
  assert.deepEqual(C.checkEmergencyDates({ fromDay: '2026-12-07', toDay: '', today }), { ok: true, fromDay: '2026-12-07', toDay: '2026-12-07', halfDay: 'none' });
  assert.equal(C.checkEmergencyDates({ fromDay: '2026-12-08', toDay: '2026-12-14', today }).ok, true);
  assert.match(C.checkEmergencyDates({ fromDay: '2026-12-06', today }).message, /past day/);
  assert.match(C.checkEmergencyDates({ fromDay: '2026-12-09', today }).message, /later day/);
  assert.match(C.checkEmergencyDates({ fromDay: '2026-12-08', toDay: '2026-12-15', today }).message, /at most 7 days/);
  assert.match(C.checkEmergencyDates({ fromDay: '2026-12-08', toDay: '2026-12-07', today }).message, /cannot be before/);
  assert.match(C.checkEmergencyDates({ fromDay: '2026-12-07', toDay: '2026-12-08', halfDay: 'first', today }).message, /one day/);
  assert.equal(C.checkEmergencyDates({ fromDay: '2026-12-07', halfDay: 'second_half', today }).halfDay, 'second');
  assert.match(C.checkEmergencyDates({ fromDay: 'soon', today }).message, /Choose the leave dates/);
});

test('a leave hits a work on its days; a half-day leave only the matching half', () => {
  const full = { fromDay: '2026-12-08', toDay: '2026-12-09', halfDay: 'none' };
  assert.equal(C.leaveHits(full, '2026-12-08', 'evening'), true);
  assert.equal(C.leaveHits(full, '2026-12-10', 'morning'), false);
  const morning = { fromDay: '2026-12-08', toDay: '2026-12-08', halfDay: 'first' };
  assert.equal(C.leaveHits(morning, '2026-12-08', 'morning'), true);
  assert.equal(C.leaveHits(morning, '2026-12-08', 'evening'), false);
});

test('the works a leave takes her off: lead or assistant, never as a driver; only her days in the leave, from today', () => {
  const leave = { fromDay: '2026-12-08', toDay: '2026-12-08', halfDay: 'none' };
  const multi = unit({ unitKey: 'i:1', label: 'Wedding + reception', days: [day('2026-12-08'), day('2026-12-09', '17:00', '20:00', 'evening')] });
  const other = unit({ unitKey: 'i:2', staff: [{ employeeId: 'someone', roleType: 'lead' }] });
  const asDriver = unit({ unitKey: 'i:3', staff: [{ employeeId: 'her', roleType: 'driver' }] });
  const w = C.affectedWorks([unit(), multi, other, asDriver], 'her', leave);
  assert.deepEqual(w.map((x) => [x.unit.unitKey, x.role, x.days.map((d) => d.day), x.otherDays]), [['i:0', 'lead', ['2026-12-08'], []], ['i:1', 'lead', ['2026-12-08'], ['2026-12-09']]]);
  assert.equal(C.affectedWorks([unit()], 'asst', leave)[0].role, 'assistant');
  assert.equal(C.affectedWorks([unit()], 'drv', leave).length, 0, 'a driver is the fleet\'s business');
  assert.equal(C.affectedWorks([unit()], 'her', leave, { fromToday: '2026-12-09' }).length, 0, 'a past day needs no cover');
  // an evening half-day leave leaves her morning work alone
  assert.equal(C.affectedWorks([unit()], 'her', { ...leave, halfDay: 'second' }).length, 0);
});

test('how free a stand-in is: on leave, clashing, busy that day, or free — her jobs of this booking do not count', () => {
  const u = unit();
  const jobs = (list) => new Map([['2026-12-08', list]]);
  assert.equal(C.personStatus({ unit: u, jobs: undefined }).status, 'free');
  assert.deepEqual(C.personStatus({ unit: u, jobs: jobs([job({ start: '10:00', end: '12:00', startMin: 600, endMin: 720 })]) }), { status: 'clash', reason: 'Already on #BK-9 10:00 AM–12:00 PM' });
  assert.deepEqual(C.personStatus({ unit: u, jobs: jobs([job({ start: '15:00', end: '17:00', startMin: 900, endMin: 1020 })]) }), { status: 'busy_day', reason: 'Has #BK-9 at 3:00 PM (Calicut) that day' });
  assert.equal(C.personStatus({ unit: u, jobs: jobs([job({ bookingId: 'b1' })]) }).status, 'free', 'the same booking is not a clash');
  assert.equal(C.personStatus({ unit: u, jobs: jobs([]), leaves: [{ fromDay: '2026-12-08', toDay: '2026-12-08', halfDay: 'none' }] }).status, 'on_leave');
  assert.equal(C.personStatus({ unit: u, jobs: jobs([]), leaves: [{ fromDay: '2026-12-08', toDay: '2026-12-08', halfDay: 'second' }] }).status, 'free', 'an evening half-day leave');
  const sorted = C.sortPeople([
    { name: 'Zara', status: 'free', associate: true },
    { name: 'Beena', status: 'clash' },
    { name: 'Asha', status: 'on_leave' },
    { name: 'Mina', status: 'free' },
    { name: 'Dia', status: 'busy_day' },
  ]);
  assert.deepEqual(sorted.map((p) => p.name), ['Mina', 'Zara', 'Dia', 'Beena', 'Asha']);
});

test('the swap: the stand-in takes her place and role; nobody else on the package moves; never twice on one package', () => {
  const staff = unit().staff;
  const entry = C.coverEntry({ _id: 'new', name: 'Sandra', phone: '9', specialization: '', works: ['Bridal', 'Bridal', ''], type: 'in-house' }, 'lead');
  assert.deepEqual(entry, { employeeId: 'new', artistName: 'Sandra', role: 'Lead Artist', specialization: 'Bridal', works: ['Bridal'], phone: '9', type: 'in-house', roleType: 'lead' });
  const after = C.replaceInStaff(staff, 'her', entry);
  assert.deepEqual(after.map((s) => [s.artistName, s.roleType]), [['Sandra', 'lead'], ['Asst', 'assistant'], ['Driver', 'driver']]);
  // the assistant stepping up would be on it twice: her old line goes
  const promoted = C.replaceInStaff(staff, 'her', C.coverEntry({ _id: 'asst', name: 'Asst' }, 'lead'));
  assert.deepEqual(promoted.map((s) => [s.artistName, s.roleType]), [['Asst', 'lead'], ['Driver', 'driver']]);
});

test('an open case closes by itself when its reason goes; it stays open while she is still on the work in her leave', () => {
  const kase = { employeeId: 'her', unitKey: 'i:0', label: 'Bridal', role: 'lead', leaveFrom: '2026-12-08', leaveTo: '2026-12-08', halfDay: 'none', firstDay: '2026-12-08' };
  const booking = { status: 'confirmed' };
  const ok = (b) => b.status !== 'cancelled';
  const args = { kase, booking, units: [unit()], leaveStatus: 'approved', isAllocatable: ok, today: '2026-12-07' };
  assert.equal(C.caseOutcome(args), null);
  assert.equal(C.caseOutcome({ ...args, leaveStatus: 'cancelled' }).outcome, 'leave_cancelled');
  assert.equal(C.caseOutcome({ ...args, booking: { status: 'cancelled' } }).outcome, 'booking_cancelled');
  assert.equal(C.caseOutcome({ ...args, booking: null }).outcome, 'booking_cancelled');
  assert.equal(C.caseOutcome({ ...args, units: [unit({ days: [day('2026-12-10')] })] }).outcome, 'work_moved');
  const changed = C.caseOutcome({ ...args, units: [unit({ staff: [{ employeeId: 'x', artistName: 'Irfana', roleType: 'lead' }] })] });
  assert.deepEqual(changed, { outcome: 'changed_on_booking', note: 'Irfana was put on it on the booking', coverEmployeeId: 'x', coverName: 'Irfana' });
  // the package moved down the list: found by its name
  assert.equal(C.caseOutcome({ ...args, units: [unit({ unitKey: 'i:0', label: 'Mehendi', staff: [] }), unit({ unitKey: 'i:1' })] }), null);
});

test('urgent = today or tomorrow; cases sorted by day then start; a notification line per work', () => {
  assert.equal(C.isUrgent({ firstDay: '2026-12-08' }, '2026-12-07'), true);
  assert.equal(C.isUrgent({ firstDay: '2026-12-09' }, '2026-12-07'), false);
  const sorted = C.sortCases([
    { firstDay: '2026-12-09', days: [{ start: '09:00' }], bookingNumber: 'C' },
    { firstDay: '2026-12-08', days: [{ start: '16:00' }], bookingNumber: 'B' },
    { firstDay: '2026-12-08', days: [{ start: '08:00' }], bookingNumber: 'A' },
  ]);
  assert.deepEqual(sorted.map((c) => c.bookingNumber), ['A', 'B', 'C']);
  assert.equal(C.workLine({ bookingNumber: 'BK-1', customerName: 'Asha', role: 'lead', days: [{ day: '2026-12-08', start: '09:30' }] }), '#BK-1 Asha · 8 Dec 9:30 AM · main artist');
});
