// No-income works (2026-12-17): influencer collaborations, marketing shoots and complimentary works — charged nothing, out of sales,
// their costs marketing cost (utils/workType.js and the rules that use it).
import test from 'node:test';
import assert from 'node:assert/strict';
import { WORK_TYPES, NON_PAYING_WORK_TYPES, workTypeOf, isNonPayingWork, moneyForWorkType, zeroItemCharges } from '../utils/workType.js';
import { bookingBucket, bookingCheck, CHECK_BUCKETS } from '../utils/salesBookingCheck.js';
import { profitRow, summarize, newCosts, addCost } from '../utils/workProfit.js';
import { marketingCosts, freeWorkRows } from '../utils/marketingRevenue.js';
import { makeCountsTowardSales, salesCountMatch } from '../utils/salesRules.js';
import User from '../models/User.js';

test('work types: client is a sale; influencer, marketing shoot and complimentary bring no income', () => {
  assert.deepEqual(WORK_TYPES, ['client', 'influencer', 'marketing_shoot', 'complimentary']);
  assert.deepEqual(NON_PAYING_WORK_TYPES, ['influencer', 'marketing_shoot', 'complimentary']);
  assert.equal(workTypeOf(undefined), 'client', 'an old booking has none: a client work');
  assert.equal(workTypeOf(' Influencer '), 'influencer');
  assert.equal(workTypeOf('freebie'), 'client', 'an unknown type is never free');
  assert.equal(isNonPayingWork({ workType: 'marketing_shoot' }), true);
  assert.equal(isNonPayingWork('complimentary'), true);
  assert.equal(isNonPayingWork({ workType: 'client', influencerWork: true }), false, 'the Influencer tick alone does not make it free');
  assert.equal(isNonPayingWork(null), false);
});

test('the money: a no-income work keeps its package price as the value given and is charged nothing', () => {
  assert.deepEqual(moneyForWorkType({ workType: 'influencer', totalPrice: 45000.456 }), { workType: 'influencer', valueGiven: 45000.46, charge: false });
  assert.deepEqual(moneyForWorkType({ workType: 'client', totalPrice: 45000 }), { workType: 'client', valueGiven: 0, charge: true });
  // an edit that sends no prices (price worked out as 0) keeps the value saved before
  assert.deepEqual(moneyForWorkType({ workType: 'complimentary', totalPrice: 0, previousValue: 30000 }), { workType: 'complimentary', valueGiven: 30000, charge: false });
  // made a client work again: no value given
  assert.equal(moneyForWorkType({ workType: 'client', totalPrice: 0, previousValue: 30000 }).valueGiven, 0);
  const items = zeroItemCharges([{ service: 'Bridal', totalPrice: 30000, advanceAmount: 5000, toObject() { return { service: 'Bridal', totalPrice: 30000, advanceAmount: 5000 }; } }, { service: 'Reception', totalPrice: 15000 }]);
  assert.deepEqual(items, [{ service: 'Bridal', totalPrice: 0, advanceAmount: 0 }, { service: 'Reception', totalPrice: 0, advanceAmount: 0 }]);
  assert.deepEqual(zeroItemCharges(undefined), []);
});

test('the booking check: a live no-income work is its own group (never "not in sales totals"); cancelled / waiting first', () => {
  assert.ok(CHECK_BUCKETS.includes('non_paying'));
  assert.equal(bookingBucket('confirmed', false, 'influencer'), 'non_paying');
  assert.equal(bookingBucket('cancelled', false, 'influencer'), 'cancelled');
  assert.equal(bookingBucket('pending', false, 'marketing_shoot'), 'waiting');
  assert.equal(bookingBucket('confirmed', false, 'client'), 'not_counted');
  assert.equal(bookingBucket('completed', true), 'counted');
  const c = bookingCheck([
    { status: 'confirmed', counts: true, workType: 'client' },
    { status: 'confirmed', counts: false, workType: 'influencer', valueGiven: 45000 },
    { status: 'completed', counts: false, workType: 'complimentary', valueGiven: 12000.5 },
    { status: 'confirmed', counts: false },
  ]);
  assert.deepEqual(c, { total: 4, counted: 1, waiting: 0, cancelled: 0, nonPaying: 2, notCounted: 1, valueGiven: 57000.5 });
});

