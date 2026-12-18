// Calls step rules (no database): the call settings, the outbound refusals, calling hours in Indian time, the status moves, the do-not-call
// input and the new scopes. node --test tests/agentCalls.test.js
// Every id, name and number below is SAMPLE data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyChanges, mergeSettings, validatePatch } from '../utils/agentSettings.js';
import { callingHoursProblems } from '../utils/agentCallsMarketingConfig.js';
import { botConfigOf } from '../utils/agentBotConfig.js';
import { BOT_SCOPES, validateScopes } from '../utils/botAuth.js';
import {
  attemptsOf,
  istHhmm,
  outboundRefusal,
  parseCallQuery,
  statusMoveAllowed,
  toPrefView,
  validateCallInput,
  validateCallPatch,
  validateDncInput,
  withinCallingHours,
} from '../utils/agentCalls.js';

const LEAD = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const MARKETS = ['kerala', 'bangalore', 'chennai'];
// 10:00 IST = 04:30 UTC; 21:30 IST = 16:00 UTC; 08:59 IST = 03:29 UTC
const AT_10 = new Date('2026-12-18T04:30:00Z');
const AT_2130 = new Date('2026-12-18T16:00:00Z');
const AT_0859 = new Date('2026-12-18T03:29:00Z');
const on = (over = {}) => mergeSettings({ callsEnabled: { bangalore: true }, ...over });

test('calls start OFF in every market: 09:00-21:00 Indian time, 3 attempts; marketing mode off with no offer', () => {
  const s = mergeSettings();
  for (const m of MARKETS) {
    assert.equal(s.callsEnabled[m], false);
    assert.deepEqual(s.callingHours[m], { start: '09:00', end: '21:00' });
    assert.equal(s.maxCallAttempts[m], 3);
  }
  assert.equal(s.marketingMode, 'off');
  assert.deepEqual(s.marketingOfferPresets, []);
  // the step 2 follow-up limit is untouched
  assert.equal(s.followUp.maxCallAttempts, 2);
});

test('the call settings are checked: bool switch, HH:MM times, 1 to 6 attempts; one bad value refuses the patch', () => {
  const ok = validatePatch({ callsEnabled: { chennai: true }, callingHours: { chennai: { start: '10:30', end: '19:00' } }, maxCallAttempts: { chennai: 6 } });
  assert.equal(ok.ok, true, ok.errors.join(' '));
  assert.deepEqual(ok.changes, { 'callsEnabled.chennai': true, 'callingHours.chennai.start': '10:30', 'callingHours.chennai.end': '19:00', 'maxCallAttempts.chennai': 6 });
  for (const bad of [
    { callsEnabled: { chennai: 'yes' } },
    { callsEnabled: { mysore: true } },
    { callingHours: { chennai: { start: '9:00' } } },
    { callingHours: { chennai: { start: '24:00' } } },
    { callingHours: { chennai: { start: '10:60' } } },
    { callingHours: { chennai: '10:00' } },
    { callingHours: { chennai: { middle: '10:00' } } },
    { maxCallAttempts: { chennai: 0 } },
    { maxCallAttempts: { chennai: 7 } },
    { maxCallAttempts: { chennai: 2.5 } },
  ]) {
    assert.equal(validatePatch(bad).ok, false, JSON.stringify(bad));
  }
});

test('after a patch the calling hours must start before they end', () => {
  const s = mergeSettings();
  assert.deepEqual(callingHoursProblems(s, MARKETS), []);
  const late = applyChanges(s, { 'callingHours.kerala.start': '21:00' });
  assert.equal(callingHoursProblems(late, MARKETS).length, 1);
  assert.match(callingHoursProblems(late, MARKETS)[0], /callingHours\.kerala/);
  const reversed = applyChanges(s, { 'callingHours.bangalore.start': '20:00', 'callingHours.bangalore.end': '10:00' });
  assert.equal(callingHoursProblems(reversed, MARKETS).length, 1);
});

test('Indian time: the window includes the start and excludes the end', () => {
  assert.equal(istHhmm(AT_10), '10:00');
  const h = { start: '09:00', end: '21:00' };
  assert.equal(withinCallingHours(h, AT_10), true);
  assert.equal(withinCallingHours(h, AT_0859), false);
  assert.equal(withinCallingHours(h, new Date('2026-12-18T03:30:00Z')), true); // 09:00 exactly
  assert.equal(withinCallingHours(h, new Date('2026-12-18T15:30:00Z')), false); // 21:00 exactly
  assert.equal(withinCallingHours(h, AT_2130), false);
  assert.equal(withinCallingHours({ start: '21:00', end: '09:00' }, AT_10), false);
  assert.equal(withinCallingHours(null, AT_10), false);
});

