// Campaign targeting — place, culture and season (utils/campaignTargeting.js) and a booking's culture (utils/bookingCulture.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CULTURES,
  MAX_TARGET_PINCODES,
  SEASON_KEYS,
  cleanTargeting,
  demandSuggestions,
  placeOfBooking,
  placeOfLead,
  suggestionWindow,
  targetReport,
  targetView,
  yearEarlier,
} from '../utils/campaignTargeting.js';
import { cultureKey, cultureOfBooking, inferCulture } from '../utils/bookingCulture.js';
import { outcomeContext } from '../utils/marketingOutcomes.js';
import { cleanCampaignInput } from '../utils/marketingCampaignInput.js';

const D1 = '6b178ae4d6d7543a6125bb01'; // Kozhikode
const D2 = '6b178ae4d6d7543a6125bb02'; // Malappuram
const D3 = '6b178ae4d6d7543a6125bb03'; // Thrissur
const GST = { enabled: true, rate: 18, inclusive: true };

test("a booking's culture: the one set on it wins, an unknown word set by hand is Other, else it is read from what was booked", () => {
  assert.deepEqual(CULTURES, ['Hindu', 'Muslim', 'Christian', 'Other']);
  assert.equal(cultureKey(' muslim '), 'Muslim');
  assert.equal(cultureKey('Sikh'), '');
  assert.equal(cultureOfBooking({ culture: 'christian', service: 'Nikah package' }), 'Christian', 'the set one wins over the package name');
  assert.equal(cultureOfBooking({ culture: 'Sikh' }), 'Other');
  assert.equal(cultureOfBooking({ service: 'Bridal', bookingItems: [{ service: 'Nikah makeup' }] }), 'Muslim');
  assert.equal(cultureOfBooking({ service: 'Bridal', addons: [{ service: 'Church veil draping' }] }), 'Christian');
  assert.equal(cultureOfBooking({ service: 'Bridal HD' }), '', 'nothing says');
  assert.equal(inferCulture({ eventSlot: 'Muhurtham' }), 'Hindu');
});