test('Work Profit: a no-income work is a "marketing" work — its cost is marketing cost, never a loss', () => {
  const gst = { enabled: false, rate: 0, inclusive: true };
  const costs = newCosts();
  addCost(costs, 'artist', 'travel', 150000);
  addCost(costs, 'fleet', 'fuel', 80000);
  const free = profitRow({ booking: { totalPrice: 0, workType: 'influencer', valueGiven: 45000 }, gst, costs });
  assert.deepEqual(free.flags, ['marketing']);
  assert.equal(free.marketing, true);
  assert.equal(free.valueGiven, 45000);
  assert.equal(free.profit, -2300);
  const paidCosts = newCosts();
  addCost(paidCosts, 'artist', 'food', 100000);
  const paid = profitRow({ booking: { totalPrice: 20000 }, gst, costs: paidCosts });
  assert.deepEqual([paid.flags, paid.marketing, paid.valueGiven], [[], false, 0]);
  const old = profitRow({ booking: { totalPrice: 0, influencerWork: true }, gst, costs: paidCosts });
  assert.deepEqual(old.flags, ['loss'], 'an old influencer work still entered as a sale shows as it is');
  const s = summarize([free, paid]);
  assert.deepEqual(s.marketing, { works: 1, cost: 2300, valueGiven: 45000, paidWorksProfit: 19000 });
  assert.equal(s.count.marketing, 1);
  assert.equal(s.count.loss, 0);
  assert.equal(s.profit, 20000 - 1000 - 2300);
});

test('Marketing Revenue: what the no-income works cost is marketing cost (value given shown, not counted)', () => {
  const works = [
    { booking: { serviceStart: new Date('2026-12-05T04:00:00Z'), workType: 'influencer', district: 'Kochi' }, row: { costs: { total: 2300 }, valueGiven: 45000 } },
    { booking: { serviceStart: new Date('2026-11-20T04:00:00Z'), workType: 'marketing_shoot' }, row: { costs: { total: 1000 }, valueGiven: 0 } },
  ];
  const rows = freeWorkRows(works);
  assert.deepEqual(rows.map((r) => [r.day, r.cost, r.valueGiven, r.workType]), [['2026-12-05', 2300, 45000, 'influencer'], ['2026-11-20', 1000, 0, 'marketing_shoot']]);
  const c = marketingCosts({ freeWorks: rows, range: { from: '2026-12-01', to: '2026-12-31', brand: 'all' } });
  assert.deepEqual(c, { adSpend: 0, offlineEvents: 0, shoots: 0, freeWorks: 2300, total: 2300, shootsAwaiting: 0, freeWorksCount: 1, valueGiven: 45000 });
});

test("Marketing Revenue: a Marketing shoot's makeup booking is its shoot's — cost under Shoots, not a free work (user 2026-12-18)", () => {
  const works = [
    { booking: { serviceStart: new Date('2026-12-16T03:30:00Z'), workType: 'marketing_shoot', shootId: 's1' }, row: { costs: { total: 1800 }, valueGiven: 18000 } },
    { booking: { serviceStart: new Date('2026-12-05T04:00:00Z'), workType: 'complimentary' }, row: { costs: { total: 700 }, valueGiven: 9000 } },
  ];
  const rows = freeWorkRows(works);
  assert.deepEqual(rows.map((r) => r.shootMakeup), [true, false]);
  const shoots = [{ shootDate: '2026-12-16', status: 'planned', approvedCost: 5000, brand: 'main' }];
  const c = marketingCosts({ shoots, freeWorks: rows, range: { from: '2026-12-01', to: '2026-12-31', brand: 'all' } });
  assert.deepEqual(c, { adSpend: 0, offlineEvents: 0, shoots: 6800, freeWorks: 700, total: 7500, shootsAwaiting: 0, freeWorksCount: 1, valueGiven: 9000 });
});

test('sales rules: no-income works are left out of every sales total, by their type or (fields not selected) by their id', async () => {
  const realFind = User.find;
  User.find = () => ({ select: () => ({ lean: async () => [] }) });
  try {
    const { invalidateSalesRules } = await import('../utils/salesRules.js');
    invalidateSalesRules();
    const counts = await makeCountsTowardSales();
    assert.equal(counts({ createdBy: 'a', workType: 'influencer' }), false);
    assert.equal(counts({ createdBy: 'a', workType: 'client' }), true);
    assert.equal(counts({ createdBy: 'a' }), true);
    const all = await makeCountsTowardSales({ includeNonPaying: true });
    assert.equal(all({ createdBy: 'a', workType: 'influencer' }), true, 'Work Profit keeps them');
    assert.deepEqual(await salesCountMatch(), { workType: { $nin: ['influencer', 'marketing_shoot', 'complimentary'] } });
  } finally {
    User.find = realFind;
  }
});
