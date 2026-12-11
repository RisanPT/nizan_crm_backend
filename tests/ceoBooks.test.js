// Pure unit tests: node --test tests/ceoBooks.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { cashFlowYear, cleanSetting, fiscalYearOf, fyMonths, fyRange, incomeExpenseYear, monthLabel, resolveFy, settingView, topExpenses } from '../utils/ceoBooks.js';
import { ceoVerdict } from '../utils/ceoAccess.js';

test('fiscal years: India\'s 1 Apr – 31 Mar by default; any start month', () => {
  assert.deepEqual(fiscalYearOf('2026-11-27'), { fy: 2026, from: '2026-04-01', to: '2027-03-31', label: 'FY 2026-27' });
  assert.deepEqual(fiscalYearOf('2027-03-31'), { fy: 2026, from: '2026-04-01', to: '2027-03-31', label: 'FY 2026-27' });
  assert.equal(fiscalYearOf('2027-04-01').fy, 2027);
  assert.deepEqual(fyRange(2026, 1), { fy: 2026, from: '2026-01-01', to: '2026-12-31', label: 'FY 2026' });
  assert.equal(fyRange(2027, 3).to, '2028-02-29', 'a leap February');
  assert.deepEqual(fyMonths(fyRange(2026)).slice(0, 2), ['2026-04', '2026-05']);
  assert.equal(fyMonths(fyRange(2026)).at(-1), '2027-03');
  assert.equal(monthLabel('2026-08'), 'Aug 2026');
});

test('the setup: locked to this fiscal year unless unlocked; then this year and the two before', () => {
  const today = '2026-11-27';
  const locked = resolveFy({ fy: '2024', setting: {}, today });
  assert.deepEqual([locked.range.fy, locked.locked, locked.options.length], [2026, true, 1], 'nothing stored = locked; the year asked is ignored');
  const open = resolveFy({ fy: '2025', setting: { lockFy: false }, today });
  assert.deepEqual([open.range.fy, open.locked, open.options.map((o) => o.fy)], [2025, false, [2026, 2025, 2024]]);
  assert.equal(resolveFy({ fy: '2019', setting: { lockFy: false }, today }).range.fy, 2026, 'a year not offered: this one');
  assert.equal(resolveFy({ fy: { $gt: 1 }, setting: { lockFy: false }, today }).range.fy, 2026);
  assert.deepEqual(settingView({}).sections, { receivables: true, quickCreate: true, cashFlow: true, incomeExpense: true, topExpenses: true, banking: true });
});

test('a setup sent: only what may be set, plain values only', () => {
  assert.deepEqual(cleanSetting({ lockFy: false, fyStartMonth: 1, sections: { banking: false }, companyName: '  Nizan Beauty Ventures Pvt Ltd ' }).value, {
    lockFy: false,
    fyStartMonth: 1,
    'sections.banking': false,
    companyName: 'Nizan Beauty Ventures Pvt Ltd',
  });
  assert.match(cleanSetting({ fyStartMonth: 13 }).error, /month/);
  assert.match(cleanSetting({ lockFy: 'yes' }).error, /locked/);
  assert.match(cleanSetting({ sections: { payroll: true } }).error, /list/);
  assert.match(cleanSetting({ sections: { banking: 'no' } }).error, /each section/);
  assert.match(cleanSetting({ companyName: 'x'.repeat(121) }).error, /120/);
  assert.deepEqual(cleanSetting({ updatedBy: 'me', key: 'other' }).value, {}, 'nothing else is taken');
});

test('the cash flow is worked back from today\'s balance: every month adds up, the year ends on the balance Banking shows', () => {
  const months = fyMonths(fyRange(2026));
  const moves = new Map([['2026-04', { in: 3383710, out: 1895737.13 }], ['2026-10', { in: 91000, out: 1188787 }]]);
  const r = cashFlowYear({ months, moves, closingNow: -33485.14 });
  assert.equal(r.closing, -33485.14);
  assert.equal(r.opening, -33485.14 - (3383710 - 1895737.13) - (91000 - 1188787));
  assert.equal(r.months.length, 12);
  for (let i = 1; i < 12; i += 1) assert.equal(r.months[i].opening, r.months[i - 1].closing, 'each month opens where the last closed');
  assert.equal(r.months[0].closing, Math.round((r.opening + 3383710 - 1895737.13) * 100) / 100);
  assert.equal(r.months[11].closing, r.closing);
  assert.deepEqual([r.incoming, r.outgoing], [3474710, 3084524.13]);
  const past = cashFlowYear({ months: fyMonths(fyRange(2025)), moves: new Map(), closingNow: 1000, afterNet: 400 });
  assert.equal(past.closing, 600, 'a past year ends before what moved since');
});

test('balances entered only from November: the months before are unknown, never guessed; the year starts where they are known', () => {
  const months = fyMonths(fyRange(2026));
  const moves = new Map([['2026-11', { in: 100, out: 40 }], ['2026-12', { in: 10, out: 0 }]]);
  const r = cashFlowYear({ months, moves, closingNow: 2065000, startDay: '2026-11-02' });
  assert.equal(r.startsOn, '2026-11-02');
  assert.deepEqual(r.months.slice(0, 7).map((m) => m.known), [false, false, false, false, false, false, false], 'Apr – Oct');
  assert.equal(r.months[7].known, true);
  assert.equal(r.months[7].opening, r.opening);
  assert.equal(r.opening, 2065000 - 70);
  assert.deepEqual([r.incoming, r.outgoing, r.closing], [110, 40, 2065000]);
});

test('top expenses: the five largest and the rest as Others, with their shares', () => {
  const r = topExpenses([
    { name: 'Salary', amount: 5560475.5 },
    { name: 'Rent', amount: 1493127 },
    { name: 'Transport', amount: 923835.5 },
    { name: 'Associate', amount: 831034 },
    { name: 'Tax', amount: 626937 },
    { name: 'Fuel', amount: 1500000 },
    { name: 'Misc', amount: 1200926.09 },
    { name: 'Refund', amount: -20 },
  ]);
  assert.equal(r.total, 12136335.09);
  assert.deepEqual(r.items.map((i) => i.name), ['Salary', 'Fuel', 'Rent', 'Misc', 'Transport', 'Others']);
  assert.equal(r.items[0].share, 45.82);
  assert.equal(r.items.at(-1).others, true);
  assert.equal(r.items.reduce((t, i) => t + i.amount, 0).toFixed(2), r.total.toFixed(2));
  assert.deepEqual(topExpenses([]), { total: 0, items: [] });
});

test('income and expense: every month of the year, with totals', () => {
  const months = fyMonths(fyRange(2026));
  const r = incomeExpenseYear(months, new Map([['2026-08', { income: 2938404.5, expense: 2400000 }]]));
  assert.equal(r.months.length, 12);
  assert.deepEqual([r.income, r.expense, r.months[4].label], [2938404.5, 2400000, 'Aug 2026']);
});

test('the leadership login may read the dashboard and change its setup — nothing else', () => {
  assert.equal(ceoVerdict('GET', '/api/ceo-books?fy=2026').ok, true);
  assert.equal(ceoVerdict('PUT', '/api/ceo-books/settings').ok, true);
  assert.equal(ceoVerdict('POST', '/api/ceo-books/settings').ok, false);
  assert.equal(ceoVerdict('PUT', '/api/ceo-books').ok, false);
});
