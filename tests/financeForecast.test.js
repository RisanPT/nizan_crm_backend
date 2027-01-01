import test from 'node:test';
import assert from 'node:assert/strict';
import {
  forecastWindow,
  expectedIn,
  billsDue,
  renewalsIn,
  subscriptionsDue,
  taxDue,
  usualPayDay,
  salariesDue,
  fixedDue,
  forecastFor,
  FORECAST_TOP,
  FORECAST_ALL,
} from '../utils/financeForecast.js';

const TODAY = '2026-12-24';

test('window: only the days after today; past, bad and too-long ranges refused', () => {
  assert.deepEqual(forecastWindow('2026-12-01', '2026-12-31', TODAY), {
    from: '2026-12-25', to: '2026-12-31', days: 7, asked: { from: '2026-12-01', to: '2026-12-31' }, tomorrow: '2026-12-25',
  });
  assert.equal(forecastWindow('2027-01-01', '2027-01-31', TODAY).from, '2027-01-01');
  assert.equal(forecastWindow('2027-01-01', '2027-01-31', TODAY).days, 31);
  assert.equal(forecastWindow('2026-12-01', '2026-12-24', TODAY).error, 'past');
  assert.equal(forecastWindow('2026-12-31', '2026-12-01', TODAY).error, 'days');
  assert.equal(forecastWindow('x', '2027-01-01', TODAY).error, 'days');
  assert.equal(forecastWindow('2027-01-01', '2028-01-01', TODAY).error, 'long');
  assert.equal(forecastWindow('2027-01-01', '2027-12-26', TODAY).error, undefined);
});

const W = { from: '2026-12-25', to: '2027-01-31' };

test('money in: what clients still owe on works in the days; dead, paid and outside works left out', () => {
  const r = expectedIn(
    [
      { _id: 'b1', customerName: 'Asha', bookingNumber: 'BK-1', day: '2026-12-28', status: 'confirmed', totalPrice: 50000, discountAmount: 5000, advanceAmount: 7500, collectedAmount: 10000 },
      { _id: 'b2', customerName: 'Bina', day: '2027-01-10', status: 'confirmed', totalPrice: 30000, advanceAmount: 30000 },
      { _id: 'b3', customerName: 'Cini', day: '2027-01-05', status: 'cancelled', totalPrice: 40000 },
      { _id: 'b4', customerName: 'Dia', day: '2027-02-02', status: 'confirmed', totalPrice: 40000 },
      { _id: 'b5', customerName: 'Esha', day: '2027-01-31', status: 'completed', totalPrice: 20000, advanceAmount: 3000 },
    ],
    W,
  );
  assert.equal(r.total, 27500 + 17000);
  assert.equal(r.count, 2);
  assert.deepEqual(r.top.map((x) => x.id), ['b1', 'b5']);
});

test('bills: unpaid balance due in the days; earlier unpaid ones are overdue, not added', () => {
  const r = billsDue(
    [
      { _id: 'p1', supplier: 'Kryolan', day: '2026-12-30', total: 10000, gstAmount: 1800, amountPaid: 2000 },
      { _id: 'p2', supplier: 'Paid', day: '2026-12-30', total: 5000, gstAmount: 0, amountPaid: 5000 },
      { _id: 'p3', supplier: 'Late', day: '2026-12-10', total: 4000, gstAmount: 0, amountPaid: 0 },
      { _id: 'p4', supplier: 'Later', day: '2027-03-01', total: 4000 },
    ],
    W,
  );
  assert.equal(r.total, 9800);
  assert.equal(r.count, 1);
  assert.deepEqual([r.overdue.total, r.overdue.count, r.overdue.top.map((x) => x.name)], [4000, 1, ['Late']]);
});

test('the report asks for every row: lists are not cut to the biggest few', () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ _id: `m${i}`, customerName: `C${i}`, day: '2027-01-02', status: 'confirmed', totalPrice: 1000 + i }));
  const short = expectedIn(many, W);
  assert.equal(short.count, 12);
  assert.equal(short.top.length, FORECAST_TOP);
  const all = forecastFor(W, { bookings: many }, FORECAST_ALL);
  assert.equal(all.in.works.top.length, 12);
  assert.equal(all.in.works.total, short.total, 'the same money either way');
  assert.equal(forecastFor(W, { bookings: many }).in.works.top.length, FORECAST_TOP, 'the dashboard keeps the biggest few');
  assert.equal(all.in.works.top[0].details, undefined, 'no bride details unless asked');
});

test('the report can carry each bride\'s details: phone, package, place, artists, billed / advance / collected', () => {
  const r = expectedIn(
    [{
      _id: 'b1', customerName: 'Asha', bookingNumber: 'BK-1', day: '2026-12-28', status: 'confirmed', totalPrice: 50000, discountAmount: 5000,
      advanceAmount: 7500, collectedAmount: 10000, phone: '98470 00000', service: 'Bridal Makeup', district: 'Kozhikode', pincode: '673001',
      address: 'Hall A', bookedOn: '2026-10-02', assignedStaff: [{ artistName: 'Tara' }, { artistName: 'Mia' }, { artistName: 'Tara' }],
    }],
    W,
    FORECAST_ALL,
    true,
  );
  assert.deepEqual(r.top[0].details, {
    phone: '98470 00000', service: 'Bridal Makeup', place: 'Kozhikode', pincode: '673001', address: 'Hall A', status: 'confirmed',
    bookedOn: '2026-10-02', artists: 'Tara, Mia', billed: 45000, advance: 7500, collected: 10000,
  });
  assert.equal(r.top[0].amount, 27500);
});

