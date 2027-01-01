import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addMonths, averageBefore, billMoney, cleanFixedExpense, dueDayIn, dueMonths, expectedAmount, headRefusal, isDueMonth, linesFor, matchBills,
  nameKey, rateAt, withOverride, withRate,
} from '../utils/fixedExpenses.js';

const TODAY = '2026-12-31';
const NOW = '2026-12';
const rent = (over = {}) => ({
  _id: 'rent', name: 'Office rent', department: 'General', expenseHead: 'RNT-01', vendor: 'Hilite Realty', basis: 'fixed', everyMonths: 1, dueDay: 5,
  startMonth: '2026-10', endMonth: '', rates: [{ from: '2026-10', amount: 50000 }], overrides: [], ...over,
});
const power = (over = {}) => rent({ _id: 'power', name: 'Electricity', expenseHead: 'ELE-01', vendor: 'KSEB', basis: 'average', rates: [{ from: '2026-10', amount: 8000 }], ...over });
const bill = (id, day, amount, over = {}) => ({ _id: id, title: 'Bill', vendor: 'KSEB', department: 'General', expenseHead: 'ELE-01', amount, day, status: 'approved', source: 'manual', ...over });
const lines = (fixed, expenses, from = '2026-10', to = '2027-02', today = TODAY) => linesFor(fixed, matchBills(fixed, expenses), { from, to, today });
const body = (over = {}) => ({ name: 'Office rent', expenseHead: 'RNT-01', vendor: 'Hilite Realty', amount: 50000, dueDay: 5, startMonth: '2026-10', ...over });

test('months and due days: over the year end, the last day of a short month', () => {
  assert.equal(addMonths('2026-12', 1), '2027-01');
  assert.equal(addMonths('2027-01', -13), '2025-12');
  assert.equal(dueDayIn('2027-02', 31), '2027-02-28');
  assert.equal(dueDayIn('2026-11', 5), '2026-11-05');
});

test('which months: from the first to the last, every 1, 3 or 12 months', () => {
  assert.deepEqual(dueMonths(rent({ endMonth: '2026-12' }), '2026-08', '2027-05'), ['2026-10', '2026-11', '2026-12']);
  assert.deepEqual(dueMonths(rent({ everyMonths: 3 }), '2026-10', '2027-06'), ['2026-10', '2027-01', '2027-04']);
  assert.equal(isDueMonth(rent({ everyMonths: 12 }), '2027-10'), true);
  assert.equal(isDueMonth(rent({ everyMonths: 12 }), '2027-09'), false);
});

test('a rise counts from its month on; the months before keep theirs', () => {
  const rates = withRate(rent().rates, '2027-01', 55000);
  assert.deepEqual(rates, [{ from: '2026-10', amount: 50000 }, { from: '2027-01', amount: 55000 }]);
  assert.equal(rateAt(rates, '2026-12'), 50000);
  assert.equal(rateAt(rates, '2027-01'), 55000);
  assert.deepEqual(withRate(rates, '2027-01', 50000), [{ from: '2026-10', amount: 50000 }], 'back to the old amount: no row left');
});

test('one month of its own, and taking it away again', () => {
  const own = withOverride([], '2026-12', 0);
  assert.deepEqual(own, [{ month: '2026-12', amount: 0 }]);
  assert.deepEqual(withOverride(own, '2026-12', null), []);
});

test('the form: what is refused, in plain words', () => {
  const err = (over) => cleanFixedExpense(body(over), { thisMonth: NOW }).error;
  assert.match(err({ name: ' ' }), /name/);
  assert.match(err({ expenseHead: '' }), /expense head/);
  assert.match(err({ vendor: '' }), /who is paid/);
  assert.match(err({ amount: 0 }), /amount/);
  assert.match(err({ amount: 'abc' }), /amount/);
  assert.match(err({ amount: '', basis: 'average' }), /estimate/);
  assert.match(err({ dueDay: 32 }), /1 to 31/);
  assert.match(err({ dueDay: 2.5 }), /1 to 31/);
  assert.match(err({ everyMonths: 5 }), /1, 2, 3, 6 or 12/);
  assert.match(err({ startMonth: '2026-13' }), /first month/);
  assert.match(err({ endMonth: '2026-09' }), /before the first month/);
  assert.equal(err({}), undefined);
});

