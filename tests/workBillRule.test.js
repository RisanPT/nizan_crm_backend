import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mealOnceRule, teamRule, workTeamIds } from '../utils/workBillRule.js';

// A two-day booking: the engagement (20 Dec) by Asha + Beena, the wedding (21 Dec) by Chitra.
const two = {
  customerName: 'Bride', bookingNumber: 'BK-1', selectedDates: ['2026-12-20', '2026-12-21'],
  bookingItems: [
    { service: 'Engagement', selectedDates: ['2026-12-20'], assignedStaff: [{ employeeId: 'a', artistName: 'Asha', roleType: 'lead' }, { employeeId: 'b', artistName: 'Beena', roleType: 'assistant' }] },
    { service: 'Wedding', selectedDates: ['2026-12-21'], assignedStaff: [{ employeeId: 'c', artistName: 'Chitra', roleType: 'lead' }] },
  ],
};
const at = (day, hhmm = '08:00') => new Date(`${day}T${hhmm}:00+05:30`);

test('the team that day: only the artists of that day\'s packages; a day that is not a work day → anyone on the work', () => {
  assert.deepEqual(workTeamIds(two, '2026-12-20').sort(), ['a', 'b']);
  assert.deepEqual(workTeamIds(two, '2026-12-21'), ['c']);
  assert.deepEqual(workTeamIds(two, '2026-12-19').sort(), ['a', 'b', 'c']);
});

test('a bill under the work by someone on that day\'s team passes; the other team is refused', () => {
  assert.equal(teamRule({ booking: two, employeeId: 'a', at: at('2026-12-20') }), null);
  const p = teamRule({ booking: two, employeeId: 'c', at: at('2026-12-20'), employeeName: 'Chitra' });
  assert.equal(p.code, 'not_on_team');
  assert.equal(p.message, "Chitra wasn't on this work's team on 20 Dec. Put the bill under her own work.");
  assert.equal(teamRule({ booking: two, employeeId: 'c', at: at('2026-12-21') }), null, 'her own day');
  assert.equal(teamRule({ booking: two, employeeId: 'x', at: at('2026-12-19') }).code, 'not_on_team', 'never on the work');
});

test('one booking with no packages: its assigned staff on its day', () => {
  const one = { selectedDates: ['2026-12-22'], assignedStaff: [{ employeeId: 'a', roleType: 'lead' }, { employeeId: 'd', roleType: 'driver' }] };
  assert.equal(teamRule({ booking: one, employeeId: 'a', at: at('2026-12-22') }), null);
  assert.equal(teamRule({ booking: one, employeeId: 'd', at: at('2026-12-22') }).code, 'not_on_team', 'the driver is not on the artists\' team');
});

test('each meal once: a meal already billed under the work is refused, naming who billed it', () => {
  assert.equal(mealOnceRule({ meals: ['breakfast'], booking: two, day: '2026-12-20', others: [] }), null);
  assert.equal(mealOnceRule({ meals: ['lunch'], booking: two, day: '2026-12-20', others: [{ meals: ['breakfast'], amount: 600, name: 'Asha' }] }), null);
  const p = mealOnceRule({ meals: ['breakfast'], booking: two, day: '2026-12-20', others: [{ meals: ['breakfast'], amount: 600, name: 'Asha' }] });
  assert.equal(p.code, 'meal_billed');
  assert.deepEqual(p.meals, ['breakfast']);
  assert.equal(p.message, 'Breakfast for this work on 20 Dec is already billed (₹600 by Asha). Add to that bill instead.');
});

test('each meal once: a bill of several meals is refused when any one of them is taken', () => {
  const p = mealOnceRule({
    meals: ['breakfast', 'lunch', 'dinner'], booking: two, day: '2026-12-20',
    others: [{ meals: ['lunch'], amount: 900, name: 'Beena' }, { meals: ['dinner', 'snacks'], amount: 1200, name: 'Asha' }],
  });
  assert.deepEqual(p.meals, ['lunch', 'dinner']);
  assert.equal(p.message, 'Lunch and dinner for this work on 20 Dec are already billed (₹900 by Beena, ₹1,200 by Asha). Add to that bill instead.');
});

test('the messages stay short enough for the app to show (≤ 180 characters), whatever the names', () => {
  const long = 'Fathimathul Shahana Abdul Rasheed Kunjumuhammed';
  assert.ok(teamRule({ booking: two, employeeId: 'zz', at: at('2026-12-20'), employeeName: long }).message.length <= 180);
  const many = ['a', 'b', 'c', 'd'].map((n) => ({ meals: ['breakfast', 'lunch', 'snacks', 'dinner'], amount: 123456.75, name: long }));
  const p = mealOnceRule({ meals: ['breakfast', 'lunch', 'snacks', 'dinner'], booking: two, day: '2026-12-20', others: many });
  assert.ok(p.message.length <= 180, `${p.message.length}: ${p.message}`);
  assert.match(p.message, /\+2 more/);
});
