// The quote engine rules (no database, no clock): node --test tests/agentQuotes.test.js
// Every id, name, pincode and price below is SAMPLE data (made-up numbers; the real prices live only in the CRM's packages).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HANDOVER_OF,
  effectiveStatus,
  noQuoteSummary,
  parseQuoteQuery,
  priceFor,
  quoteDecision,
  quoteRefusal,
  statusCondition,
  toQuoteView,
  validUntilOf,
  validateQuoteInput,
} from '../utils/agentQuotes.js';
import { mergeSettings } from '../utils/agentSettings.js';
import { HANDOVER_REASONS } from '../utils/agentHandovers.js';

const LEAD = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const PKG = 'cccccccccccccccccccccccc';
const D1 = 'd00000000000000000000001';
const D2 = 'd00000000000000000000002';
const R1 = 'e00000000000000000000001';
const SAMPLE_PKG = { name: 'Sample Package', price: 11111, districtPrices: [{ district: D1, price: 22222 }, { district: D2, price: 0 }], regionPrices: [{ region: R1, price: 33333 }] };

test('a valid quote request; the package by id or by name; the venue pincode and a real date are required', () => {
  const r = validateQuoteInput({ leadId: LEAD, packageId: PKG, eventDate: '2027-06-01', venue: { pincode: '560991', city: ' Sample City ' }, market: 'Bangalore' });
  assert.equal(r.ok, true, r.errors.join(' '));
  assert.deepEqual(r.value, { leadId: LEAD, packageId: PKG, packageName: '', eventDate: '2027-06-01', venue: { pincode: '560991', city: 'Sample City' }, market: 'bangalore', customPackage: false, note: '' });
  assert.equal(validateQuoteInput({ leadId: LEAD, packageName: 'Sample Package', eventDate: '2027-06-01', venue: { pincode: '560991' } }).ok, true);
  for (const bad of [
    { packageId: PKG, eventDate: '2027-06-01', venue: { pincode: '560991' } },
    { leadId: LEAD, eventDate: '2027-06-01', venue: { pincode: '560991' } },
    { leadId: LEAD, packageId: 'x', eventDate: '2027-06-01', venue: { pincode: '560991' } },
    { leadId: LEAD, packageId: PKG, eventDate: '2027-02-30', venue: { pincode: '560991' } },
    { leadId: LEAD, packageId: PKG, eventDate: '01-06-2027', venue: { pincode: '560991' } },
    { leadId: LEAD, packageId: PKG, eventDate: '2027-06-01', venue: { pincode: '56099' } },
    { leadId: LEAD, packageId: PKG, eventDate: '2027-06-01' },
    { leadId: LEAD, packageId: PKG, eventDate: '2027-06-01', venue: { pincode: '560991' }, market: 'mysore' },
    { leadId: LEAD, packageId: PKG, eventDate: '2027-06-01', venue: { pincode: '560991' }, customPackage: 'yes' },
  ]) assert.equal(validateQuoteInput(bad).ok, false, JSON.stringify(bad));
});

test('the price is the CRM district price, else the region price, and NEVER the base price; zero counts as no price', () => {
  assert.deepEqual(priceFor(SAMPLE_PKG, { districtId: D1, regionId: R1 }), { ok: true, amount: 22222, source: 'district' });
  assert.deepEqual(priceFor(SAMPLE_PKG, { districtId: 'd00000000000000000000009', regionId: R1 }), { ok: true, amount: 33333, source: 'region' });
  assert.deepEqual(priceFor(SAMPLE_PKG, { districtId: D2, regionId: null }), { ok: false }); // a 0 price is not a price
  assert.deepEqual(priceFor(SAMPLE_PKG, { districtId: 'd00000000000000000000009' }), { ok: false }); // the base 11111 is never used
  assert.deepEqual(priceFor(SAMPLE_PKG, {}), { ok: false });
  assert.deepEqual(priceFor({ name: 'x', price: 5 }, { districtId: D1 }), { ok: false });
  // populated rows work too
  assert.equal(priceFor({ districtPrices: [{ district: { _id: D1, name: 'Sample' }, price: 4 }] }, { districtId: D1 }).amount, 4);
});

