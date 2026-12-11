// The pure rules of handovers, messages, reasons for not booking, service areas and alert escalation: node --test tests/agentHandovers.test.js
// No database. All names, pincodes and ids are SAMPLES. The escalation rules run on fake clocks.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSummary, canMove, countsOf, mayFinish, parseHandoverQuery, priorityOf, requireNote, sortHandovers, toHandoverView, validateBotHandover,
} from '../utils/agentHandovers.js';
import { botStatusOf, draftRefusal, maskName, validateBotMessage, validateText, visibleName } from '../utils/agentMessages.js';
import { NOT_BOOKED_CODES, reasonCounts, validateNotBooked } from '../utils/notBookedReason.js';
import { pickArea, prefixesOf, validateAreaRows } from '../utils/serviceAreas.js';
import { dueForEscalation, escalationRecipients, minutesToEscalation, minutesUsable, paymentAlertRecipients } from '../utils/agentAlertEscalation.js';
import { DEFAULT_AGENT_SETTINGS, applyChanges, diffChanges, mergeSettings, paymentReadiness, validatePatch } from '../utils/agentSettings.js';
import { dutiesOf, mayDecideRefund, mayUseAlerts, roleAllowed, HANDOVER_ROLES } from '../utils/agentAccess.js';
import { BOT_SCOPES, validateScopes } from '../utils/botAuth.js';
import { toAlertView } from '../utils/agentAlerts.js';

const ID1 = '64b000000000000000000001';
const ID2 = '64b000000000000000000002';

// ── handovers ───────────────────────────────────────────────────────────────

test('a bot handover needs a lead, a known reason and a summary of 3 to 1000 characters', () => {
  assert.equal(validateBotHandover({ leadId: ID1, reason: 'asked_for_person', summary: 'Wants a person (sample)' }).ok, true);
  const bad = validateBotHandover({ leadId: 'x', reason: 'bored', summary: 'ab', market: 'mars' });
  assert.equal(bad.ok, false);
  assert.equal(bad.errors.length, 4);
  assert.equal(validateBotHandover({ leadId: ID1, reason: 'other', summary: 'x'.repeat(1001) }).value?.summary.length ?? 1000, 1000);
});

test('moves: waiting and assigned can go on; resolved and returned_to_ai are final', () => {
  assert.equal(canMove('waiting', 'assigned'), true);
  assert.equal(canMove('waiting', 'resolved'), true);
  assert.equal(canMove('waiting', 'returned_to_ai'), true);
  assert.equal(canMove('assigned', 'assigned'), true);
  assert.equal(canMove('assigned', 'waiting'), false);
  assert.equal(canMove('resolved', 'assigned'), false);
  assert.equal(canMove('returned_to_ai', 'resolved'), false);
});

test('a note of 3 characters is needed; only the assignee or a manager may finish', () => {
  assert.equal(requireNote('  ').ok, false);
  assert.equal(requireNote('ok').ok, false);
  assert.equal(requireNote(' called her ').note, 'called her');
  assert.equal(mayFinish({ isManager: true, userId: ID1, assignedTo: null }), true);
  assert.equal(mayFinish({ isManager: false, userId: ID1, assignedTo: ID1 }), true);
  assert.equal(mayFinish({ isManager: false, userId: ID1, assignedTo: ID2 }), false);
  assert.equal(mayFinish({ isManager: false, userId: ID1, assignedTo: null }), false);
});

test('a complaint is high priority; waiting first, complaints first within waiting, oldest first; the rest newest first', () => {
  assert.equal(priorityOf('complaint'), 'high');
  assert.equal(priorityOf('short_notice'), 'normal');
  const t = (m) => new Date(Date.UTC(2026, 11, 11, 9, m));
  const rows = [
    { id: 'res-new', status: 'resolved', reason: 'other', createdAt: t(50) },
    { id: 'wait-old', status: 'waiting', reason: 'short_notice', createdAt: t(1) },
    { id: 'wait-new-complaint', status: 'waiting', reason: 'complaint', createdAt: t(40) },
    { id: 'wait-new', status: 'waiting', reason: 'outside_area', createdAt: t(30) },
    { id: 'res-old', status: 'returned_to_ai', reason: 'other', createdAt: t(2) },
    { id: 'assigned', status: 'assigned', reason: 'other', createdAt: t(20) },
  ];
  assert.deepEqual(sortHandovers(rows).map((r) => r.id), ['wait-new-complaint', 'wait-old', 'wait-new', 'res-new', 'assigned', 'res-old']);
});

