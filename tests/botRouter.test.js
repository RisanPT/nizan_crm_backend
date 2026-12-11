// The router decision (pure, no database): node --test tests/botRouter.test.js
// R01-R28 of plans/router-spec-ads-number.md section 14. Today is a fixed input (2026-12-11), never the clock. All pincodes here are SAMPLES.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_AGENT_SETTINGS, mergeSettings } from '../utils/agentSettings.js';
import { decideRoute, marketOfCity, returningRule, validateRouteInput } from '../utils/botRouter.js';

const TODAY = '2026-12-11';
const settings = (over = {}) => mergeSettings(over);
const BLR = { market: 'bangalore' }; // what the ServiceArea lookup gives for the sample pincode 560034
const CHN = { market: 'chennai' };
const KER = { market: 'kerala' };

const decide = (body, { area = null, st = settings(), today = TODAY, leadStatus = 'New' } = {}) => {
  const v = validateRouteInput({ phone: '9000000001', ...body });
  assert.equal(v.ok, true, v.errors?.join());
  return decideRoute({ today, leadStatus, input: v.value, settings: st, area });
};

test('R01 exactly at the window: ai', () => {
  const r = decide({ market: 'bangalore', pincode: '560034', eventDate: '2027-04-10' }, { area: BLR });
  assert.deepEqual([r.route, r.reason, r.daysAhead, r.windowDays, r.handoverReason], ['ai', 'inside_ai_window', 120, 120, null]);
});

test('R02 one day short: sales, short_notice, handover short_notice', () => {
  const r = decide({ market: 'bangalore', pincode: '560034', eventDate: '2027-04-09' }, { area: BLR });
  assert.deepEqual([r.route, r.reason, r.daysAhead, r.handoverReason], ['sales', 'short_notice', 119, 'short_notice']);
});

test('R03 Chennai far date: ai', () => {
  assert.equal(decide({ market: 'chennai', pincode: '600020', eventDate: '2027-09-01' }, { area: CHN }).route, 'ai');
});

test('R04 Chennai near date: sales, 65 days', () => {
  const r = decide({ market: 'chennai', pincode: '600020', eventDate: '2027-02-14' }, { area: CHN });
  assert.deepEqual([r.route, r.reason, r.daysAhead, r.market], ['sales', 'short_notice', 65, 'chennai']);
});

test('R05 missing date: ask_date', () => {
  const r = decide({ market: 'bangalore', pincode: '560034' }, { area: BLR });
  assert.deepEqual([r.route, r.reason], ['ask_date', 'missing_date']);
});

test('R06 missing location and date: ask_location', () => {
  assert.deepEqual(Object.values((({ route, reason }) => ({ route, reason }))(decide({}))), ['ask_location', 'missing_location']);
});

test('R07 missing location, far date: ask_location', () => {
  assert.equal(decide({ eventDate: '2027-09-01' }).route, 'ask_location');
});

test('R08 missing location, near date: sales short_notice (sales collects the rest)', () => {
  const r = decide({ eventDate: '2027-02-14' });
  assert.deepEqual([r.route, r.reason, r.handoverReason], ['sales', 'short_notice', 'short_notice']);
  assert.ok(r.notes.includes('location_missing_short_notice'));
});

test('R09 unknown valid pincode: outside_area, handover outside_area, windowDays null', () => {
  const r = decide({ pincode: '500001', eventDate: '2027-08-01' }, { area: null });
  assert.deepEqual([r.route, r.reason, r.handoverReason, r.windowDays], ['outside_area', 'outside_area', 'outside_area', null]);
});

test('R10 unknown pincode and a near date: outside_area, not short_notice', () => {
  const r = decide({ pincode: '500001', eventDate: '2027-01-05' }, { area: null });
  assert.deepEqual([r.route, r.reason, r.daysAhead], ['outside_area', 'outside_area', 25]);
});

test('R11 malformed pincode: treated as missing, ask_location', () => {
  assert.equal(decide({ pincode: '56034', eventDate: '2027-09-01' }).route, 'ask_location');
  assert.equal(decide({ pincode: '999999' }).route, 'ask_location');
  assert.equal(validateRouteInput({ phone: '9000000001', pincode: '56034' }).ok, true); // not an error
});

test('R12 the pincode beats the stated city, with a note', () => {
  const r = decide({ market: 'chennai', pincode: '560034', eventDate: '2027-09-01' }, { area: BLR });
  assert.deepEqual([r.market, r.route, r.windowDays], ['bangalore', 'ai', 120]);
  assert.ok(r.notes.includes('pincode_overrode_city'));
});

test('R13 another city, no pincode: outside_area', () => {
  const r = decide({ city: 'Hyderabad', eventDate: '2027-09-01' });
  assert.deepEqual([r.route, r.handoverReason], ['outside_area', 'outside_area']);
  assert.equal(marketOfCity('Bengaluru'), 'bangalore');
  assert.equal(marketOfCity('Madras'), 'chennai');
  assert.equal(marketOfCity(''), '');
});

