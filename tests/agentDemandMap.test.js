// Demand map rules (no database): how a record's market is decided, the requested and arrival days, the 12-month view, lead-time buckets
// and the sources view. node --test tests/agentDemandMap.test.js. Every record below is SAMPLE data (made-up dates and places, no names).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LEAD_TIME_BUCKETS,
  arrivalDayOf,
  checkMarket,
  checkMonths,
  checkRange,
  demandByMonth,
  inMarket,
  leadTimes,
  marketOf,
  monthsFrom,
  requestedDayOf,
  sourcesOf,
} from '../utils/agentDemandMap.js';

const d = (day) => new Date(`${day}T06:00:00Z`); // midday in India

test('the market: agentMarket, then the pincode, then the place words, else Kerala (assumed)', () => {
  assert.deepEqual(marketOf({ agentMarket: 'chennai', pincode: '560034' }), { market: 'chennai', basis: 'agentMarket' });
  assert.deepEqual(marketOf({ pincode: '560034' }), { market: 'bangalore', basis: 'pincode' });
  assert.deepEqual(marketOf({ geo: { pincode: '600040' } }), { market: 'chennai', basis: 'pincode' });
  assert.deepEqual(marketOf({ venueGeo: { pincode: '673001' } }), { market: 'kerala', basis: 'pincode' });
  assert.deepEqual(marketOf({ pincode: '110001' }), { market: 'other', basis: 'other' });
  assert.deepEqual(marketOf({ city: 'Bengaluru' }), { market: 'bangalore', basis: 'place' });
  assert.deepEqual(marketOf({ region: 'Kozhikode' }), { market: 'kerala', basis: 'place' });
  assert.deepEqual(marketOf({ district: 'Madras' }), { market: 'chennai', basis: 'place' });
  assert.deepEqual(marketOf({ region: 'South Karnataka' }), { market: 'other', basis: 'other' });
  assert.deepEqual(marketOf({}), { market: 'kerala', basis: 'assumedKerala' });
  assert.deepEqual(marketOf({ pincode: 'none' }), { market: 'kerala', basis: 'assumedKerala' });
});

test('the requested day: the converted event, else the tentative date, else a real asked-about enquiry date', () => {
  assert.equal(requestedDayOf({ eventDate: d('2027-04-10'), probableDate: d('2027-05-01') }), '2027-04-10');
  assert.equal(requestedDayOf({ probableDate: d('2027-05-01'), enquiryDate: d('2027-06-01'), createdAt: d('2026-12-01') }), '2027-05-01');
  assert.equal(requestedDayOf({ enquiryDate: d('2027-06-01'), createdAt: d('2026-12-01') }), '2027-06-01');
  // the form's "today" default is not a requested date
  assert.equal(requestedDayOf({ enquiryDate: d('2026-12-01'), createdAt: d('2026-12-01') }), null);
  assert.equal(requestedDayOf({ enquiryDate: d('2027-06-01'), enquiryDateKnown: false, createdAt: d('2026-12-01') }), null);
  assert.equal(arrivalDayOf({ leadDate: d('2026-11-20'), createdAt: d('2026-12-01') }), '2026-11-20');
  assert.equal(arrivalDayOf({ createdAt: d('2026-12-01') }), '2026-12-01');
});

test('the months: this IST month and the next ones, across the year end', () => {
  assert.deepEqual(monthsFrom('2026-12-18', 3), ['2026-12', '2027-01', '2027-02']);
  assert.equal(monthsFrom('2026-12-18', 12).at(-1), '2027-11');
  assert.equal(checkMonths(undefined).value, 12);
  assert.equal(checkMonths('25').ok, false);
  assert.equal(checkMarket('').value, 'all');
  assert.equal(checkMarket('mysore').ok, false);
});