test('counts cover every status and reason; the query ignores a bad filter and caps the limit', () => {
  const c = countsOf([{ _id: { status: 'waiting', reason: 'complaint' }, n: 2 }, { _id: { status: 'resolved', reason: 'complaint' }, n: 1 }, { _id: { status: 'weird', reason: 'x' }, n: 9 }]);
  assert.deepEqual(c.byStatus, { waiting: 2, assigned: 0, resolved: 1, returned_to_ai: 0 });
  assert.equal(c.byReason.complaint, 3);
  const q = parseHandoverQuery({ status: 'bogus', reason: 'complaint', market: 'chennai', assignedTo: 'me', limit: '9999', before: 'not a date' }, ID1);
  assert.deepEqual(q.filter, { reason: 'complaint', assignedTo: ID1, market: 'chennai' });
  assert.equal(q.limit, 200);
  assert.equal(parseHandoverQuery({}, ID1).limit, 50);
});

test('the summary states facts only: the date, the days, the place; no price and no invented number', () => {
  const s = buildSummary({ reason: 'short_notice', routeReason: 'short_notice', eventDate: '2027-04-09', daysAhead: 119, windowDays: 120, market: 'bangalore', pincode: '560034', language: 'en' });
  assert.match(s, /2027-04-09 \(119 days away, window 120\)/);
  assert.match(s, /560034/);
  assert.doesNotMatch(s, /₹|rs\.?\s?\d|price of|\d,\d{3}/i);
  assert.match(buildSummary({ reason: 'other', routeReason: 'short_notice' }), /No event date given yet/);
  assert.match(buildSummary({ reason: 'other', routeReason: 'short_notice' }), /Location not given yet/);
  assert.match(buildSummary({ reason: 'returning_lead', pendingLost: true }), /Lost request is pending/);
  assert.ok(buildSummary({ reason: 'other', routeReason: 'outside_area' }).length >= 3);
});

test('the view carries the contract fields, a priority and the lead', () => {
  const v = toHandoverView(
    { _id: ID1, leadId: ID2, market: 'bangalore', reason: 'complaint', summary: 'sample', status: 'waiting', daysToEvent: 5, createdAt: new Date(), timeline: [{ at: new Date(), by: 'AI agent', action: 'created', note: 'complaint' }] },
    { _id: ID2, name: 'Sample Customer', phone: '9000000001', status: 'Contacted', language: 'en' },
  );
  assert.equal(v.priority, 'high');
  assert.equal(v.lead.name, 'Sample Customer');
  assert.equal(v.assignedTo, null);
  assert.equal(v.timeline[0].action, 'created');
  assert.equal(v.resolvedAt, null);
});

// ── messages ────────────────────────────────────────────────────────────────

test('a bot message is an inbound or a draft with 1 to 4000 characters', () => {
  assert.equal(validateBotMessage({ leadId: ID1, direction: 'inbound', text: 'Hi (sample)', language: 'en', externalId: 'wamid.sample' }).ok, true);
  assert.equal(validateBotMessage({ leadId: ID1, direction: 'outbound_approved', text: 'x' }).ok, false);
  assert.equal(validateBotMessage({ leadId: ID1, direction: 'inbound', text: '' }).ok, false);
  assert.equal(validateBotMessage({ leadId: ID1, direction: 'inbound', text: 'x'.repeat(4001) }).ok, false);
  assert.equal(validateBotMessage({ leadId: ID1, direction: 'inbound', text: 'x', language: 'fr' }).ok, false);
  assert.equal(validateText('  note  ').text, 'note');
  assert.equal(validateText(' ').ok, false);
});