test('R14 Kerala: sales, kerala_team, handover other', () => {
  const r = decide({ market: 'kerala', pincode: '682001', eventDate: '2027-09-01' }, { area: KER });
  assert.deepEqual([r.route, r.reason, r.handoverReason], ['sales', 'kerala_team', 'other']);
  assert.equal(decide({ market: 'kerala' }).reason, 'kerala_team');
});

const quote = (over = {}) => ({ issuedAt: '2026-12-09T10:15:00+05:30', forDate: '2027-04-08', changed: false, ...over });

test('R15 a valid quote made while the date was far enough: ai_on_existing_quote', () => {
  const r = decide({ market: 'bangalore', pincode: '560034', eventDate: '2027-04-08', existingQuote: quote() }, { area: BLR });
  assert.deepEqual([r.route, r.reason, r.daysAhead, r.handoverReason], ['ai_on_existing_quote', 'quote_made_inside_window', 118, null]);
});

test('R16 the same quote, expired: sales', () => {
  const r = decide({ market: 'bangalore', pincode: '560034', eventDate: '2027-04-08', existingQuote: quote() }, { area: BLR, today: '2026-12-13' });
  assert.deepEqual([r.route, r.reason], ['sales', 'short_notice_quote_expired_or_changed']);
});

test('R17 the same quote, changed: sales', () => {
  const r = decide({ market: 'bangalore', pincode: '560034', eventDate: '2027-04-08', existingQuote: quote({ changed: true }) }, { area: BLR });
  assert.deepEqual([r.route, r.reason], ['sales', 'short_notice_quote_expired_or_changed']);
});

test('R18 a quote for another date: sales', () => {
  const r = decide({ market: 'bangalore', pincode: '560034', eventDate: '2027-04-08', existingQuote: quote({ forDate: '2027-04-09' }) }, { area: BLR });
  assert.deepEqual([r.route, r.reason], ['sales', 'short_notice_quote_expired_or_changed']);
});

test('R19 a quote made already inside the window: sales', () => {
  const r = decide({ market: 'bangalore', pincode: '560034', eventDate: '2027-03-20', existingQuote: quote({ forDate: '2027-03-20' }) }, { area: BLR });
  assert.equal(r.route, 'sales');
});

test('R20 window set to 117, date 118 days away: ai', () => {
  const r = decide({ market: 'bangalore', pincode: '560034', eventDate: '2027-04-08' }, { area: BLR, st: settings({ bookingWindowDays: { bangalore: 117 } }) });
  assert.deepEqual([r.route, r.windowDays], ['ai', 117]);
});

test('R21 window raised to 130, date 125 days away: sales short_notice (applies at the next call)', () => {
  const r = decide({ market: 'bangalore', pincode: '560034', eventDate: '2027-04-15' }, { area: BLR, st: settings({ bookingWindowDays: { bangalore: 130 } }) });
  assert.deepEqual([r.route, r.reason, r.daysAhead], ['sales', 'short_notice', 125]);
});

test('R22 a past date, first time: ask_date past_date_check', () => {
  const r = decide({ market: 'bangalore', pincode: '560034', eventDate: '2026-12-01' }, { area: BLR });
  assert.deepEqual([r.route, r.reason], ['ask_date', 'past_date_check']);
});

test('R23 a past date confirmed: sales past_date, handover short_notice', () => {
  const r = decide({ market: 'bangalore', pincode: '560034', eventDate: '2026-12-01', pastDateChecked: true }, { area: BLR });
  assert.deepEqual([r.route, r.reason, r.handoverReason], ['sales', 'past_date', 'short_notice']);
});

test('R24 an unreal calendar date is refused by the API check; an empty one is missing', () => {
  const bad = validateRouteInput({ phone: '9000000001', eventDate: '2027-02-31' });
  assert.equal(bad.ok, false);
  assert.match(bad.errors[0], /eventDate/);
  assert.equal(decide({ market: 'bangalore', pincode: '560034', eventDate: '' }, { area: BLR }).route, 'ask_date');
  // the pure function, handed one anyway, treats it as missing (bookingRoute does)
  const r = decideRoute({ today: TODAY, input: { ...validateRouteInput({ phone: '9000000001', market: 'bangalore' }).value, eventDate: '2027-02-31' }, settings: settings() });
  assert.equal(r.route, 'ask_date');
});

test('R25 asked for a person: sales, handover asked_for_person', () => {
  const r = decide({ market: 'bangalore', pincode: '560034', eventDate: '2027-09-01', flags: ['asked_for_person'] }, { area: BLR });
  assert.deepEqual([r.route, r.reason, r.handoverReason], ['sales', 'asked_for_person', 'asked_for_person']);
});