test('subscription renewals: monthly repeats (month-end clamped), yearly once, one-time, no auto-renew, paused', () => {
  const win = { from: '2027-01-01', to: '2027-03-31' };
  assert.deepEqual(renewalsIn({ day: '2026-10-31', billingCycle: 'monthly', status: 'active' }, win), ['2027-01-31', '2027-02-28', '2027-03-31']);
  assert.deepEqual(renewalsIn({ day: '2026-02-15', billingCycle: 'yearly', status: 'active' }, win), ['2027-02-15']);
  assert.deepEqual(renewalsIn({ day: '2026-12-01', billingCycle: 'quarterly', status: 'active' }, win), ['2027-03-01']);
  assert.deepEqual(renewalsIn({ day: '2027-02-02', billingCycle: 'one-time', status: 'active' }, win), ['2027-02-02']);
  assert.deepEqual(renewalsIn({ day: '2026-12-01', billingCycle: 'one-time', status: 'active' }, win), []);
  assert.deepEqual(renewalsIn({ day: '2026-12-15', billingCycle: 'monthly', status: 'active', autoRenew: false }, win), []);
  assert.deepEqual(renewalsIn({ day: '2027-01-15', billingCycle: 'monthly', status: 'active', autoRenew: false }, win), ['2027-01-15']);
  assert.deepEqual(renewalsIn({ day: '2027-01-15', billingCycle: 'monthly', status: 'paused' }, win), []);
  const s = subscriptionsDue(
    [
      { _id: 's1', name: 'Zoho', cost: 1200, currency: 'INR', day: '2026-12-05', billingCycle: 'monthly', status: 'active' },
      { _id: 's2', name: 'Figma', cost: 15, currency: 'USD', day: '2027-01-20', billingCycle: 'monthly', status: 'active' },
    ],
    win,
  );
  assert.equal(s.total, 3600);
  assert.equal(s.count, 3);
  assert.equal(s.otherCurrency, 1);
});

test('tax: only pending filings with an amount, due in the days', () => {
  const r = taxDue(
    [
      { _id: 't1', type: 'gstr3b', periodMonth: 12, periodYear: 2026, status: 'pending', day: '2027-01-20', amount: 25000 },
      { _id: 't2', type: 'gstr1', periodMonth: 12, periodYear: 2026, status: 'filed', day: '2027-01-11', amount: 9000 },
      { _id: 't3', type: 'tds_payment', periodMonth: 12, periodYear: 2026, status: 'pending', day: '2027-01-07', amount: 0 },
    ],
    W,
  );
  assert.deepEqual([r.total, r.count, r.top[0].name, r.top[0].ref], [25000, 1, 'GSTR3B', '2026-12']);
});

test('usual pay day: the most common day of the month (the later on a tie); none → null', () => {
  assert.equal(usualPayDay(['2026-11-05', '2026-11-05', '2026-11-07', '2026-10-05']), 5);
  assert.equal(usualPayDay(['2026-11-05', '2026-11-07']), 7);
  assert.equal(usualPayDay([]), null);
});

test('salaries: last month\'s payroll once a month on the pay day; already-paid months skipped; month end when unknown', () => {
  const payroll = { month: '2026-11', total: 400000, people: 40 };
  const r = salariesDue(payroll, 5, W);
  assert.deepEqual(r.months.map((m) => m.day), ['2027-01-05']); // 5 Dec is before the days
  assert.equal(r.total, 400000);
  assert.equal(r.basis.payDaySource, 'usual');
  const end = salariesDue(payroll, null, W);
  assert.deepEqual(end.months.map((m) => m.day), ['2026-12-31', '2027-01-31']);
  assert.equal(end.basis.payDaySource, 'month_end');
  assert.deepEqual(salariesDue(payroll, null, W, ['2026-12']).months.map((m) => m.day), ['2027-01-31']);
  assert.deepEqual(salariesDue(payroll, 31, { from: '2027-02-01', to: '2027-02-28' }).months.map((m) => m.day), ['2027-02-28']);
  assert.equal(salariesDue(null, 5, W).total, 0);
});

test('forecastFor: in − out = net', () => {
  const f = forecastFor(W, {
    bookings: [{ _id: 'b', day: '2026-12-28', status: 'confirmed', totalPrice: 100000 }],
    purchases: [{ _id: 'p', day: '2027-01-02', total: 20000 }],
    subscriptions: [{ _id: 's', name: 'X', cost: 1000, day: '2027-01-10', billingCycle: 'monthly', status: 'active' }],
    filings: [],
    payroll: { month: '2026-11', total: 50000, people: 5 },
    payDay: 5,
    paidMonths: [],
  });
  assert.equal(f.in.total, 100000);
  assert.equal(f.out.total, 20000 + 1000 + 50000);
  assert.equal(f.net, 29000);
});

test('fixed expenses: what is left to pay in the days; paid and skipped months add nothing, an unpaid earlier one is overdue', () => {
  const day = W.from;
  const line = (month, over) => ({ fixedId: 'f', month, name: 'Rent', vendor: 'Owner', day, left: 0, ...over });
  const lines = [
    line('a', { left: 50000 }), line('b', { status: 'paid' }), line('c', { status: 'waiting', left: 7000 }),
    line('d', { status: 'late', left: 3000, day: '2020-01-05' }), line('e', { left: 900, day: '2999-01-05' }),
  ];
  const r = fixedDue(lines, W);
  assert.deepEqual([r.total, r.count, r.overdue.total, r.overdue.count], [57000, 2, 3000, 1]);
  assert.deepEqual(r.top[0], { id: 'f:a', name: 'Rent', ref: 'Owner', day, amount: 50000 });
  const f = forecastFor(W, { fixed: lines });
  assert.deepEqual([f.out.fixed.total, f.out.total, f.net], [57000, 57000, -57000]);
  assert.equal(forecastFor(W, {}).out.fixed.total, 0);
});
