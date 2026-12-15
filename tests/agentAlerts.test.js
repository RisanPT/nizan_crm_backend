// The alert rules: node --test tests/agentAlerts.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { countsFrom, sortAlerts, toAlertView, validateNewAlert, validateResolve } from '../utils/agentAlerts.js';

const good = { kind: 'payment_conflict', severity: 'urgent', title: 'Two payments for one date', detail: 'see lead', market: 'bangalore' };

test('a good alert is accepted and cleaned; a bad kind, severity, title, market or id is refused with the reason', () => {
  const ok = validateNewAlert({ ...good, title: '  Two payments for one date  ' });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.title, 'Two payments for one date');
  assert.equal(ok.value.leadId, null);
  assert.equal(validateNewAlert({ ...good, market: '' }).ok, true);
  const bad = validateNewAlert({ kind: 'party', severity: 'loud', title: ' ', market: 'mars', leadId: 'nope' });
  assert.equal(bad.ok, false);
  assert.equal(bad.errors.length, 5);
  assert.equal(validateNewAlert({ ...good, leadId: '64b000000000000000000001', bookingId: '64b000000000000000000002' }).ok, true);
});

test('resolving needs a note and a known resolution', () => {
  assert.equal(validateResolve({ resolution: 'no_action' }).ok, false);
  assert.equal(validateResolve({ note: '  ', resolution: 'no_action' }).ok, false);
  assert.equal(validateResolve({ note: 'Called her, moved the date', resolution: 'pay_back_now' }).ok, false);
  const r = validateResolve({ note: ' Called her, moved the date ', resolution: 'moved_date' });
  assert.equal(r.ok, true);
  assert.equal(r.note, 'Called her, moved the date');
  for (const resolution of ['moved_date', 'spare_capacity', 'refund_requested', 'no_action', 'other']) assert.equal(validateResolve({ note: 'done ok', resolution }).ok, true);
});

test('newest first, the open ones before the rest, and urgent first within the open ones', () => {
  const at = (n) => new Date(2026, 11, n);
  const list = [
    { id: 'old-urgent', status: 'open', severity: 'urgent', createdAt: at(1) },
    { id: 'new-normal', status: 'open', severity: 'normal', createdAt: at(9) },
    { id: 'new-urgent', status: 'open', severity: 'urgent', createdAt: at(5) },
    { id: 'ack-newest', status: 'acknowledged', severity: 'urgent', createdAt: at(10) },
    { id: 'resolved', status: 'resolved', severity: 'high', createdAt: at(8) },
    { id: 'open-high', status: 'open', severity: 'high', createdAt: at(7) },
  ];
  assert.deepEqual(sortAlerts(list).map((a) => a.id), ['new-urgent', 'old-urgent', 'open-high', 'new-normal', 'ack-newest', 'resolved']);
});

test('counts always have the three statuses, and the view carries the timeline', () => {
  assert.deepEqual(countsFrom([{ _id: 'open', n: 2 }, { _id: 'resolved', n: 1 }, { _id: 'weird', n: 9 }]), { open: 2, acknowledged: 0, resolved: 1 });
  assert.deepEqual(countsFrom(), { open: 0, acknowledged: 0, resolved: 0 });
  const v = toAlertView({ _id: 'a1', kind: 'system', severity: 'normal', status: 'open', title: 't', createdAt: 'T', timeline: [{ at: 'T', by: 'bot', action: 'raised' }] });
  assert.equal(v.id, 'a1');
  assert.equal(v.leadId, null);
  assert.deepEqual(v.timeline, [{ at: 'T', by: 'bot', action: 'raised', note: '' }]);
});