test('names: managers and the assigned person see the full name, others "First L."; the placeholder stays', () => {
  assert.equal(maskName('Priya Sharma'), 'Priya S.');
  assert.equal(maskName('Priya'), 'Priya');
  assert.equal(maskName('Unknown (AI chat)'), 'Unknown (AI chat)');
  assert.deepEqual(visibleName('Priya Sharma', { isManager: true }), { name: 'Priya Sharma', nameMasked: false });
  assert.deepEqual(visibleName('Priya Sharma', { isAssigned: true }), { name: 'Priya Sharma', nameMasked: false });
  assert.deepEqual(visibleName('Priya Sharma', {}), { name: 'Priya S.', nameMasked: true });
  assert.equal(visibleName('Unknown (AI chat)', {}).nameMasked, false);
});

test('botStatus: stopped, then manual, then paused, then limited, then active', () => {
  const s = (over) => mergeSettings(over);
  const hybrid = s({ modes: { sales: { bangalore: 'hybrid' } } });
  assert.equal(botStatusOf({ settings: hybrid, market: 'bangalore' }), 'active');
  assert.equal(botStatusOf({ settings: hybrid, market: 'bangalore', handoverStatus: 'waiting' }), 'limited');
  assert.equal(botStatusOf({ settings: hybrid, market: 'bangalore', handoverStatus: 'assigned' }), 'paused');
  assert.equal(botStatusOf({ settings: hybrid, market: 'chennai' }), 'manual'); // default mode is manual
  assert.equal(botStatusOf({ settings: hybrid, market: '' }), 'manual'); // a lead without a market counts as manual
  assert.equal(botStatusOf({ settings: s({ modes: { sales: { bangalore: 'hybrid' } }, stopped: { sales: true } }), market: 'bangalore', handoverStatus: 'assigned' }), 'stopped');
});

test('a draft is refused: stopped 423, manual 409, paused 409; hybrid and automatic write drafts', () => {
  const st = (over) => mergeSettings(over);
  assert.equal(draftRefusal({ settings: st({ stopped: { sales: true } }), market: 'bangalore' }).code, 'AGENT_STOPPED');
  assert.equal(draftRefusal({ settings: st({ stopped: { sales: true } }), market: 'bangalore' }).status, 423);
  assert.equal(draftRefusal({ settings: st({}), market: 'bangalore' }).code, 'AGENT_MODE_MANUAL');
  const h = st({ modes: { sales: { bangalore: 'hybrid', chennai: 'automatic' } } });
  assert.equal(draftRefusal({ settings: h, market: 'bangalore', handoverStatus: 'assigned' }).code, 'BOT_PAUSED');
  assert.equal(draftRefusal({ settings: h, market: 'bangalore', handoverStatus: 'waiting' }), null);
  assert.equal(draftRefusal({ settings: h, market: 'chennai' }), null);
});

// ── reasons for not booking, service areas ─────────────────────────────────────

test('the not-booked reason: a known code; other needs text; 500 characters at most; empty is allowed only when not required', () => {
  assert.equal(validateNotBooked({ code: 'price', text: 'felt high (sample)' }).ok, true);
  assert.equal(validateNotBooked({ code: 'nope' }).ok, false);
  assert.equal(validateNotBooked({ code: 'other' }).ok, false);
  assert.equal(validateNotBooked({ code: 'other', text: 'moved abroad (sample)' }).ok, true);
  assert.equal(validateNotBooked({ code: 'price', text: 'x'.repeat(501) }).ok, false);
  assert.equal(validateNotBooked({}).ok, false);
  assert.deepEqual(validateNotBooked({}, { required: false }), { ok: true, value: null, errors: [] });
  assert.equal(NOT_BOOKED_CODES.length, 9);
  const rows = reasonCounts([{ _id: 'price', n: 3 }, { _id: 'other', n: 1 }, { _id: 'bogus', n: 5 }]);
  assert.deepEqual(rows.slice(0, 2), [{ code: 'price', count: 3 }, { code: 'other', count: 1 }]);
  assert.equal(rows.length, NOT_BOOKED_CODES.length);
});

