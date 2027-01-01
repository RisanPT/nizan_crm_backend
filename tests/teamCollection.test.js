// One balance per work for its whole team (the owner, 2027-01-01): what anybody entered counts for everybody; who, never how much.
import test from 'node:test';
import assert from 'node:assert/strict';
import { enteredAlready, enteredByNames, teamEntered } from '../utils/collectionCheck.js';
import { busyKeys, oneAtATime } from '../utils/oneAtATime.js';

const work = { totalPrice: 20000, discountAmount: 1000, advanceAmount: 5000 }; // ₹14,000 to collect
const c = (amount, status, id = 'malu', name = 'Malu') => ({ amount, status, employeeId: { _id: id, name } });
const of = (...list) => teamEntered(work, list);

test('nothing, a part, all of it: checked or still waiting, never the rejected', () => {
  assert.deepEqual(of(), { state: 'none', left: 14000, by: [], waiting: false });
  assert.deepEqual(of(c(14000, 'rejected')), { state: 'none', left: 14000, by: [], waiting: false });
  assert.deepEqual(of(c(10000, 'pending')), { state: 'part', left: 4000, by: [{ key: 'malu', name: 'Malu' }], waiting: true });
  assert.deepEqual(of(c(10000, 'verified'), c(4000, 'pending', 'fidha', 'Fidha')).state, 'full');
  assert.deepEqual([of(c(14000, 'verified')).waiting, of(c(13999.6, 'pending')).state, of(c(15000, 'pending')).left], [false, 'full', 0]);
});

test('the verified total on the booking counts too; an associate has a name; nothing to collect is not "entered"', () => {
  assert.equal(teamEntered({ ...work, collectedAmount: 14000 }, []).state, 'full');
  assert.equal(teamEntered({ ...work, collectedAmount: 10000 }, [c(10000, 'verified')]).left, 4000, 'not counted twice');
  assert.deepEqual(of({ amount: 14000, status: 'pending', associateId: { _id: 'a1', name: 'Rizwana' } }).by, [{ key: 'assoc_a1', name: 'Rizwana' }]);
  assert.equal(teamEntered({ totalPrice: 5000, advanceAmount: 5000 }, []).state, 'none');
  assert.equal(teamEntered({ totalPrice: 5000, advanceAmount: 5000 }, [c(500, 'pending')]).state, 'full');
});

test('the refusal says who and never how much', () => {
  assert.equal(enteredAlready(of(c(14000, 'pending')), 'fidha'), 'The payment of this work is already entered by Malu, waiting for a check by Accounts. If the client paid again, tell Accounts.');
  assert.equal(enteredAlready(of(c(14000, 'verified')), 'malu'), 'The payment of this work is already entered by you. If the client paid again, tell Accounts.');
  assert.equal(enteredAlready(of(c(9000, 'pending')), 'fidha'), '');
  assert.deepEqual(enteredByNames(of(c(1, 'pending'), c(2, 'pending'), c(3, 'pending', 'fidha', 'Fidha')).by, 'fidha'), ['Malu', 'you']);
});

test('two at the same moment are taken one by one; another work does not wait; a failure stops nobody', async () => {
  const log = [];
  const job = (name, ms, fail) => async () => {
    log.push(`${name}+`);
    await new Promise((r) => setTimeout(r, ms));
    log.push(`${name}-`);
    if (fail) throw new Error(name);
    return name;
  };
  const all = await Promise.allSettled([oneAtATime('w1', job('a', 20, true)), oneAtATime('w1', job('b', 1)), oneAtATime('w2', job('c', 1))]);
  assert.deepEqual(all.map((r) => r.value ?? r.reason.message), ['a', 'b', 'c']);
  assert.ok(log.indexOf('a-') < log.indexOf('b+') && log.indexOf('c-') < log.indexOf('a-'), log.join(' '));
  assert.equal(busyKeys(), 0);
});