test('targets of a save: only the fields sent; pincodes typed any way; cultures and seasons from the lists', () => {
  assert.deepEqual(cleanTargeting({}), { ok: true, value: {} }, 'nothing sent → nothing changes');
  const ok = cleanTargeting({
    targetDistricts: [D1, { districtId: D2 }, D1],
    targetPincodes: '673 001, 673002;673003 673004\n673001',
    targetCultures: ['christian', 'Hindu'],
    targetSeason: 'onam',
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value.targetDistricts, [{ districtId: D1 }, { districtId: D2 }], 'duplicates once');
  assert.deepEqual(ok.value.targetPincodes, ['673001', '673002', '673003', '673004'], '"673 001" is one pincode; two 6-digit groups are two');
  assert.deepEqual(ok.value.targetCultures, ['Hindu', 'Christian'], 'in the list order');
  assert.equal(ok.value.targetSeason, 'onam');

  assert.deepEqual(cleanTargeting({ targetPincodes: [], targetCultures: [], targetDistricts: [], targetSeason: '' }).value, {
    targetPincodes: [],
    targetCultures: [],
    targetDistricts: [],
    targetSeason: '',
  }, 'cleared');

  const bad = (b, field) => {
    const r = cleanTargeting(b);
    assert.equal(r.ok, false, JSON.stringify(b));
    assert.equal(r.field, field);
    return r.message;
  };
  assert.match(bad({ targetPincodes: '67300' }, 'targetPincodes'), /"67300" is not a pincode/);
  assert.match(bad({ targetPincodes: 'Calicut' }, 'targetPincodes'), /not a pincode/);
  bad({ targetPincodes: Array.from({ length: MAX_TARGET_PINCODES + 1 }, (_, i) => String(670000 + i)) }, 'targetPincodes');
  assert.match(bad({ targetCultures: ['Sikh'] }, 'targetCultures'), /Hindu, Muslim, Christian, Other/);
  bad({ targetDistricts: ['Kozhikode'] }, 'targetDistricts');
  bad({ targetSeason: 'halloween' }, 'targetSeason');
  assert.ok(SEASON_KEYS.includes('ramadan_eid') && SEASON_KEYS.includes('wedding_season'));
});

test('the campaign form passes the targets through with the rest', () => {
  const r = cleanCampaignInput({ title: 'Onam push', targetPincodes: '673 001, 673002', targetCultures: ['hindu'], targetSeason: 'onam' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.value.targetPincodes, ['673001', '673002']);
  assert.deepEqual(r.value.targetCultures, ['Hindu']);
  assert.equal(r.value.targetSeason, 'onam');
  assert.equal('targetDistricts' in r.value, false, 'not sent → left as it is');
  const bad = cleanCampaignInput({ title: 'Onam push', targetCultures: ['Sikh'] });
  assert.equal(bad.ok, false);
  assert.equal(bad.field, 'targetCultures');
});

test('what a campaign aims at, as the app shows it', () => {
  const none = targetView({});
  assert.equal(none.any, false);
  const t = targetView({ targetDistricts: [{ districtId: D1, name: 'Kozhikode' }], targetPincodes: ['673001'], targetCultures: ['Muslim'], targetSeason: 'ramadan_eid' });
  assert.deepEqual(t.districts, [{ id: D1, name: 'Kozhikode' }]);
  assert.equal(t.seasonLabel, 'Ramadan / Eid');
  assert.equal(t.any, true);
  assert.equal(targetView({ targetSeason: 'onam' }).any, true, 'a season alone is a target');
});

test("a lead's / booking's place: its own fields first, else its place snapshot", () => {
  assert.deepEqual(placeOfLead({ districtId: D1, district: 'Kozhikode', pincode: '673 001' }), { districtId: D1, district: 'Kozhikode', pincode: '673001' });
  assert.deepEqual(placeOfLead({ geo: { districtId: D2, districtName: 'Malappuram', pincode: '676505' } }), { districtId: D2, district: 'Malappuram', pincode: '676505' });
  assert.deepEqual(placeOfBooking({ venueGeo: { districtId: D3, districtName: 'Thrissur', pincode: '680001' } }), { districtId: D3, district: 'Thrissur', pincode: '680001' });
  assert.deepEqual(placeOfLead({}), { districtId: '', district: '', pincode: '' });
});

test('did it reach them: leads per target district / pincode, booked and revenue (ex-GST); outside; place not known', () => {
  const campaign = { targetDistricts: [{ districtId: D1, name: 'Kozhikode' }], targetPincodes: ['676505'] };
  const leads = [
    { _id: 'L1', districtId: D1, pincode: '673001', bookingId: 'B1' }, // in the district — booked ₹11,800 → 10,000 ex-GST
    { _id: 'L2', geo: { districtId: D2, pincode: '676505' }, bookingId: 'B2' }, // in the pincode — booked, cancelled → not booked
    { _id: 'L3', districtId: D1, pincode: '676505' }, // in both: counts once on target
    { _id: 'L4', districtId: D3, pincode: '680001', bookingId: 'B4' }, // outside — booked
    { _id: 'L5' }, // place not known
  ];
  const bookings = [
    { _id: 'B1', status: 'confirmed', totalPrice: 11800, createdBy: 'u1' },
    { _id: 'B2', status: 'cancelled', totalPrice: 50000, createdBy: 'u1' },
    { _id: 'B4', status: 'confirmed', totalPrice: 23600, createdBy: 'u1' },
  ];
  const ctx = outcomeContext({ leads, bookings, gst: GST, countsTowardSales: () => true });
  const r = targetReport({ campaign, leads, ctx });
  assert.equal(r.cultures, null, 'no culture aimed at');
  const [district, pincode] = r.places.rows;
  assert.deepEqual(district, { kind: 'district', key: D1, label: 'Kozhikode', leads: 2, booked: 1, revenue: 10000 });
  assert.deepEqual(pincode, { kind: 'pincode', key: '676505', label: '676505', leads: 2, booked: 0, revenue: 0 });
  assert.deepEqual(r.places.onTarget, { leads: 3, booked: 1, revenue: 10000 }, 'L3 once');
  assert.deepEqual(r.places.outside, { leads: 1, booked: 1, revenue: 20000 });
  assert.deepEqual(r.places.noPlace, { leads: 1, booked: 0, revenue: 0 });
  assert.equal(r.places.onTargetPct, 75, 'of the 4 leads whose place is known');

  // a booking that does not count toward sales is booked, but worth nothing
  const ctx2 = outcomeContext({ leads, bookings, gst: GST, countsTowardSales: (b) => b._id !== 'B1' });
  assert.deepEqual(targetReport({ campaign, leads, ctx: ctx2 }).places.rows[0], { kind: 'district', key: D1, label: 'Kozhikode', leads: 2, booked: 1, revenue: 0 });

  assert.equal(targetReport({ campaign: { targetSeason: 'onam' }, leads, ctx }).places, null, 'a season alone: no place report');
});

test("did it reach them: cultures read on the bookings the leads made — target, other, not known", () => {
  const campaign = { targetCultures: ['Muslim', 'Christian'] };
  const leads = ['L1', 'L2', 'L3', 'L4', 'L5', 'L6'].map((id) => ({ _id: id, bookingId: `B${id.slice(1)}` }));
  const bookings = [
    { _id: 'B1', status: 'confirmed', totalPrice: 11800, culture: 'Muslim' },
    { _id: 'B2', status: 'confirmed', totalPrice: 11800, service: 'Nikah bridal' }, // read from the package
    { _id: 'B3', status: 'confirmed', totalPrice: 11800, culture: 'Hindu' }, // another culture
    { _id: 'B4', status: 'confirmed', totalPrice: 11800, service: 'Bridal HD' }, // not known
    { _id: 'B5', status: 'lost', totalPrice: 11800, culture: 'Christian' }, // dead: not booked
    // L6's booking is not loaded: not booked
  ];
  const ctx = outcomeContext({ leads, bookings, gst: GST, countsTowardSales: () => true });
  const r = targetReport({ campaign, leads, ctx });
  assert.deepEqual(r.cultures.rows, [
    { kind: 'culture', key: 'Muslim', label: 'Muslim', booked: 2, revenue: 20000 },
    { kind: 'culture', key: 'Christian', label: 'Christian', booked: 0, revenue: 0 },
  ]);
  assert.deepEqual(r.cultures.other, { booked: 1, revenue: 10000 });
  assert.deepEqual(r.cultures.unknown, { booked: 1, revenue: 10000 });
  assert.equal(r.places, null);
});

test('the suggestion window: the same dates last year, at most a year; else the last 12 months', () => {
  assert.equal(yearEarlier('2028-02-29'), '2027-02-28');
  assert.equal(yearEarlier('2026-08-20'), '2025-08-20');
  assert.deepEqual(suggestionWindow({ start: '2026-08-15', end: '2026-09-10', today: '2026-07-01' }), { from: '2025-08-15', to: '2025-09-10', basis: 'same_dates_last_year' });
  assert.deepEqual(suggestionWindow({ start: '2026-01-01', end: '2027-06-30', today: '2026-07-01' }), { from: '2025-01-01', to: '2026-01-01', basis: 'same_dates_last_year' }, 'capped to a year');
  assert.deepEqual(suggestionWindow({ start: '2026-08-15', end: '', today: '2026-12-08' }), { from: '2025-12-09', to: '2026-12-08', basis: 'last_12_months' });
  assert.deepEqual(suggestionWindow({ start: '2026-09-10', end: '2026-08-15', today: '2026-12-08' }).basis, 'last_12_months', 'dates the wrong way round');
});

test('where demand was: districts and pincodes by bookings then leads; cultures of live bookings with their share', () => {
  const leads = [
    { districtId: D1, pincode: '673001' },
    { districtId: D1, pincode: '673001' },
    { districtId: D2, district: 'Malappuram', pincode: '676505' },
    { geo: { districtId: D3, pincode: '680001' } },
    { pincode: '682001' }, // a pincode with no district of ours
    {},
  ];
  const bookings = [
    { status: 'confirmed', venueGeo: { districtId: D2, pincode: '676505' }, culture: 'Muslim' },
    { status: 'confirmed', districtId: D2, pincode: '676505', service: 'Nikah bridal' },
    { status: 'confirmed', districtId: D3, pincode: '680001', culture: 'Hindu' },
    { status: 'confirmed', districtId: D1, service: 'Bridal HD' }, // culture not known
    { status: 'cancelled', districtId: D3, culture: 'Christian' }, // dead: not counted
  ];
  const names = new Map([[D1, 'Kozhikode'], [D3, 'Thrissur']]);
  const s = demandSuggestions({ leads, bookings, districtNames: names });
  assert.deepEqual(s.districts, [
    { districtId: D2, name: 'Malappuram', leads: 1, bookings: 2 },
    { districtId: D1, name: 'Kozhikode', leads: 2, bookings: 1 },
    { districtId: D3, name: 'Thrissur', leads: 1, bookings: 1 },
  ]);
  assert.deepEqual(s.pincodes, [
    { code: '676505', district: 'Malappuram', leads: 1, bookings: 2 },
    { code: '680001', district: 'Thrissur', leads: 1, bookings: 1 },
    { code: '673001', district: 'Kozhikode', leads: 2, bookings: 0 },
    { code: '682001', district: '', leads: 1, bookings: 0 },
  ]);
  assert.deepEqual(s.cultures, [
    { culture: 'Muslim', bookings: 2, share: 66.7 },
    { culture: 'Hindu', bookings: 1, share: 33.3 },
  ]);
  assert.deepEqual(s.totals, { leads: 6, bookings: 4, cultureUnknown: 1 });
  assert.equal(demandSuggestions({ leads, bookings, districtNames: names, limit: 1 }).districts.length, 1);
  assert.deepEqual(demandSuggestions({}).cultures, [], 'nothing → nothing (no divide by zero)');
});