test('service areas: a list is checked row by row; an exact pincode beats a prefix, a longer prefix beats a shorter; inactive rows are ignored', () => {
  assert.equal(validateAreaRows([]).ok, false);
  assert.equal(validateAreaRows([{ pincode: '560034', market: 'bangalore' }, { pincodePrefix: '6000', market: 'chennai' }]).ok, true);
  assert.equal(validateAreaRows([{ pincode: '56', market: 'bangalore' }, { market: 'mars' }, { pincode: '560034', pincodePrefix: '56', market: 'bangalore' }]).errors.length, 4);
  const rows = [
    { pincodePrefix: '56', market: 'bangalore', city: 'prefix2' },
    { pincodePrefix: '5600', market: 'bangalore', city: 'prefix4' },
    { pincode: '560034', market: 'bangalore', city: 'exact' },
    { pincode: '600020', market: 'chennai', active: false },
  ];
  assert.equal(pickArea(rows, '560034').city, 'exact');
  assert.equal(pickArea(rows, '560099').city, 'prefix4');
  assert.equal(pickArea(rows, '569999').city, 'prefix2');
  assert.equal(pickArea(rows, '600020'), null);
  assert.equal(pickArea([], '560034'), null); // no list loaded: nothing is served (outside_area)
  assert.deepEqual(prefixesOf('560034'), ['56003', '5600', '560', '56']);
});

// ── settings: duties, escalation minutes, readiness ────────────────────────────

test('the new settings start safe: minutes null, no duty holders, the Lost reason not required', () => {
  const s = mergeSettings({});
  assert.equal(s.paymentAlertEscalationMinutes, null);
  assert.deepEqual(s.alertDuties, { payment_alert_owner: [], payment_alert_backup: [], refund_approver: [] });
  assert.equal(s.requireNotBookedReason, false);
  assert.equal(DEFAULT_AGENT_SETTINGS.paymentAlertEscalationMinutes, null);
});

test('the escalation minutes are a whole number 2 to 240 or null; the duties are lists of up to 5 different ids', () => {
  assert.equal(validatePatch({ paymentAlertEscalationMinutes: 15 }).ok, true);
  assert.equal(validatePatch({ paymentAlertEscalationMinutes: null }).ok, true);
  assert.equal(validatePatch({ paymentAlertEscalationMinutes: null }).changes.paymentAlertEscalationMinutes, null);
  for (const bad of [1, 241, 2.5, 'abc', true]) assert.equal(validatePatch({ paymentAlertEscalationMinutes: bad }).ok, false, String(bad));
  assert.equal(validatePatch({ alertDuties: { payment_alert_owner: [ID1], refund_approver: [] } }).ok, true);
  assert.equal(validatePatch({ alertDuties: { payment_alert_owner: [ID1, ID1] } }).ok, false);
  assert.equal(validatePatch({ alertDuties: { payment_alert_owner: ['nope'] } }).ok, false);
  assert.equal(validatePatch({ alertDuties: { payment_alert_owner: 'x' } }).ok, false);
  assert.equal(validatePatch({ alertDuties: { payment_alert_owner: Array.from({ length: 6 }, (_, i) => `64b00000000000000000000${i}`) } }).ok, false);
  assert.equal(validatePatch({ alertDuties: { someone_else: [ID1] } }).ok, false);
  assert.equal(validatePatch({ requireNotBookedReason: true }).ok, true);
  assert.equal(validatePatch({ requireNotBookedReason: 'yes' }).ok, false);
});

test('a duty change is a change only when the people differ (order does not matter); settings merge and apply', () => {
  const cur = mergeSettings({ alertDuties: { payment_alert_owner: [ID1, ID2] } });
  assert.deepEqual(diffChanges(cur, { 'alertDuties.payment_alert_owner': [ID2, ID1] }), []);
  assert.equal(diffChanges(cur, { 'alertDuties.payment_alert_owner': [ID1] }).length, 1);
  assert.equal(diffChanges(cur, { paymentAlertEscalationMinutes: 10 })[0].from, null);
  assert.equal(applyChanges(cur, { paymentAlertEscalationMinutes: 10 }).paymentAlertEscalationMinutes, 10);
  assert.deepEqual(cur.alertDuties.payment_alert_owner, [ID1, ID2]);
});