test('salaries, incentives and subscriptions are refused: they are already forecast elsewhere', () => {
  for (const code of ['SAL-01', 'SUB-01', '5020', '5030']) assert.match(headRefusal(code), /already forecast/);
  assert.equal(headRefusal('RNT-01'), '');
  assert.match(cleanFixedExpense(body({ expenseHead: 'SUB-01' }), { thisMonth: NOW }).error, /Subscriptions screen/);
});

test('an edit: only what was sent changes; a new amount counts from this month unless said', () => {
  const prev = rent();
  assert.deepEqual(cleanFixedExpense({ name: 'Shop rent' }, { prev, thisMonth: NOW }).value.rates, prev.rates);
  assert.deepEqual(cleanFixedExpense({ amount: 60000 }, { prev, thisMonth: NOW }).value.rates, [{ from: '2026-10', amount: 50000 }, { from: NOW, amount: 60000 }]);
  assert.deepEqual(cleanFixedExpense({ amount: 60000, amountFrom: '2027-03' }, { prev, thisMonth: NOW }).value.rates.at(-1), { from: '2027-03', amount: 60000 });
  assert.deepEqual(cleanFixedExpense({ amount: 60000, amountFrom: '2026-01' }, { prev, thisMonth: NOW }).value.rates, [{ from: '2026-10', amount: 60000 }], 'never before its first month');
  assert.deepEqual(cleanFixedExpense({ amount: 50000 }, { prev, thisMonth: NOW }).value.rates, prev.rates, 'the same amount adds nothing');
});

test('a bill counts by itself with the same head and vendor, however the vendor is written', () => {
  assert.equal(nameKey('K.S.E.B. '), nameKey('kseb'));
  const [oct, nov, dec] = lines([power()], [bill('a', '2026-11-06', 9000, { vendor: 'K.S.E.B' })], '2026-10', '2026-12');
  assert.deepEqual([oct.status, nov.status, dec.status], ['late', 'paid', 'late']);
  assert.equal(nov.actual, 9000);
  assert.equal(nov.difference, 1000, 'against the estimate of 8,000');
});

test('another head, another vendor, no vendor, rejected or "not this one": none counts', () => {
  const out = lines([power()], [
    bill('a', '2026-12-06', 1, { expenseHead: 'TEL-01' }), bill('b', '2026-12-06', 1, { vendor: 'Airtel' }), bill('c', '2026-12-06', 1, { vendor: '' }),
    bill('d', '2026-12-06', 1, { status: 'rejected' }), bill('e', '2026-12-06', 1, { fixedOff: true }),
  ], '2026-12', '2026-12');
  assert.equal(out[0].status, 'late');
  assert.deepEqual(out[0].bills, []);
});

test('two with the same head and vendor: the bill\'s department decides, then its title, else neither', () => {
  const a = rent({ _id: 'a', name: 'Kochi studio rent', department: 'Creative' });
  const b = rent({ _id: 'b', name: 'Calicut office rent', department: 'HR' });
  const e = (id, over) => bill(id, '2026-12-05', 50000, { expenseHead: 'RNT-01', vendor: 'Hilite Realty', ...over });
  const paid = (expenses, fixed = [a, b]) => lines(fixed, expenses, '2026-12', '2026-12').filter((l) => l.status === 'paid').map((l) => l.fixedId);
  assert.deepEqual(paid([e('1', { department: 'HR' })]), ['b']);
  assert.deepEqual(paid([e('1', { title: 'Kochi Studio Rent - Dec' })]), ['a']);
  assert.deepEqual(paid([e('1', { title: 'Rent' })]), []);
});

test('a linked bill counts for the month it was recorded for, not the day it was paid', () => {
  const out = lines([rent()], [bill('x', '2027-01-02', 50000, { fixedExpenseId: 'rent', fixedMonth: '2026-12', vendor: 'Someone else', expenseHead: 'OFF-01' })], '2026-12', '2027-01');
  assert.deepEqual(out.map((l) => l.status), ['paid', 'due']);
});