test('R26 a complaint: sales, handover complaint (and a complaint beats asked_for_person)', () => {
  const r = decide({ flags: ['asked_for_person', 'complaint'] });
  assert.deepEqual([r.route, r.reason, r.handoverReason], ['sales', 'complaint', 'complaint']);
});

test('R27 flags beat location and date', () => {
  const r = decide({ pincode: '500001', eventDate: '2027-01-05', flags: ['complaint'] }, { area: null });
  assert.deepEqual([r.route, r.reason], ['sales', 'complaint']);
});

test('R28 settings unreadable: sales settings_unavailable, handover other', () => {
  const v = validateRouteInput({ phone: '9000000001', market: 'bangalore', pincode: '560034', eventDate: '2027-09-01' });
  const r = decideRoute({ today: TODAY, input: v.value, settings: null, area: BLR });
  assert.deepEqual([r.route, r.reason, r.handoverReason, r.windowDays], ['sales', 'settings_unavailable', 'other', null]);
});

// ── beyond R01-R28 ────────────────────────────────────────────────────────────────────────────────────────────────

test('same input, same output: the function has no clock of its own', () => {
  const body = { market: 'bangalore', pincode: '560034', eventDate: '2027-04-09' };
  assert.deepEqual(decide(body, { area: BLR }), decide(body, { area: BLR }));
  // only `today` moves the answer
  assert.equal(decide({ ...body, eventDate: '2027-04-10' }, { area: BLR, today: '2026-12-12' }).route, 'sales');
});

test('a Converted customer who writes again goes to sales (returning_converted), only for an inbound message', () => {
  const r = decide({ market: 'bangalore', pincode: '560034', eventDate: '2027-09-01' }, { area: BLR, leadStatus: 'Converted' });
  assert.deepEqual([r.route, r.reason, r.handoverReason, r.windowDays, r.returning], ['sales', 'returning_converted', 'returning_lead', null, 'converted']);
  const again = decide({ market: 'bangalore', pincode: '560034', eventDate: '2027-09-01', trigger: 'recheck' }, { area: BLR, leadStatus: 'Converted' });
  assert.equal(again.route, 'ai');
  assert.equal(again.returning, null);
});

test('a complaint from a Converted customer still goes first as a complaint, and the returning rule is still reported', () => {
  const r = decide({ flags: ['complaint'] }, { leadStatus: 'Converted' });
  assert.deepEqual([r.reason, r.returning], ['complaint', 'converted']);
});

test('the reopen rule: only an inbound message reopens Lost; Pending Lost Approval and Converted are never reopened', () => {
  assert.equal(returningRule('Lost', 'inbound_message'), 'reopen');
  assert.equal(returningRule('Lost', 'recheck'), null);
  assert.equal(returningRule('Pending Lost Approval', 'inbound_message'), 'pending_lost');
  assert.equal(returningRule('Converted', 'inbound_message'), 'converted');
  for (const s of ['New', 'Contacted', 'Qualified', 'Follow-up']) assert.equal(returningRule(s, 'inbound_message'), null);
});

test('a reopened lead keeps the normal window rule (near date goes to sales)', () => {
  const r = decide({ market: 'bangalore', pincode: '560034', eventDate: '2027-03-11' }, { area: BLR, leadStatus: 'Lost' });
  assert.deepEqual([r.route, r.returning, r.daysAhead], ['sales', 'reopen', 90]);
});

test('an unknown pincode with a stated Bangalore city is outside_area (the pincode lookup comes first)', () => {
  assert.equal(decide({ market: 'bangalore', pincode: '500001', eventDate: '2027-09-01' }, { area: null }).route, 'outside_area');
});

test('a stated city and no pincode: Bangalore or Chennai continue (the pincode is asked later)', () => {
  const r = decide({ city: 'Bengaluru', eventDate: '2027-09-01' });
  assert.deepEqual([r.route, r.market], ['ai', 'bangalore']);
});

test('validation: a body without a lead or phone, unknown market, language, flag or trigger is refused with the reasons', () => {
  assert.equal(validateRouteInput({}).ok, false);
  const bad = validateRouteInput({ phone: '12', market: 'mars', language: 'fr', flags: ['angry'], trigger: 'always', existingQuote: { issuedAt: 'yesterday', forDate: '2027-04-08' } });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.length >= 6, bad.errors.join('|'));
  const ok = validateRouteInput({ leadId: '64b000000000000000000001', language: 'EN', existingQuote: { issuedAt: '2026-12-09T10:15:00+05:30', forDate: '2027-04-08' } });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.language, 'en');
  assert.equal(ok.value.trigger, 'inbound_message');
});

test('the default settings are untouched by the router', () => {
  decide({ market: 'bangalore', pincode: '560034', eventDate: '2027-04-09' }, { area: BLR });
  assert.equal(DEFAULT_AGENT_SETTINGS.bookingWindowDays.bangalore, 120);
});