test('readiness: the payment tests are ready only with the minutes and every duty set; missing names the keys', () => {
  assert.deepEqual(paymentReadiness(mergeSettings({})).missing, [
    'paymentAlertEscalationMinutes', 'alertDuties.payment_alert_owner', 'alertDuties.payment_alert_backup', 'alertDuties.refund_approver',
  ]);
  const part = paymentReadiness(mergeSettings({ paymentAlertEscalationMinutes: 10, alertDuties: { payment_alert_owner: [ID1] } }));
  assert.equal(part.ready, false);
  assert.deepEqual(part.missing, ['alertDuties.payment_alert_backup', 'alertDuties.refund_approver']);
  const all = paymentReadiness(mergeSettings({ paymentAlertEscalationMinutes: 10, alertDuties: { payment_alert_owner: [ID1], payment_alert_backup: [ID2], refund_approver: [ID1] } }));
  assert.deepEqual(all, { ready: true, missing: [] });
});

test('duties: a holder is a user whose id is in the list; alert routes take an alert role or a holder; refunds a refund approver, manager or admin', () => {
  const st = mergeSettings({ alertDuties: { payment_alert_owner: [ID1], refund_approver: [ID2] } });
  const owner = { _id: ID1, role: 'sales' };
  const approver = { _id: ID2, role: 'sales_executive' };
  const nobody = { _id: '64b000000000000000000003', role: 'sales' };
  assert.deepEqual(dutiesOf(owner, st), ['payment_alert_owner']);
  assert.equal(mayUseAlerts(owner, st), true);
  assert.equal(mayUseAlerts(nobody, st), false);
  assert.equal(mayUseAlerts({ _id: ID1, role: 'manager' }, mergeSettings({})), true);
  assert.equal(mayUseAlerts({ _id: ID1, role: 'marketing' }, mergeSettings({})), false);
  assert.equal(mayDecideRefund(approver, st), true);
  assert.equal(mayDecideRefund(owner, st), false);
  assert.equal(mayDecideRefund({ role: 'manager' }, st), true);
  assert.equal(mayDecideRefund({ role: 'admin' }, st), true);
  assert.equal(mayDecideRefund({ role: 'sales_manager' }, st), false);
});

test('roles: marketing roles are not handover staff', () => {
  for (const r of ['marketing', 'marketing_admin', 'marketing_manager', 'marketing_executive']) assert.equal(roleAllowed({ role: r }, HANDOVER_ROLES), false, r);
  for (const r of ['admin', 'manager', 'sales_manager', 'regional_manager', 'sales', 'sales_executive']) assert.equal(roleAllowed({ role: r }, HANDOVER_ROLES), true, r);
});

test('the four new bot scopes exist and are accepted for a bot client', () => {
  for (const s of ['route:decide', 'leads:read', 'handovers:write', 'messages:write', 'leads:write', 'availability:read', 'alerts:write']) assert.ok(BOT_SCOPES.includes(s), s);
  assert.equal(validateScopes(['route:decide', 'leads:read', 'handovers:write', 'messages:write']).ok, true);
});

// ── escalation, on fake clocks ──────────────────────────────────────────────────

const T0 = new Date('2026-12-11T09:00:00.000Z');
const at = (min) => new Date(T0.getTime() + min * 60_000);
const open = (over = {}) => ({ kind: 'payment_conflict', status: 'open', createdAt: T0, escalatedAt: null, ...over });

test('escalation: an open payment alert escalates exactly when the minutes have passed, never before', () => {
  assert.equal(dueForEscalation(open(), { now: at(9), minutes: 10 }), false);
  assert.equal(dueForEscalation(open(), { now: at(10), minutes: 10 }), true);
  assert.equal(dueForEscalation(open(), { now: at(500), minutes: 10 }), true);
  assert.equal(minutesToEscalation(open(), { now: at(4), minutes: 10 }), 6);
  assert.equal(minutesToEscalation(open(), { now: at(10), minutes: 10 }), 0);
});

