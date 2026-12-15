// Pure unit tests: node --test tests/financeHead.test.js
// The Finance Head dashboard's rules (utils/financeHead.js): the month and its anchor, the Sales / Receivables windows and what they
// are compared with, the financial-year chart, customers counted once, what is owed on a past day, and expenses by department.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activityWindow,
  bucketOf,
  collectionFigures,
  customerKey,
  departmentOf,
  departmentRows,
  fyTrend,
  ledgerByMonth,
  outstandingAt,
  prevMonthKey,
  resolveMonth,
  salesFigures,
} from '../utils/financeHead.js';

const TODAY = '2026-12-07'; // a Monday

test('the month: this one is anchored on today, a past one on its last day, one to come is refused', () => {
  assert.deepEqual(resolveMonth('2026-12', TODAY), { month: '2026-12', from: '2026-12-01', to: '2026-12-31', anchor: TODAY, current: true });
  assert.deepEqual(resolveMonth('2026-02', TODAY), { month: '2026-02', from: '2026-02-01', to: '2026-02-28', anchor: '2026-02-28', current: false });
  assert.equal(resolveMonth('2027-01', TODAY).error, 'future');
  assert.equal(resolveMonth('nonsense', TODAY).month, '2026-12', 'anything else = this month');
  assert.equal(prevMonthKey('2026-01'), '2025-12');
});