test('demand by month: live bookings by event month (booking-days too), leads by requested month, capacity unknown', () => {
  const months = monthsFrom('2026-12-18', 3);
  const bookings = [
    { status: 'confirmed', selectedDates: ['2027-01-10', '2027-01-11', '2027-02-02'] },
    { status: 'confirmed', serviceStart: d('2027-01-20') },
    { status: 'cancelled', selectedDates: ['2027-01-05'] },
    { status: 'pending', selectedDates: ['2027-01-06'] },
    { status: 'confirmed', selectedDates: ['2027-09-01'] }, // outside the window
  ];
  const leads = [{ probableDate: d('2027-01-15') }, { enquiryDate: d('2027-02-14'), createdAt: d('2026-12-01') }, { enquiryDate: d('2026-12-01'), createdAt: d('2026-12-01') }];
  const { items, totals } = demandByMonth({ bookings, leads, months });
  assert.deepEqual(items[1], { month: '2027-01', bookings: 2, eventDays: 3, leads: 1, openCapacity: null });
  assert.deepEqual(items[2], { month: '2027-02', bookings: 1, eventDays: 1, leads: 1, openCapacity: null });
  assert.deepEqual(totals, { bookings: 3, eventDays: 4, leads: 2 });
});

test('lead times: six buckets, the share at 120 days or more, converted leads apart, bad dates excluded', () => {
  assert.deepEqual(LEAD_TIME_BUCKETS.map((b) => b.key), ['0-30', '31-60', '61-120', '121-180', '181-365', '365+']);
  const lead = (days, over = {}) => ({ createdAt: d('2026-01-01'), probableDate: new Date(d('2026-01-01').getTime() + days * 86_400_000), ...over });
  const r = leadTimes([lead(0), lead(30), lead(31), lead(120), lead(121), lead(365), lead(366, { status: 'Converted' }), { createdAt: d('2026-01-01') }, lead(-5)]);
  assert.deepEqual(r.buckets.map((b) => b.count), [2, 1, 1, 1, 1, 1]);
  assert.equal(r.total, 7);
  assert.equal(r.atLeast120, 4);
  assert.equal(r.shareAtLeast120, Math.round((4 / 7) * 1000) / 1000);
  assert.deepEqual(r.excluded, { noEventDate: 1, eventBeforeLead: 1 });
  assert.equal(r.converted.total, 1);
  assert.equal(leadTimes([]).shareAtLeast120, null);
});

test('market filter and basis: other places count only under all; the basis says how many were assumed', () => {
  const recs = [{ agentMarket: 'bangalore' }, { pincode: '560001' }, { pincode: '110001' }, {}, { city: 'Kochi' }];
  const b = inMarket(recs, 'bangalore');
  assert.equal(b.kept.length, 2);
  assert.deepEqual(b.basis, { agentMarket: 1, pincode: 1, place: 0, assumedKerala: 0, other: 0 });
  const all = inMarket(recs, 'all');
  assert.equal(all.kept.length, 5);
  assert.equal(all.basis.assumedKerala, 1);
  assert.equal(all.basis.other, 1);
  assert.equal(inMarket(recs, 'kerala').kept.length, 2);
});

test('sources: the four source groups and the campaigns, with how many of the leads booked', () => {
  const leads = [
    { _id: 'l1', source: 'Instagram' },
    { _id: 'l2', source: 'IG Leads Kerala', campaignId: 'c1' },
    { _id: 'l3', source: 'Paid Ads Leads', campaignId: 'c1' },
    { _id: 'l4', source: '' },
  ];
  const r = sourcesOf({ leads, bookedLeadIds: new Set(['l2', 'l4']), campaignTitles: new Map([['c1', 'Sample campaign']]) });
  const by = Object.fromEntries(r.items.map((i) => [i.source, [i.leads, i.bookings]]));
  assert.deepEqual(by, { Instagram: [2, 1], WhatsApp: [1, 1], 'Profile Awareness': [0, 0], 'Meta Ad': [1, 0] });
  assert.deepEqual(r.campaigns, [{ campaignId: 'c1', title: 'Sample campaign', leads: 2, bookings: 1 }]);
  assert.deepEqual(r.totals, { leads: 4, bookings: 2 });
  // no personal field in the answer
  assert.ok(!JSON.stringify(r).match(/name|phone/i));
});

test('the sources range: default the last 365 days; from after to is refused', () => {
  assert.deepEqual(checkRange({}, '2026-12-18').value, { from: '2025-12-18', to: '2026-12-18' });
  assert.equal(checkRange({ from: '2026-12-10', to: '2026-12-01' }, '2026-12-18').ok, false);
  assert.equal(checkRange({ from: 'last year' }, '2026-12-18').ok, false);
});
