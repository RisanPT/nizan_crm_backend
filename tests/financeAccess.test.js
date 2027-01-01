import test from 'node:test';
import assert from 'node:assert/strict';
import { canReadAnalystReport, canReadPaymentsReceived, isOwnEntriesOnly, onlyIf } from '../utils/financeAccess.js';

const user = (role, permissions = []) => ({ role, permissions });

test('an artist and a driver never read the company lists, whatever their role record holds', () => {
  for (const role of ['artist', 'driver', ' Artist ']) {
    for (const permissions of [[], ['finance'], ['payables', 'reports', 'company_finance']]) {
      assert.equal(isOwnEntriesOnly(user(role)), true);
      assert.equal(canReadPaymentsReceived(user(role, permissions)), false);
      assert.equal(canReadAnalystReport(user(role, permissions)), false);
    }
  }
});

test('Accounts and the owners read both, with or without a role record', () => {
  for (const role of ['admin', 'manager', 'accounts', 'finance_head', 'ceo', 'executive_director']) {
    assert.equal(canReadPaymentsReceived(user(role)), true, role);
    assert.equal(canReadAnalystReport(user(role)), true, role);
  }
});

test('the others by the permission that opens the screen in the app', () => {
  assert.equal(canReadPaymentsReceived(user('custom', ['payables.collections'])), true);
  assert.equal(canReadPaymentsReceived(user('custom', ['payables'])), true);
  assert.equal(canReadPaymentsReceived(user('custom', ['payables.hra'])), false);
  assert.equal(canReadAnalystReport(user('artist_head', ['reports'])), true);
  for (const role of ['sales', 'crm', 'fleet_manager', 'hr', 'marketing_admin', '']) {
    assert.equal(canReadPaymentsReceived(user(role, ['bookings', 'sales'])), false, role);
    assert.equal(canReadAnalystReport(user(role, ['bookings', 'sales'])), false, role);
  }
  assert.equal(canReadPaymentsReceived(undefined), false);
});

test('onlyIf lets through or answers 403', () => {
  const ask = (role) => {
    let out = '';
    const res = { status: (s) => { out = s; return { json: () => {} }; } };
    onlyIf(canReadPaymentsReceived)({ user: user(role) }, res, () => { out = 'next'; });
    return out;
  };
  assert.equal(ask('accounts'), 'next');
  assert.equal(ask('artist'), 403);
});
