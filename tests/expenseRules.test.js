// utils/expenseRules.js — the audit's open loopholes (2026-12-24), closed with the safest choices.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  billDateProblem, changesBetween, decidedEditProblem, duplicateKey, expenseReadScope, findDuplicates, historyEntry, staleApprovalProblem,
} from '../utils/expenseRules.js';
import { countedCameramenOf } from '../utils/cameramen.js';

const NOW = new Date('2026-12-24T12:00:00+05:30');

test('who reads artist expenses', () => {
  assert.equal(expenseReadScope({ role: 'artist' }), 'own');
  assert.equal(expenseReadScope({ role: 'driver' }), 'own');
  for (const role of ['admin', 'manager', 'accounts', 'finance_head', 'ceo', 'executive_director']) assert.equal(expenseReadScope({ role }), 'all', role);
  assert.equal(expenseReadScope({ role: 'sales', permissions: ['leads', 'bookings'] }), null);
  assert.equal(expenseReadScope({ role: 'crm' }), null);
  assert.equal(expenseReadScope(null), null);
  // a role an admin gave the finance screens
  assert.equal(expenseReadScope({ role: 'ops_lead', permissions: ['finance'] }), 'all');
  assert.equal(expenseReadScope({ role: 'ops_lead', permissions: ['payables.dashboard'] }), 'all');
  assert.equal(expenseReadScope({ role: 'ops_lead', permissions: ['company_finance'] }), 'all');
});

test("a bill's date: never in the future, an artist only the last 7 days, Accounts a year", () => {
  assert.equal(billDateProblem('2026-12-24T11:00:00+05:30', { owner: true, now: NOW }), null);
  assert.equal(billDateProblem('2026-12-24T12:10:00+05:30', { owner: true, now: NOW }), null, 'phone clock a few minutes ahead');
  assert.match(billDateProblem('2026-12-24T13:00:00+05:30', { owner: true, now: NOW }), /future/);
  assert.match(billDateProblem('2026-12-25T09:00:00+05:30', { owner: false, now: NOW }), /future/);
  assert.equal(billDateProblem('2026-12-17T00:00:00+05:30', { owner: true, now: NOW }), null, '7 days back, from the start of the day');
  assert.match(billDateProblem('2026-12-16T23:59:00+05:30', { owner: true, now: NOW }), /older than 7 days.*Accounts/);
  assert.equal(billDateProblem('2026-06-01T10:00:00+05:30', { owner: false, now: NOW }), null, 'Accounts adds an old bill');
  assert.match(billDateProblem('2025-12-01T10:00:00+05:30', { owner: false, now: NOW }), /more than a year/);
  assert.match(billDateProblem('not a date', { now: NOW }), /Pick/);
  assert.match(billDateProblem('', { now: NOW }), /Pick/);
  for (const m of [billDateProblem('2026-12-01', { owner: true, now: NOW }), billDateProblem('2027-01-01', { now: NOW })]) assert.ok(m.length <= 180);
});

test('possible duplicates: same artist + day + kind + amount, or the same photo; rejected never counts', () => {
  const a = { _id: 'a', employeeId: 'e1', date: '2026-12-20T09:00:00+05:30', category: 'food', amount: 250, status: 'pending', receiptImage: 'https://x/1.jpg' };
  const b = { _id: 'b', employeeId: 'e1', date: '2026-12-20T19:00:00+05:30', category: 'food', amount: 250.0, status: 'verified', receiptImage: 'https://x/2.jpg' };
  const c = { _id: 'c', employeeId: 'e1', date: '2026-12-20T13:00:00+05:30', category: 'food', amount: 250, status: 'rejected', receiptImage: 'https://x/3.jpg' };
  const d = { _id: 'd', employeeId: 'e2', date: '2026-12-21T13:00:00+05:30', category: 'travel', amount: 90, status: 'pending', receiptImage: 'https://x/1.jpg' };
  const e = { _id: 'e', employeeId: 'e1', date: '2026-12-20T13:00:00+05:30', category: 'travel', amount: 250, status: 'pending', receiptImage: '' };
  const f = { _id: 'f', employeeId: 'e1', date: '2026-12-21T13:00:00+05:30', category: 'food', amount: 250, status: 'pending', receiptImage: '' };
  assert.equal(duplicateKey(a), duplicateKey(b));
  const pool = [a, b, c, d, e, f];
  const found = findDuplicates(pool, pool);
  assert.deepEqual(found.get('a').map((x) => [x.expenseId, x.reason]), [['d', 'same_photo'], ['b', 'same_amount_day']]);
  assert.deepEqual(found.get('b').map((x) => x.expenseId), ['a']);
  assert.equal(found.has('c'), false, 'a rejected bill is not flagged');
  assert.deepEqual(found.get('d').map((x) => x.reason), ['same_photo']);
  assert.equal(found.has('e'), false, 'another kind of spend');
  assert.equal(found.has('f'), false, 'another day');
});