test('quotes are refused unless switched on for the market; then manual mode and a person taking over refuse; stopped is 423', () => {
  const off = mergeSettings();
  const on = mergeSettings({ quotesEnabled: { bangalore: true } });
  assert.equal(quoteRefusal({ settings: off, market: 'bangalore', mode: 'hybrid' }).code, 'QUOTES_DISABLED');
  assert.equal(quoteRefusal({ settings: on, market: 'chennai', mode: 'hybrid' }).code, 'QUOTES_DISABLED');
  assert.equal(quoteRefusal({ settings: on, market: '', mode: 'hybrid' }).code, 'QUOTES_DISABLED');
  assert.equal(quoteRefusal({ settings: on, market: 'bangalore', mode: 'manual' }).code, 'AGENT_MODE_MANUAL');
  assert.equal(quoteRefusal({ settings: on, market: 'bangalore', mode: 'hybrid', handoverStatus: 'assigned' }).code, 'BOT_PAUSED');
  assert.equal(quoteRefusal({ settings: on, market: 'bangalore', mode: 'hybrid', handoverStatus: 'waiting' }), null);
  assert.equal(quoteRefusal({ settings: on, market: 'bangalore', mode: 'automatic' }), null);
  const stopped = mergeSettings({ quotesEnabled: { bangalore: true }, stopped: { sales: true } });
  assert.deepEqual([quoteRefusal({ settings: stopped, market: 'bangalore', mode: 'manual' }).status, quoteRefusal({ settings: stopped, market: 'bangalore', mode: 'manual' }).code], [423, 'AGENT_STOPPED']);
});

test('the decision: outside the area first, then a custom or unlisted package, then the window, then a missing price', () => {
  const base = { today: '2026-12-15', eventDate: '2027-06-01', windowDays: 120, area: { market: 'bangalore' }, packageAllowed: true, price: { ok: true, amount: 1 } };
  assert.deepEqual(quoteDecision(base), { issue: true, daysAhead: 168 });
  assert.equal(quoteDecision({ ...base, area: null, eventDate: '2026-12-20' }).reason, 'outside_area');
  assert.equal(quoteDecision({ ...base, customPackage: true }).reason, 'custom_package');
  assert.equal(quoteDecision({ ...base, packageAllowed: false }).reason, 'custom_package');
  const near = quoteDecision({ ...base, eventDate: '2027-04-13' }); // 119 days
  assert.deepEqual([near.issue, near.reason, near.handoverReason, near.daysAhead], [false, 'short_notice', 'short_notice', 119]);
  assert.equal(quoteDecision({ ...base, eventDate: '2027-04-14' }).issue, true); // exactly 120 days: at the window is allowed
  const nearNoPrice = quoteDecision({ ...base, eventDate: '2027-04-13', price: { ok: false } });
  assert.equal(nearNoPrice.reason, 'short_notice'); // inside the window: sales quotes it anyway
  assert.deepEqual(quoteDecision({ ...base, price: { ok: false } }), { issue: false, reason: 'no_price', handoverReason: 'no_price', daysAhead: 168 });
  for (const r of Object.values(HANDOVER_OF)) assert.ok(HANDOVER_REASONS.includes(r), r);
});

test('the handover note of a refused quote never holds a price', () => {
  for (const reason of ['outside_area', 'custom_package', 'short_notice', 'no_price']) {
    const s = noQuoteSummary({ reason, packageName: 'Sample Package', eventDate: '2027-06-01', daysAhead: 168, windowDays: 120, market: 'bangalore', pincode: '560991', city: 'Sample City' });
    assert.match(s, /Sample Package/);
    assert.match(s, /560991/);
    assert.doesNotMatch(s, /₹|INR|\bRs\b/);
    assert.doesNotMatch(s, /\b\d{1,3},\d{3}\b|\b\d{5}\b/); // no amount (the only long number is the 6-digit pincode)
  }
});

