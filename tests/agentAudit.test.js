// The audit trail rules: node --test tests/agentAudit.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { AUDIT_LIMIT_DEFAULT, AUDIT_LIMIT_MAX, cleanEntry, ipOf, parseAuditQuery, staffActor, toAuditView } from '../utils/agentAudit.js';
import { ALERT_ROLES, AUDIT_ROLES, roleAllowed } from '../utils/agentAccess.js';

test('an entry keeps known actor types and results, and falls back safely for the rest', () => {
  const e = cleanEntry({ actorType: 'robot', action: '  settings.update ', result: 'maybe', summary: 'x'.repeat(900) });
  assert.equal(e.actorType, 'system');
  assert.equal(e.result, 'ok');
  assert.equal(e.action, 'settings.update');
  assert.equal(e.summary.length, 500);
  assert.equal(cleanEntry({}).action, 'unknown');
  assert.equal(cleanEntry({ actorType: 'bot', result: 'refused' }).result, 'refused');
});

test('the audit query: filters are kept when valid, ignored when not, and the limit is capped', () => {
  assert.deepEqual(parseAuditQuery({}), { filter: {}, limit: AUDIT_LIMIT_DEFAULT });
  const q = parseAuditQuery({ actorType: 'bot', action: 'bot.login', before: '2026-12-01T00:00:00Z', limit: '20' });
  assert.equal(q.filter.actorType, 'bot');
  assert.equal(q.filter.action, 'bot.login');
  assert.equal(q.filter.at.$lt.toISOString(), '2026-12-01T00:00:00.000Z');
  assert.equal(q.limit, 20);
  assert.deepEqual(parseAuditQuery({ actorType: 'alien', before: 'yesterday-ish', limit: '0' }), { filter: {}, limit: AUDIT_LIMIT_DEFAULT });
  assert.equal(parseAuditQuery({ limit: '99999' }).limit, AUDIT_LIMIT_MAX);
});

test('the view has the contract fields only (no details), and the actor and address helpers read a request', () => {
  const v = toAuditView({ _id: 'abc', at: 'T', actorType: 'staff', actorId: '1', actorName: 'A', action: 'x', result: 'ok', details: { secret: 1 } });
  assert.deepEqual(Object.keys(v).sort(), ['action', 'actorId', 'actorName', 'actorType', 'at', 'id', 'ip', 'result', 'summary', 'targetId', 'targetType']);
  assert.deepEqual(staffActor({ _id: 'u1', name: 'Asha' }), { actorType: 'staff', actorId: 'u1', actorName: 'Asha' });
  assert.equal(ipOf({ ip: '1.2.3.4' }), '1.2.3.4');
  assert.equal(ipOf({ socket: { remoteAddress: '::1' } }), '::1');
  assert.equal(ipOf({}), '');
});

test('alerts: admin, manager and the sales leads; the audit log: admin and manager only', () => {
  for (const role of ['admin', 'manager', 'sales_manager', 'regional_manager']) assert.equal(roleAllowed({ role }, ALERT_ROLES), true, role);
  for (const role of ['sales', 'artist', 'driver', '', undefined]) assert.equal(roleAllowed({ role }, ALERT_ROLES), false, String(role));
  assert.equal(roleAllowed({ role: 'Manager' }, AUDIT_ROLES), true);
  assert.equal(roleAllowed({ role: 'sales_manager' }, AUDIT_ROLES), false);
  assert.equal(roleAllowed(null, AUDIT_ROLES), false);
});