test('history: what changed, from → to', () => {
  const before = { amount: 500, date: '2026-12-20T09:00:00.000Z', category: 'food', meals: ['breakfast'], bookingId: 'b1', notes: 'x', receiptImage: 'u1', cameramen: [] };
  const after = { ...before, amount: 450, meals: ['breakfast', 'lunch'], cameramen: [{ name: 'Rahul' }] };
  assert.deepEqual(changesBetween(before, after), [
    { field: 'amount', from: '500', to: '450' },
    { field: 'meals', from: 'breakfast', to: 'breakfast+lunch' },
    { field: 'cameramen', from: '', to: 'Rahul' },
  ]);
  assert.deepEqual(changesBetween(before, { ...before }), []);
  const h = historyEntry({ action: 'edited', user: { _id: 'u1', name: 'Accounts One' }, changes: [], note: ' wrong amount ' });
  assert.equal(h.byName, 'Accounts One');
  assert.equal(h.note, 'wrong amount');
});

test("an approved bill's money changes only by those who approve, with a reason", () => {
  assert.equal(decidedEditProblem({ status: 'pending', changed: ['amount'], role: 'manager' }), null);
  assert.equal(decidedEditProblem({ status: 'verified', changed: ['notes'], role: 'manager' }), null, 'notes are not money');
  assert.equal(decidedEditProblem({ status: 'verified', changed: ['amount'], role: 'manager', reason: 'typo fix' }).status, 403);
  assert.equal(decidedEditProblem({ status: 'verified', changed: ['amount'], role: 'accounts' }).status, 400);
  assert.equal(decidedEditProblem({ status: 'verified', changed: ['date'], role: 'accounts', reason: 'ok' }).status, 400, 'a real reason');
  assert.equal(decidedEditProblem({ status: 'verified', changed: ['amount'], role: 'accounts', reason: 'bill says 450' }), null);
});

test('an approval names the amount it saw', () => {
  assert.equal(staleApprovalProblem({ expected: undefined, current: 900 }), null);
  assert.equal(staleApprovalProblem({ expected: 500, current: 500 }), null);
  assert.equal(staleApprovalProblem({ expected: '500.00', current: 500 }), null);
  assert.match(staleApprovalProblem({ expected: 500, current: 900 }), /changed \(now ₹900\)/);
});

test('a cameraman counts once a shoot that day lists him, or once the bill is approved', () => {
  const crew = [{ memberId: 'm1', name: 'A', onShoot: true }, { memberId: 'm2', name: 'B', onShoot: false }, { memberId: 'm3', name: 'C' }];
  assert.deepEqual(countedCameramenOf({ status: 'pending', cameramen: crew }).map((c) => c.name), ['A']);
  assert.deepEqual(countedCameramenOf({ status: 'verified', cameramen: crew }).map((c) => c.name), ['A', 'B', 'C']);
  assert.deepEqual(countedCameramenOf({ status: 'rejected', cameramen: crew }).map((c) => c.name), ['A']);
});