test('outbound refusals, in order: stopped, switched off, no market, do-not-call, calling hours, attempts', () => {
  const base = { settings: on(), market: 'bangalore', doNotCall: false, attemptsUsed: 0, now: AT_10 };
  assert.equal(outboundRefusal(base), null);
  assert.equal(outboundRefusal({ ...base, settings: on({ stopped: { sales: true } }) }).status, 423);
  assert.equal(outboundRefusal({ ...base, settings: on({ stopped: { sales: true } }) }).code, 'AGENT_STOPPED');
  assert.equal(outboundRefusal({ ...base, settings: mergeSettings() }).code, 'CALLS_DISABLED');
  assert.equal(outboundRefusal({ ...base, market: 'chennai' }).code, 'CALLS_DISABLED');
  assert.equal(outboundRefusal({ ...base, market: '' }).code, 'CALLS_DISABLED');
  assert.equal(outboundRefusal({ ...base, doNotCall: true }).code, 'DO_NOT_CALL');
  assert.equal(outboundRefusal({ ...base, now: AT_2130 }).code, 'OUTSIDE_CALLING_HOURS');
  assert.equal(outboundRefusal({ ...base, attemptsUsed: 2 }), null);
  assert.equal(outboundRefusal({ ...base, attemptsUsed: 3 }).code, 'MAX_ATTEMPTS');
  assert.equal(outboundRefusal({ ...base, attemptsUsed: 3, settings: on({ maxCallAttempts: { bangalore: 4 } }) }), null);
  // do-not-call beats the clock; the clock beats the attempts
  assert.equal(outboundRefusal({ ...base, doNotCall: true, now: AT_2130, attemptsUsed: 9 }).code, 'DO_NOT_CALL');
  assert.equal(outboundRefusal({ ...base, now: AT_2130, attemptsUsed: 9 }).code, 'OUTSIDE_CALLING_HOURS');
});

test('a call record: the required fields, lists of values, no phone number in the summary, defaults', () => {
  const ok = validateCallInput({ leadId: LEAD, direction: 'outbound', provider: 'sample-provider', providerCallId: ' call-sample-1 ', summary: 'Asked about 2027-04-10 in 560034.', language: 'EN' });
  assert.equal(ok.ok, true, ok.errors.join(' '));
  assert.deepEqual(ok.value, {
    leadId: LEAD, direction: 'outbound', provider: 'sample-provider', providerCallId: 'call-sample-1', status: 'queued', startedAt: null, endedAt: null,
    durationSec: null, language: 'en', recordingConsent: null, summary: 'Asked about 2027-04-10 in 560034.', outcome: null, transcriptRef: '',
  });
  for (const bad of [
    { direction: 'outbound', provider: 'p', providerCallId: 'c' },
    { leadId: LEAD, direction: 'sideways', provider: 'p', providerCallId: 'c' },
    { leadId: LEAD, direction: 'inbound', providerCallId: 'c' },
    { leadId: LEAD, direction: 'inbound', provider: 'p' },
    { leadId: LEAD, direction: 'inbound', provider: 'p', providerCallId: 'c', status: 'lost' },
    { leadId: LEAD, direction: 'inbound', provider: 'p', providerCallId: 'c', outcome: 'happy' },
    { leadId: LEAD, direction: 'inbound', provider: 'p', providerCallId: 'c', recordingConsent: 'yes' },
    { leadId: LEAD, direction: 'inbound', provider: 'p', providerCallId: 'c', durationSec: -1 },
    { leadId: LEAD, direction: 'inbound', provider: 'p', providerCallId: 'c', language: 'fr' },
    { leadId: LEAD, direction: 'inbound', provider: 'p', providerCallId: 'c', summary: 'x'.repeat(1001) },
    { leadId: LEAD, direction: 'inbound', provider: 'p', providerCallId: 'c', summary: 'Call me on 98765 43210 please' },
    { leadId: LEAD, direction: 'inbound', provider: 'p', providerCallId: 'c', transcriptRef: 'r'.repeat(301) },
    { leadId: LEAD, direction: 'inbound', provider: 'p', providerCallId: 'c', startedAt: '2026-12-18T10:00:00Z', endedAt: '2026-12-18T09:00:00Z' },
  ]) {
    assert.equal(validateCallInput(bad).ok, false, JSON.stringify(bad));
  }
});