test('escalation: not set (null) means nothing escalates; nor an acknowledged, resolved, already escalated or other-kind alert', () => {
  assert.equal(dueForEscalation(open(), { now: at(999), minutes: null }), false);
  assert.equal(dueForEscalation(open(), { now: at(999), minutes: 1 }), false); // below the 2 minute floor
  assert.equal(dueForEscalation(open({ status: 'acknowledged' }), { now: at(999), minutes: 10 }), false);
  assert.equal(dueForEscalation(open({ status: 'resolved' }), { now: at(999), minutes: 10 }), false);
  assert.equal(dueForEscalation(open({ escalatedAt: at(10) }), { now: at(999), minutes: 10 }), false);
  assert.equal(dueForEscalation(open({ kind: 'number_quality' }), { now: at(999), minutes: 10 }), false);
  assert.equal(minutesToEscalation(open({ status: 'acknowledged' }), { now: at(1), minutes: 10 }), null);
  assert.equal(minutesUsable(2) && minutesUsable(240) && !minutesUsable(241) && !minutesUsable(null) && !minutesUsable(2.5), true);
});

test('who receives: the owners, else the admins; escalated: the backup, else the managers, else the admins', () => {
  assert.deepEqual(paymentAlertRecipients({ duties: { payment_alert_owner: [ID1] }, adminIds: ['a1'] }), { ids: [ID1], via: 'owner' });
  assert.deepEqual(paymentAlertRecipients({ duties: {}, adminIds: ['a1', 'a2'] }), { ids: ['a1', 'a2'], via: 'admin' });
  assert.deepEqual(escalationRecipients({ duties: { payment_alert_backup: [ID2] }, managerIds: ['m1'], adminIds: ['a1'] }), { ids: [ID2], via: 'backup' });
  assert.deepEqual(escalationRecipients({ duties: { payment_alert_owner: [ID1] }, managerIds: ['m1'], adminIds: ['a1'] }), { ids: ['m1'], via: 'managers' });
  assert.deepEqual(escalationRecipients({ duties: { payment_alert_owner: [ID1] }, managerIds: [], adminIds: ['a1'] }), { ids: ['a1'], via: 'admins' });
  assert.deepEqual(escalationRecipients({ duties: {}, managerIds: ['m1'], adminIds: ['a1'] }), { ids: ['a1'], via: 'admins' }); // no duty at all
});

test('the alert view carries the escalation and the refund request', () => {
  const v = toAlertView({ _id: ID1, kind: 'payment_conflict', severity: 'urgent', status: 'resolved', title: 'sample', createdAt: T0, escalatedAt: at(10), escalationLevel: 1, refundRequest: { status: 'requested', requestedBy: ID2, requestedByName: 'Sample', requestedAt: at(20), note: 'n' }, timeline: [] });
  assert.equal(v.escalationLevel, 1);
  assert.equal(v.refundRequest.status, 'requested');
  assert.equal(toAlertView({ _id: ID1, kind: 'system', severity: 'normal', status: 'open', title: 't', createdAt: T0 }).refundRequest, null);
  assert.equal(toAlertView({ _id: ID1, kind: 'system', severity: 'normal', status: 'open', title: 't', createdAt: T0, refundRequest: { status: '' } }).refundRequest, null);
});

test('leadership (CEO, Executive Director) may read the new mounts and can never decide a draft, take over or approve a refund', async () => {
  const { ceoVerdict } = await import('../utils/ceoAccess.js');
  for (const p of ['/api/agent-handovers', '/api/agent-conversations', '/api/agent-leads/not-booked-reasons']) assert.equal(ceoVerdict('GET', p).ok, true, p);
  for (const [m, p] of [
    ['POST', '/api/agent-messages/64b000000000000000000001/approve'],
    ['POST', '/api/agent-handovers/64b000000000000000000001/take-over'],
    ['POST', '/api/agent-conversations/64b000000000000000000001/notes'],
    ['PUT', '/api/agent-leads/64b000000000000000000001/not-booked-reason'],
    ['POST', '/api/agent-alerts/64b000000000000000000001/refund/approve'],
  ]) assert.equal(ceoVerdict(m, p).code, 'CEO_READ_ONLY', `${m} ${p}`);
});
