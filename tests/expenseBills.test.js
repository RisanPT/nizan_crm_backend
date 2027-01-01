// utils/expenseBills.js — several bills for one meal (2026-12-30).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_BILLS, billsHistoryText, billsLabel, billsOf, billsOverLimit, cleanBills, oldAppProblem, photosOf, sameBills } from '../utils/expenseBills.js';
import { changesBetween, findDuplicates } from '../utils/expenseRules.js';

const u = (n) => `https://res.cloudinary.com/x/image/upload/${n}.jpg`;
const two = [{ url: u('a'), amount: 120.5 }, { url: u('b'), amount: 80 }];

test('what was sent: none, one, several — the total is their sum', () => {
  assert.equal(cleanBills(undefined), null, 'an older app does not send them');
  assert.deepEqual(cleanBills([]), { bills: [] });
  assert.deepEqual(cleanBills([{ url: u('a'), amount: '120.50' }]), { bills: [], first: u('a'), total: 120.5 }, 'one bill is kept the old way');
  assert.deepEqual(cleanBills(two), { bills: two, first: u('a'), total: 200.5 });
  assert.equal(cleanBills([{ url: u('a'), amount: 0.1 }, { url: u('b'), amount: 0.2 }]).total, 0.3, 'no floating-point dust');
});

test('refused: no photo, no amount, the same photo twice, too many', () => {
  assert.match(cleanBills([two[0], { amount: 80 }]).error, /photo of bill 2/);
  assert.match(cleanBills([two[0], { url: 'blob:x', amount: 80 }]).error, /bill 2 did not upload/);
  for (const amount of [0, -5, '', 'abc', null, undefined, 0.001]) assert.match(cleanBills([two[0], { url: u('b'), amount }]).error, /amount of bill 2/, String(amount));
  assert.match(cleanBills([two[0], { ...two[0], amount: 5 }]).error, /same photo/);
  assert.match(cleanBills(Array.from({ length: MAX_BILLS + 1 }, (_, i) => ({ url: u(i), amount: 1 }))).error, /Up to 5/);
  assert.ok(cleanBills('x').error);
});

test('reading an expense: old ones have one photo and no list', () => {
  const old = { receiptImage: u('a'), amount: 90 };
  assert.deepEqual([billsOf(old), photosOf(old), billsLabel(old)], [[], [u('a')], '']);
  const e = { receiptImage: u('a'), bills: two, amount: 200.5 };
  assert.deepEqual(photosOf(e), [u('a'), u('b')]);
  assert.equal(billsLabel(e), '₹120.5 + ₹80');
  assert.equal(sameBills(billsOf(e), two), true);
  assert.equal(sameBills(billsOf(e), [two[1], two[0]]), false);
});

test('history: an amount or a photo that changed on any bill shows', () => {
  assert.equal(billsHistoryText(two), '120.5 (a.jpg) + 80 (b.jpg)');
  const swap = changesBetween({ bills: two }, { bills: [two[0], { url: u('c'), amount: 80 }] });
  assert.deepEqual(swap.map((c) => c.field), ['bills']);
  assert.deepEqual(changesBetween({}, { bills: [] }), [], 'an old bill without the field is not a change');
  const five = Array.from({ length: 5 }, (_, i) => ({ url: `https://x/${'k'.repeat(60)}${i}.jpg`, amount: 99999.99 }));
  assert.ok(billsHistoryText(five).length <= 300, 'fits a history line');
});

test('a photo on ANY bill of another expense is a possible duplicate', () => {
  const day = '2026-12-20T13:00:00+05:30';
  const a = { _id: 'a', employeeId: 'e1', date: day, category: 'food', amount: 200.5, status: 'pending', receiptImage: u('a'), bills: two };
  const b = { _id: 'b', employeeId: 'e2', date: day, category: 'travel', amount: 80, status: 'pending', receiptImage: u('b') };
  assert.deepEqual(findDuplicates([a, b], [a, b]).get('b').map((x) => [x.expenseId, x.reason]), [['a', 'same_photo']]);
  assert.deepEqual(findDuplicates([a], [a, b]).get('a').map((x) => x.expenseId), ['b']);
});

test('an older app on an entry with several bills: only a real change is refused', () => {
  const before = { receiptImage: u('a'), bills: two, amount: 200.5 };
  assert.equal(oldAppProblem({ before, amount: 201 }), null, 'it sends the amount back rounded');
  assert.equal(oldAppProblem({ before, receiptImage: u('a') }), null);
  assert.match(oldAppProblem({ before, amount: 150 }), /has 2 bills/);
  assert.match(oldAppProblem({ before, receiptImage: u('z') }), /Update the app/);
  assert.equal(oldAppProblem({ before: { receiptImage: u('a'), amount: 90 }, amount: 10 }), null, 'one bill: as before');
});

test('over the limit is said with the numbers, and fits the app\'s message', () => {
  assert.equal(billsOverLimit({ status: 'within' }), null);
  assert.equal(billsOverLimit(null), null);
  assert.equal(billsOverLimit({ status: 'no_rule' }), null);
  assert.equal(
    billsOverLimit({ status: 'over', thisAmount: 600, alreadySpent: 0, total: 600, limit: 500, over: 100 }, 'lunch', { bills: 2 }),
    'These bills come to ₹600. The limit for lunch is ₹500, so ₹100 too much. Remove a bill, or ask Accounts.'
  );
  const longest = billsOverLimit({ status: 'over', thisAmount: 12345.67, alreadySpent: 12345.67, total: 24691.34, limit: 10000.5, over: 14690.84 }, 'breakfast, lunch, snacks and dinner', { bills: 5 });
  assert.ok(longest.length <= 180, `${longest.length}`);
});

test('one bill over the limit is refused too (2026-12-30), and says so in its own words', () => {
  const over = (total, more = {}) => ({ status: 'over', thisAmount: total, alreadySpent: 0, total, allowancePerHead: 250, limit: 500, over: total - 500, ...more });
  assert.equal(billsOverLimit(over(500.01), 'lunch'), 'This bill is ₹500.01. The limit for lunch is ₹500, so ₹0.01 too much. Check the amount, or ask Accounts.');
  assert.match(billsOverLimit(over(600, { thisAmount: 400, alreadySpent: 200 }), 'lunch'), /^This bill is ₹400 \(₹200 already logged\)\. .* ₹100 too much/);
});

test('a cameraman waiting for Accounts to count him: his share is let through to them, not more', () => {
  const check = (total) => ({ status: 'over', thisAmount: total, alreadySpent: 0, total, allowancePerHead: 250, limit: 500, over: total - 500 });
  assert.equal(billsOverLimit(check(750), 'lunch', { waiting: 1 }), null);
  assert.match(billsOverLimit(check(750.5), 'lunch', { waiting: 1 }), /limit for lunch is ₹750, so ₹0\.5 too much/);
  assert.ok(billsOverLimit(check(750), 'lunch', { waiting: 0 }));
});