test('a call update takes only the listed fields; status moves forward only', () => {
  assert.deepEqual(validateCallPatch({ status: 'completed', outcome: 'opted_out', durationSec: 42 }).value, { status: 'completed', outcome: 'opted_out', durationSec: 42 });
  assert.equal(validateCallPatch({}).ok, false);
  assert.equal(validateCallPatch({ leadId: LEAD }).ok, false);
  assert.equal(validateCallPatch({ direction: 'inbound' }).ok, false);
  assert.equal(statusMoveAllowed('queued', 'ringing'), true);
  assert.equal(statusMoveAllowed('ringing', 'answered'), true);
  assert.equal(statusMoveAllowed('answered', 'completed'), true);
  assert.equal(statusMoveAllowed('completed', 'completed'), true);
  assert.equal(statusMoveAllowed('completed', 'ringing'), false);
  assert.equal(statusMoveAllowed('answered', 'no_answer'), false);
  assert.equal(statusMoveAllowed('no_answer', 'answered'), false);
});

test('do-not-call: a bot can only switch it on; staff need a reason; the view of a lead with no row is off', () => {
  assert.deepEqual(validateDncInput({}, 'bot').value, { value: true, reason: '', source: 'call' });
  assert.equal(validateDncInput({ source: 'chat', reason: 'asked in chat' }, 'bot').value.source, 'chat');
  assert.equal(validateDncInput({ value: false }, 'bot').ok, false);
  assert.equal(validateDncInput({ source: 'staff' }, 'bot').ok, false);
  assert.equal(validateDncInput({ value: true, reason: 'Customer asked by phone' }, 'staff').value.source, 'staff');
  assert.equal(validateDncInput({ value: false }, 'staff').ok, false);
  assert.equal(validateDncInput({ value: 'no', reason: 'sample reason' }, 'staff').ok, false);
  assert.deepEqual(toPrefView(LEAD, null), { leadId: LEAD, doNotCall: false, doNotCallAt: null, source: '', reason: '', updatedByName: '', updatedAt: null });
});

test('attempts: max and remaining by market; none for a lead without a market', () => {
  assert.deepEqual(attemptsOf(mergeSettings(), 'kerala', 1), { used: 1, max: 3, remaining: 2 });
  assert.deepEqual(attemptsOf(mergeSettings(), 'kerala', 5), { used: 5, max: 3, remaining: 0 });
  assert.deepEqual(attemptsOf(mergeSettings(), '', 1), { used: 1, max: null, remaining: null });
});

test('the agent config reports calls: off while stopped, none for a lead without a market', () => {
  const s = on({ callingHours: { bangalore: { start: '10:00' } }, maxCallAttempts: { bangalore: 5 } });
  const c = botConfigOf(s, 'bangalore');
  assert.deepEqual([c.callsEnabled, c.callingHours, c.maxCallAttempts], [true, { start: '10:00', end: '21:00' }, 5]);
  assert.equal(botConfigOf(applyChanges(s, { 'stopped.sales': true }), 'bangalore').callsEnabled, false);
  assert.equal(botConfigOf(on({ callsEnabled: { kerala: true, bangalore: true, chennai: true } }), 'unknown').callsEnabled, false);
  assert.equal(botConfigOf(s, 'unknown').callingHours, null);
});

test('the staff list query: bad values ignored, counts follow market, dates and lead only', () => {
  const q = parseCallQuery({ market: 'chennai', status: 'busy', outcome: 'none', direction: 'outbound', from: '2026-12-01', to: '2026-12-18', leadId: LEAD, limit: '999' });
  assert.equal(q.filter.status, 'busy');
  assert.equal(q.filter.outcome, null);
  assert.equal(q.limit, 200);
  assert.deepEqual(Object.keys(q.countFilter).sort(), ['createdAt', 'leadId', 'market']);
  const bad = parseCallQuery({ market: 'mysore', status: 'x', from: 'yesterday' });
  assert.deepEqual(bad.filter, {});
  assert.equal(bad.limit, 50);
});

test('the new bot scopes exist and are accepted', () => {
  for (const s of ['calls:write', 'calls:read', 'marketing:write']) assert.ok(BOT_SCOPES.includes(s));
  assert.equal(validateScopes(['calls:write', 'calls:read', 'marketing:write']).ok, true);
});