test('valid for the validity days from the moment it is made; expired on read once past validUntil (live statuses only)', () => {
  const made = new Date('2026-12-15T10:00:00Z');
  const until = validUntilOf(made, 3);
  assert.equal(until.toISOString(), '2026-12-18T10:00:00.000Z');
  const q = { status: 'draft', validUntil: until };
  assert.equal(effectiveStatus(q, new Date('2026-12-18T09:59:59Z')), 'draft');
  assert.equal(effectiveStatus(q, new Date('2026-12-18T10:00:01Z')), 'expired');
  assert.equal(effectiveStatus({ ...q, status: 'sent' }, new Date('2027-01-01')), 'expired');
  assert.equal(effectiveStatus({ ...q, status: 'superseded' }, new Date('2027-01-01')), 'superseded');
  assert.equal(effectiveStatus({ ...q, status: 'accepted' }, new Date('2027-01-01')), 'accepted');
});

test('the list filter agrees with the effective status; bad filters are ignored', () => {
  const now = new Date('2026-12-15T10:00:00Z');
  assert.deepEqual(statusCondition('draft', now), { status: 'draft', validUntil: { $gte: now } });
  assert.deepEqual(statusCondition('expired', now), { $or: [{ status: 'expired' }, { status: { $in: ['draft', 'sent'] }, validUntil: { $lt: now } }] });
  assert.deepEqual(statusCondition('superseded', now), { status: 'superseded' });
  const p = parseQuoteQuery({ status: 'sent', market: 'chennai', leadId: LEAD, limit: '999', before: 'bad' }, now);
  assert.deepEqual(p.filter, { $and: [{ status: 'sent', validUntil: { $gte: now } }, { market: 'chennai' }, { leadId: LEAD }] });
  assert.equal(p.limit, 200);
  const none = parseQuoteQuery({ status: 'weird', market: 'mysore', leadId: 'x' }, now);
  assert.deepEqual([none.filter, none.limit], [{}, 50]);
});

test('the view: effective status, bookable only while alive and made at or beyond the window, and what the router takes', () => {
  const now = new Date('2026-12-16T10:00:00Z');
  const row = {
    _id: PKG, leadId: { _id: LEAD, name: 'Sample Meera', status: 'Contacted' }, market: 'bangalore', packageId: PKG, packageName: 'Sample Package', eventDate: '2027-06-01',
    venue: { city: 'Sample City', pincode: '560991', district: 'Sample District', region: 'Sample Region', zone: 'Sample District' }, priceSource: 'district',
    lineItems: [{ kind: 'package', label: 'Sample Package', amount: 22222 }], total: 22222, advance: 5555, currency: 'INR', status: 'draft',
    validityDays: 3, validUntil: new Date('2026-12-18T10:00:00Z'), windowAtQuote: 168, windowDays: 120, createdBy: { type: 'bot', id: 'b1', name: 'Sample bot' },
    createdAt: new Date('2026-12-15T10:00:00Z'), updatedAt: new Date('2026-12-15T10:00:00Z'),
  };
  const v = toQuoteView(row, now);
  assert.equal(v.status, 'draft');
  assert.equal(v.bookable, true);
  assert.deepEqual(v.lead, { id: LEAD, name: 'Sample Meera', status: 'Contacted' });
  assert.deepEqual(v.routeQuote, { issuedAt: '2026-12-15T10:00:00.000Z', forDate: '2027-06-01' });
  assert.equal(v.validUntil, '2026-12-18T10:00:00.000Z');
  assert.equal(v.currency, 'INR');
  const later = toQuoteView(row, new Date('2026-12-19T00:00:00Z'));
  assert.deepEqual([later.status, later.storedStatus, later.bookable], ['expired', 'draft', false]);
  assert.equal(toQuoteView({ ...row, status: 'superseded' }, now).bookable, false);
  assert.equal(toQuoteView({ ...row, leadId: LEAD }, now).lead, null);
});
