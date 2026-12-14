// The agent settings rules: defaults, what a change may be, the diff, and the admin stop: node --test tests/agentSettings.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_AGENT_SETTINGS,
  applyChanges,
  cleanReason,
  diffChanges,
  effectiveMode,
  mergeSettings,
  validatePatch,
  windowDaysFor,
} from '../utils/agentSettings.js';

test('the defaults are the plan\'s: 120 days, 3-day quote, 10-minute lock, and everything manual', () => {
  const s = mergeSettings();
  assert.equal(s.bookingWindowDays.bangalore, 120);
  assert.equal(s.bookingWindowDays.chennai, 120);
  assert.equal(s.quoteValidityDays, 3);
  assert.equal(s.lockMinutes, 10);
  for (const fn of ['marketing', 'sales']) for (const m of ['kerala', 'bangalore', 'chennai']) assert.equal(s.modes[fn][m], 'manual');
  assert.deepEqual(s.stopped, { marketing: false, sales: false });
});

test('stored values win over the defaults, a missing one falls back, an unknown one is ignored', () => {
  const s = mergeSettings({ bookingWindowDays: { bangalore: 90 }, junk: 1, lockMinutes: 15 });
  assert.equal(s.bookingWindowDays.bangalore, 90);
  assert.equal(s.bookingWindowDays.chennai, 120);
  assert.equal(s.lockMinutes, 15);
  assert.equal(s.junk, undefined);
  assert.equal(DEFAULT_AGENT_SETTINGS.bookingWindowDays.bangalore, 120); // the defaults are never changed
});

test('a valid patch becomes flat changes; numbers typed as text are accepted', () => {
  const r = validatePatch({ bookingWindowDays: { bangalore: '117' }, quoteValidityDays: 5, modes: { sales: { chennai: 'hybrid' } } });
  assert.equal(r.ok, true);
  assert.deepEqual(r.changes, { 'bookingWindowDays.bangalore': 117, quoteValidityDays: 5, 'modes.sales.chennai': 'hybrid' });
});

test('out-of-range, fractional, unknown and wrongly typed settings are refused, and one bad value refuses the whole patch', () => {
  for (const patch of [
    { bookingWindowDays: { bangalore: 10 } },
    { bookingWindowDays: { bangalore: 366 } },
    { bookingWindowDays: { bangalore: 120.5 } },
    { bookingWindowDays: { mumbai: 120 } },
    { lockMinutes: 2 },
    { quoteValidityDays: 'many' },
    { modes: { sales: { chennai: 'turbo' } } },
    { modes: { finance: { chennai: 'manual' } } },
    { stopped: { sales: 'yes' } },
    { secretSetting: 1 },
    {},
  ]) {
    const r = validatePatch(patch);
    assert.equal(r.ok, false, JSON.stringify(patch));
    assert.ok(r.errors.length > 0);
  }
  const mixed = validatePatch({ lockMinutes: 12, bookingWindowDays: { bangalore: 5 } });
  assert.equal(mixed.ok, false);
});

test('the diff lists only what really changes, with the old and new value', () => {
  const current = mergeSettings();
  const { changes } = validatePatch({ bookingWindowDays: { bangalore: 120, chennai: 100 }, lockMinutes: 10 });
  assert.deepEqual(diffChanges(current, changes), [{ field: 'bookingWindowDays.chennai', from: 120, to: 100 }]);
});

test('applying changes never touches the object it was given', () => {
  const current = mergeSettings();
  const next = applyChanges(current, { 'bookingWindowDays.bangalore': 117, 'modes.sales.bangalore': 'hybrid' });
  assert.equal(next.bookingWindowDays.bangalore, 117);
  assert.equal(next.modes.sales.bangalore, 'hybrid');
  assert.equal(current.bookingWindowDays.bangalore, 120);
  assert.equal(current.modes.sales.bangalore, 'manual');
  assert.equal(windowDaysFor(next, 'bangalore'), 117);
});

test('the admin stop makes a function manual in every market until it is resumed', () => {
  let s = applyChanges(mergeSettings(), { 'modes.sales.bangalore': 'automatic', 'modes.marketing.bangalore': 'hybrid' });
  assert.equal(effectiveMode(s, 'sales', 'bangalore'), 'automatic');
  s = applyChanges(s, { 'stopped.sales': true });
  assert.equal(effectiveMode(s, 'sales', 'bangalore'), 'manual');
  assert.equal(effectiveMode(s, 'marketing', 'bangalore'), 'hybrid'); // marketing is not stopped
  s = applyChanges(s, { 'stopped.sales': false });
  assert.equal(effectiveMode(s, 'sales', 'bangalore'), 'automatic');
});

test('an unknown function or market is manual, never automatic', () => {
  const s = applyChanges(mergeSettings(), { 'modes.sales.bangalore': 'automatic' });
  assert.equal(effectiveMode(s, 'sales', 'mumbai'), 'manual');
  assert.equal(effectiveMode(s, 'finance', 'bangalore'), 'manual');
  assert.equal(effectiveMode(null, 'sales', 'bangalore'), 'manual');
});

test('a reason is trimmed and limited', () => {
  assert.equal(cleanReason('  management asked  '), 'management asked');
  assert.equal(cleanReason(undefined), '');
  assert.equal(cleanReason('x'.repeat(500)).length, 300);
});