test('a bill paid in between counts for the due month before it when it comes every 3 months', () => {
  const out = lines([power({ everyMonths: 3 })], [bill('x', '2026-12-20', 7000)], '2026-10', '2027-01');
  assert.deepEqual(out.map((l) => [l.month, l.status]), [['2026-10', 'paid'], ['2027-01', 'due']]);
});

test('status and what is left to pay: paid, waiting, late, due, skipped', () => {
  const f = [rent({ overrides: [{ month: '2027-01', amount: 0 }] })];
  const e = (id, day, status) => bill(id, day, 52000, { expenseHead: 'RNT-01', vendor: 'Hilite Realty', status });
  const out = lines(f, [e('a', '2026-10-05', 'approved'), e('b', '2026-11-05', 'pending')], '2026-10', '2027-02');
  assert.deepEqual(out.map((l) => [l.month, l.status, l.left]), [
    ['2026-10', 'paid', 0], ['2026-11', 'waiting', 52000], ['2026-12', 'late', 50000], ['2027-01', 'skipped', 0], ['2027-02', 'due', 50000],
  ]);
});

test('due today is not late yet', () => {
  assert.equal(lines([rent({ dueDay: 31 })], [], '2026-12', '2026-12')[0].status, 'due');
});

test('the average: the last 3 bills before the month, the estimate until there is one, a month set by hand wins', () => {
  const fixed = [power({ startMonth: '2026-07', rates: [{ from: '2026-07', amount: 8000 }], overrides: [{ month: '2027-02', amount: 12000 }] })];
  const expenses = [bill('a', '2026-08-06', 1000), bill('b', '2026-09-06', 9000), bill('c', '2026-10-06', 10000), bill('d', '2026-11-06', 11000)];
  const by = new Map(lines(fixed, expenses, '2026-07', '2027-02').map((l) => [l.month, l]));
  assert.deepEqual([by.get('2026-08').forecast, by.get('2026-08').basis], [8000, 'estimate']);
  assert.deepEqual([by.get('2027-01').forecast, by.get('2027-01').basis], [10000, 'average']);
  assert.deepEqual(by.get('2027-01').basedOn, ['2026-09', '2026-10', '2026-11']);
  assert.equal(by.get('2026-11').forecast, 6667, 'a past month is held against the bills BEFORE it');
  assert.deepEqual([by.get('2027-02').forecast, by.get('2027-02').basis], [12000, 'month']);
  assert.equal(averageBefore(undefined, '2027-01', NOW), null);
});

test('a bill from before the first month feeds the average', () => {
  const f = power({ startMonth: '2026-12' });
  assert.equal(expectedAmount(f, '2027-01', matchBills([f], [bill('a', '2026-11-06', 9500)]).get('power'), NOW).amount, 9500);
});

test('GST recorded apart is part of what leaves the bank', () => {
  assert.equal(billMoney({ amount: 1000, gstType: 'gst', gstAmount: 180 }), 1180);
  assert.equal(billMoney({ amount: 1000, gstType: 'none', gstAmount: 180 }), 1000);
});

test('HRA: person by person, one line without names, the rest still to pay until the due day', () => {
  const hra = rent({ _id: 'hra', name: 'HRA', expenseHead: '5010', vendor: '', dueDay: 31, rates: [{ from: '2026-10', amount: 30000 }] });
  const e = (id, title, status = 'approved') => bill(id, '2026-12-28', 10000, { title, source: 'hra', expenseHead: 'OFF-01', vendor: '', status, department: 'HR' });
  const [l] = lines([hra], [e('1', 'HRA — Asha'), e('2', 'HRA — Beena')], '2026-12', '2026-12');
  assert.deepEqual([l.status, l.actual, l.left], ['part', 20000, 10000]);
  assert.deepEqual(l.bills.map((b) => b.title), ['House rent allowance (2 people)']);
  assert.equal(JSON.stringify(l).includes('Asha'), false);
  assert.equal(lines([hra], [e('1', 'HRA — Asha')], '2026-12', '2026-12', '2027-01-02')[0].status, 'paid', 'after the due day it is closed');
});