test('daily: Mon–Sun of the anchor week, the days ahead not drawn, set against the same days last week', () => {
  const w = activityWindow('daily', '2026-12-09'); // a Wednesday
  assert.deepEqual(w.buckets.map((b) => b.label), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
  assert.deepEqual(w.buckets.map((b) => b.future), [false, false, false, true, true, true, true]);
  assert.deepEqual(w.window, { from: '2026-12-07', to: '2026-12-09' });
  assert.deepEqual(w.previous, { from: '2026-11-30', to: '2026-12-02' });
  assert.equal(w.compare, 'last week');
  assert.equal(bucketOf(w.buckets, '2026-12-08'), 1);
  assert.equal(bucketOf(w.buckets, '2026-12-11'), -1, 'a day ahead is in no bucket');
});

test('weekly: the month in sevens, the running week cut at the anchor, set against the same days of last month', () => {
  const w = activityWindow('weekly', '2026-12-10');
  assert.deepEqual(w.buckets.map((b) => b.label), ['1–7 Dec', '8–14 Dec', '15–21 Dec', '22–28 Dec', '29–31 Dec']);
  assert.deepEqual(w.buckets[1], { key: '2026-12-08', label: '8–14 Dec', from: '2026-12-08', to: '2026-12-10', future: false });
  assert.equal(w.buckets[2].future, true);
  assert.deepEqual(w.previous, { from: '2026-11-01', to: '2026-11-10' });
  assert.equal(w.compare, 'last month');
  // 31 March against February: February's last day
  assert.deepEqual(activityWindow('weekly', '2027-03-31').previous, { from: '2027-02-01', to: '2027-02-28' });
  assert.equal(activityWindow('weekly', '2027-02-28').buckets.length, 4, 'February has four sevens');
});

test('monthly: the financial year Apr–Mar, set against the same span of the year before', () => {
  const w = activityWindow('monthly', TODAY);
  assert.deepEqual(w.buckets.map((b) => b.label), ['Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar']);
  assert.deepEqual(w.window, { from: '2026-04-01', to: TODAY });
  assert.deepEqual(w.previous, { from: '2025-04-01', to: '2025-12-07' });
  assert.equal(w.buckets[8].to, TODAY, 'December so far');
  assert.equal(w.buckets[9].future, true);
  assert.equal(w.fy, 'FY 2026-27');
  assert.equal(activityWindow('monthly', '2027-02-15').window.from, '2026-04-01', 'February is in the year that began in April');
});

test('customers are counted once however many bookings they make', () => {
  assert.equal(customerKey({ phone: '+91 98470-12345' }), customerKey({ phone: '9847012345' }));
  assert.equal(customerKey({ phone: '', customerName: ' Ayana K ' }), 'n:ayana k');
  assert.equal(customerKey({ _id: 'x1' }), 'b:x1');
});

test('Sales Overview: customers, advance, package and what is left — now, before, and per bucket', () => {
  const w = activityWindow('daily', '2026-12-09');
  const bookings = [
    { _id: 1, day: '2026-12-07', phone: '9847000001', totalPrice: 100000, advanceAmount: 15000 },
    { _id: 2, day: '2026-12-07', phone: '9847000001', totalPrice: 20000, advanceAmount: 5000 }, // the same bride's trial booking
    { _id: 3, day: '2026-12-09', phone: '9847000002', totalPrice: 50000, advanceAmount: 7500 },
    { _id: 4, day: '2026-12-01', phone: '9847000003', totalPrice: 40000, advanceAmount: 6000 }, // last week
    { _id: 5, day: '2026-12-04', phone: '9847000004', totalPrice: 40000, advanceAmount: 6000 }, // last week, after its Wednesday
  ];
  const s = salesFigures(bookings, w);
  assert.deepEqual(s.current, { customers: 2, advance: 27500, packageAmount: 170000, balance: 142500 });
  assert.deepEqual(s.previous, { customers: 1, advance: 6000, packageAmount: 40000, balance: 34000 });
  assert.deepEqual(s.series, [1, 0, 1, null, null, null, null]);
});

test('Receivables: collected and who paid, now and before, per bucket', () => {
  const w = activityWindow('daily', '2026-12-09');
  const bride = { _id: 'a', phone: '9847000001' };
  const cols = [
    { day: '2026-12-07', amount: 30000, bookingId: 'a', booking: bride },
    { day: '2026-12-08', amount: 20000, bookingId: 'a', booking: bride },
    { day: '2026-12-02', amount: 10000, bookingId: 'b', booking: { _id: 'b', phone: '9847000002' } },
  ];
  const c = collectionFigures(cols, w);
  assert.deepEqual(c.current, { customers: 1, collected: 50000 });
  assert.deepEqual(c.previous, { customers: 1, collected: 10000 });
  assert.deepEqual(c.series, [30000, 20000, 0, null, null, null, null]);
});

test('what is owed: today from each booking\'s collected amount; a past day from the payments made by then', () => {
  const bookings = [
    { _id: 'a', day: '2026-11-10', status: 'confirmed', totalPrice: 100000, discountAmount: 5000, advanceAmount: 15000, collectedAmount: 50000 },
    { _id: 'b', day: '2026-12-05', status: 'confirmed', totalPrice: 60000, advanceAmount: 10000, collectedAmount: 0 },
    { _id: 'c', day: '2026-11-01', status: 'cancelled', totalPrice: 90000, advanceAmount: 0 },
    { _id: 'd', day: '2026-11-01', status: 'completed', totalPrice: 30000, advanceAmount: 5000, collectedAmount: 40000 }, // overpaid: owes nothing
  ];
  assert.equal(outstandingAt(bookings, { day: TODAY, stored: true }), 30000 + 50000);
  const paidByBooking = new Map([['a', [{ day: '2026-11-20', amount: 20000 }, { day: '2026-12-06', amount: 30000 }]]]);
  // on 30 Nov: a had paid 20k of its 80k after the advance; b was not booked yet; d had paid nothing beyond its advance
  assert.equal(outstandingAt(bookings, { day: '2026-11-30', paidByBooking }), 60000 + 25000);
});

test('ledger by month: income credit − debit, expense debit − credit, other accounts ignored', () => {
  const natureOf = new Map([['inc', 'income'], ['exp', 'expense'], ['bank', 'asset']]);
  const m = ledgerByMonth(
    [
      { _id: { m: '2026-12', a: 'inc' }, dr: 1000, cr: 51000 },
      { _id: { m: '2026-12', a: 'exp' }, dr: 20000, cr: 500 },
      { _id: { m: '2026-12', a: 'bank' }, dr: 99999, cr: 0 },
      { _id: { m: '2026-11', a: 'exp' }, dr: 7000, cr: 0 },
    ],
    natureOf,
  );
  assert.deepEqual(m.get('2026-12'), { income: 50000, expense: 19500 });
  assert.deepEqual(m.get('2026-11'), { income: 0, expense: 7000 });
});

test('the financial-year chart: Apr–Mar, months ahead empty, quarters and the year so far', () => {
  const byMonth = new Map([
    ['2026-04', { income: 100, expense: 40 }],
    ['2026-06', { income: 300, expense: 100 }],
    ['2026-12', { income: 500, expense: 200 }],
    ['2027-01', { income: 999, expense: 999 }], // a booking already posted for January: not drawn yet
  ]);
  const t = fyTrend('2026-12', byMonth, '2026-12');
  assert.equal(t.fy.label, 'FY 2026-27');
  assert.equal(t.months.length, 12);
  assert.deepEqual(t.months[0], { key: '2026-04', label: 'Apr', revenue: 100, expense: 40, future: false });
  assert.deepEqual(t.months[9], { key: '2027-01', label: 'Jan', revenue: 0, expense: 0, future: true });
  assert.deepEqual(t.quarters.map((q) => [q.label, q.span, q.revenue, q.expense, q.future]), [
    ['Q1', 'Apr–Jun', 400, 140, false],
    ['Q2', 'Jul–Sep', 0, 0, false],
    ['Q3', 'Oct–Dec', 500, 200, false],
    ['Q4', 'Jan–Mar', 0, 0, true],
  ]);
  assert.deepEqual(t.totals, { revenue: 900, expense: 340 });
  assert.equal(fyTrend('2026-03', byMonth, '2026-12').fy.label, 'FY 2025-26', 'March closes the year that began the April before');
});

test('departments: each entry takes the department of the record that posted it', () => {
  assert.equal(departmentOf('AdminExpense', { department: 'Marketing' }), 'Marketing');
  assert.equal(departmentOf('Salary', { department: '  ' }), 'General');
  assert.equal(departmentOf('HraRecord', undefined), 'General');
  assert.equal(departmentOf('FuelExpense'), 'Fleet');
  assert.equal(departmentOf('ArtistPayout'), 'Artist');
  assert.equal(departmentOf('Expense'), 'Artist');
  assert.equal(departmentOf('DepreciationRun'), 'Depreciation');
  assert.equal(departmentOf(''), 'Other', 'a voucher keyed by hand');
});

test('department rows: merged whatever their case, biggest first, each with its share; nothing left as a zero row', () => {
  const d = departmentRows([
    { department: 'Marketing', amount: 26000 },
    { department: 'marketing ', amount: 4000 },
    { department: 'Artist', amount: 50000 },
    { department: 'IT', amount: 20000 },
    { department: 'HR', amount: 500 },
    { department: 'HR', amount: -500 }, // reversed in full
  ]);
  assert.equal(d.total, 100000);
  assert.deepEqual(d.rows, [
    { department: 'Artist', amount: 50000, pct: 50 },
    { department: 'Marketing', amount: 30000, pct: 30 },
    { department: 'IT', amount: 20000, pct: 20 },
  ]);
  assert.deepEqual(departmentRows([]), { total: 0, rows: [] });
});
