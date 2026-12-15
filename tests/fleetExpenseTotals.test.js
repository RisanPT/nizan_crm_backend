import test from 'node:test';
import assert from 'node:assert/strict';
import { FLEET_EXPENSE_CATEGORIES, foldFleetExpenses } from '../utils/fleetExpenseTotals.js';

const row = (status, category, amount, extra = {}) => ({ status, category, amount, count: 1, vehicleId: null, driverId: null, ...extra });

test('approved bills count; waiting ones are shown apart; rejected ones never count', () => {
  const r = foldFleetExpenses(
    [
      row('approved', 'fuel', 3000, { vehicleId: 'v1', driverId: 'd1' }),
      row('approved', 'toll', 250, { vehicleId: 'v1', driverId: 'd1' }),
      row('pending', 'fuel', 1800, { vehicleId: 'v1' }),
      row('rejected', 'fuel', 9999, { vehicleId: 'v1' }),
    ],
    { totalKm: 130 }
  );
  assert.equal(r.totals.total, 3250);
  assert.equal(r.totals.count, 2);
  assert.deepEqual(r.totals.pending, { amount: 1800, count: 1 });
  assert.equal(r.totals.perKm, 25);
  assert.deepEqual(r.byVehicle.get('v1'), { total: 3250, fuel: 3000, count: 2 });
  assert.deepEqual(r.byDriver.get('d1'), { total: 3250, count: 2 });
});

test('by category: biggest first, with the % of the total; grouped rows keep their counts', () => {
  const r = foldFleetExpenses([
    row('approved', 'fuel', 6000, { count: 3, vehicleId: 'v1' }),
    row('approved', 'service', 3000, { vehicleId: 'v2' }),
    row('approved', 'outsource_salary', 1000, { driverId: 'd9' }),
    row('approved', 'bogus', 0.4),
  ]);
  assert.deepEqual(
    r.totals.byCategory.map((c) => [c.category, c.amount, c.count, c.pct]),
    [
      ['fuel', 6000, 3, 60],
      ['service', 3000, 1, 30],
      ['outsource_salary', 1000, 1, 10],
      ['other', 0, 1, 0],
    ]
  );
  assert.equal(r.totals.byCategory.find((c) => c.category === 'outsource_salary').label, 'Outsource driver pay');
  assert.equal(r.totals.count, 6);
  assert.deepEqual(r.unassigned, { amount: 0, count: 1 }, 'a bill with no vehicle and no driver is still in the total');
  assert.equal(r.byDriver.get('d9').total, 1000, 'an outsourced driver’s pay has no vehicle but is still theirs');
});

test('nothing spent, or no km: no ₹/km and no categories', () => {
  const none = foldFleetExpenses([], { totalKm: 500 });
  assert.equal(none.totals.total, 0);
  assert.equal(none.totals.perKm, null);
  assert.deepEqual(none.totals.byCategory, []);
  assert.equal(foldFleetExpenses([row('approved', 'fuel', 500)], { totalKm: 0 }).totals.perKm, null);
  assert.deepEqual(foldFleetExpenses([row('pending', 'fuel', 500)]).totals.pending, { amount: 500, count: 1 });
});

test('the categories are the bill model’s categories', async () => {
  const { default: FuelExpense } = await import('../models/FuelExpense.js');
  const enumKeys = FuelExpense.schema.path('category').enumValues;
  assert.deepEqual([...FLEET_EXPENSE_CATEGORIES.map((c) => c.key)].sort(), [...enumKeys].sort());
});
