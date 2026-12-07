// Pure unit tests: node --test tests/ceoSales.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NONE,
  alertsOf,
  bookingMatches,
  byRegionOf,
  bySourceOf,
  countBy,
  eventDayOfLead,
  eventDaysByMonth,
  filterOptionsOf,
  funnelOf,
  isFiltered,
  isSaleBooking,
  leadMatches,
  leadTimeOf,
  monthAfter,
  niceName,
  overviewPeriod,
  parseSalesFilter,
  placeOfLead,
  reportWindow,
  usesLeadOnlyFilters,
  salesTotals,
  teamOf,
  waitingQueue,
} from '../utils/ceoSales.js';

const at = (day, hhmm = '11:00') => new Date(`${day}T${hhmm}:00+05:30`);

test('months: n months on, across the year end and back', () => {
  assert.equal(monthAfter('2026-12-04', 0), '2026-12');
  assert.equal(monthAfter('2026-12-04', 1), '2027-01');
  assert.equal(monthAfter('2026-12-04', 6), '2027-06');
  assert.equal(monthAfter('2026-12-04', -5), '2026-07');
  assert.equal(monthAfter('2026-01-31', -1), '2025-12');
});

test('a lead\'s place: district, else city, region, the place typed; none = ""', () => {
  assert.equal(placeOfLead({ district: 'Kozhikode', region: 'Malabar' }), 'Kozhikode');
  assert.equal(placeOfLead({ district: '  ', city: 'Bangalore' }), 'Bangalore');
  assert.equal(placeOfLead({ location: 'near Kochi' }), 'near Kochi');
  assert.equal(placeOfLead({}), '');
});

test('countBy: case and spaces ignored, most first, the rest as Others, "Not set" last', () => {
  const rows = countBy(['Kochi', 'kochi ', 'Kozhikode', '', 'Thrissur', 'Kannur', 'Kochi'], (x) => x, { top: 2 });
  assert.deepEqual(rows, [
    { name: 'Kochi', count: 3 },
    { name: 'Kannur', count: 1 },
    { name: 'Others', count: 2 },
    { name: 'Not set', count: 1 },
  ]);
});

test('the funnel: a later stage has passed the earlier ones; Lost beside it', () => {
  const f = funnelOf([
    { status: 'New' },
    { status: 'New', firstContactAt: at('2026-12-01') }, // contacted (stamped)
    { status: 'Contacted' },
    { status: 'Follow-up' }, // qualified
    { status: 'Qualified' },
    { status: 'Converted' },
    { status: 'New', bookingId: 'b1' }, // a booking made from it
    { status: 'Lost' },
    { status: 'Pending Lost Approval' },
  ]);
  assert.deepEqual(f.stages.map((s) => [s.key, s.count]), [['leads', 9], ['contacted', 8], ['qualified', 4], ['booked', 2]]);
  assert.equal(f.lost, 2);
});

test('a lead\'s event day: the booked event first, else the date asked about — never the "today" default', () => {
  assert.equal(eventDayOfLead({ eventDate: at('2027-02-10'), enquiryDate: at('2027-03-01') }), '2027-02-10');
  assert.equal(eventDayOfLead({ enquiryDate: at('2027-03-01'), createdAt: at('2026-12-01') }), '2027-03-01');
  assert.equal(eventDayOfLead({ enquiryDate: at('2026-12-01'), createdAt: at('2026-12-01') }), null, 'the default = no date');
  assert.equal(eventDayOfLead({ enquiryDate: at('2027-03-01'), enquiryDateKnown: false, createdAt: at('2026-12-01') }), null);
});

test('days from lead to event, in buckets; no date (or an event before the lead) is apart', () => {
  const lead = (came, ev) => ({ createdAt: at(came), enquiryDate: at(ev) });
  const r = leadTimeOf([
    lead('2026-12-01', '2026-12-20'), // 19
    lead('2026-12-01', '2026-12-31'), // 30
    lead('2026-12-01', '2027-02-28'), // 89
    lead('2026-12-01', '2027-03-31'), // 120
    lead('2026-12-01', '2026-12-01'), // no date (the default)
    { createdAt: at('2026-12-01'), eventDate: at('2026-11-20') }, // before the lead
  ]);
  assert.deepEqual(r.buckets.map((b) => b.count), [1, 1, 1, 0, 1]);
  assert.equal(r.dated, 4);
  assert.equal(r.undated, 2);
});

test('leads by source: the Lead Report\'s names', () => {
  const rows = bySourceOf([{ source: 'Instagram' }, { source: 'IG Leads' }, { source: 'WhatsApp (Organic)' }, { source: '' }, { source: 'Instagram Paid Ads' }]);
  assert.deepEqual(rows, [
    { name: 'Instagram (Main)', count: 2 },
    { name: 'WhatsApp', count: 2 },
    { name: 'Meta Ads', count: 1 },
  ]);
});

test('a sale: not cancelled / rejected / lost / draft / pending, and entered by someone whose bookings count', () => {
  assert.equal(isSaleBooking({ status: 'confirmed' }), true);
  assert.equal(isSaleBooking({ status: 'Cancelled' }), false);
  assert.equal(isSaleBooking({ status: 'pending' }), false);
  assert.equal(isSaleBooking({ status: 'confirmed', createdBy: 't' }, (b) => b.createdBy !== 't'), false);
});

test('event days per month: each event day of each sale, months in order, other months left out', () => {
  const months = ['2026-12', '2027-01', '2027-02'];
  const rows = eventDaysByMonth(
    [
      { status: 'confirmed', selectedDates: ['2026-12-20', '2026-12-21', '2027-01-05'] },
      { status: 'confirmed', selectedDates: [], bookingItems: [{ selectedDates: ['2027-02-14'] }] },
      { status: 'confirmed', selectedDates: [], serviceStart: at('2027-01-09') },
      { status: 'cancelled', selectedDates: ['2026-12-20'] },
      { status: 'confirmed', selectedDates: ['2027-05-01'] },
    ],
    months,
  );
  assert.deepEqual(rows, [
    { month: '2026-12', label: 'Dec', year: 2026, count: 2 },
    { month: '2027-01', label: 'Jan', year: 2027, count: 2 },
    { month: '2027-02', label: 'Feb', year: 2027, count: 1 },
  ]);
});

test('sales totals and by region: sales only, order value = total price (package + add-ons)', () => {
  const list = [
    { status: 'confirmed', totalPrice: 30000, advanceAmount: 5000, region: 'Kozhikode' },
    { status: 'completed', totalPrice: 45000, advanceAmount: 7000, region: '', district: 'Kochi' },
    { status: 'confirmed', totalPrice: 20000, advanceAmount: 5000, region: 'kozhikode' },
    { status: 'cancelled', totalPrice: 99999, advanceAmount: 0, region: 'Kozhikode' },
  ];
  assert.deepEqual(salesTotals(list), { bookings: 3, value: 95000, advance: 17000 });
  assert.deepEqual(byRegionOf(list), [
    { name: 'Kozhikode', count: 2, value: 50000 },
    { name: 'Kochi', count: 1, value: 45000 },
  ]);
});

test('open alerts: follow-ups past their time, and leads waiting to be marked Lost', () => {
  const now = at('2026-12-04', '12:00');
  const a = alertsOf(
    [
      { status: 'Follow-up', followUpDate: at('2026-12-04', '10:00') },
      { status: 'Follow-up', followUpDate: at('2026-12-04', '18:00') }, // later today: not yet
      { status: 'Follow-up' }, // no time
      { status: 'Pending Lost Approval' },
    ],
    now,
  );
  assert.deepEqual(a, { total: 2, overdueFollowUps: 1, lostApprovals: 1 });
});

test('the waiting queue: still waiting only, the longest first, where / when / how hot — no names or numbers', () => {
  const rows = [
    { lead: { _id: 'a', name: 'Secret Bride', phone: '999', district: 'Kochi', enquiryDate: at('2027-02-21'), createdAt: at('2026-12-04'), priority: 'Hot', source: 'Instagram', assignedTo: 'u1' }, response: { state: 'waiting', waitingMinutes: 12 } },
    { lead: { _id: 'b', location: 'Mysore', createdAt: at('2026-12-04'), enquiryDate: at('2026-12-04'), source: 'Website' }, response: { state: 'waiting', waitingMinutes: 40 } },
    { lead: { _id: 'c' }, response: { state: 'contacted', minutes: 3 } },
  ];
  const q = waitingQueue(rows, { today: '2026-12-04', targetMinutes: 15, names: new Map([['u1', 'Sana']]) });
  assert.deepEqual(q.map((x) => x.id), ['b', 'a']);
  assert.deepEqual(q[1], { id: 'a', place: 'Kochi', eventType: '', eventInDays: 79, priority: 'Hot', source: 'Instagram (Main)', assignee: 'Sana', waitingMinutes: 12, late: false });
  assert.equal(q[0].late, true, 'past the target');
  assert.equal(q[0].eventInDays, null, 'no date given');
  assert.ok(!JSON.stringify(q).includes('Secret Bride') && !JSON.stringify(q).includes('999'));
});

test('the team: per person — leads, contacted, qualified, booked, share booked, median first reply', () => {
  const leads = [
    { _id: 'l1', assignedTo: 'u1', status: 'Converted' },
    { _id: 'l2', assignedTo: 'u1', status: 'Follow-up' },
    { _id: 'l3', assignedTo: 'u1', status: 'New' },
    { _id: 'l4', assignedTo: 'u1', status: 'Lost' },
    { _id: 'l5', assignedTo: null, status: 'New' },
    { _id: 'l6', assignedTo: 'gone', status: 'Contacted' },
  ];
  const responses = new Map([
    ['l1', { state: 'contacted', minutes: 4 }],
    ['l2', { state: 'contacted', minutes: 10 }],
    ['l3', { state: 'waiting', waitingMinutes: 30 }],
  ]);
  const t = teamOf(leads, { responses, names: new Map([['u1', 'Sana']]) });
  assert.deepEqual(t[0], { id: 'u1', name: 'Sana', leads: 4, contacted: 3, qualified: 2, booked: 1, conversionPct: 25, medianReplyMinutes: 7 });
  assert.deepEqual(t.map((r) => r.name).slice(1).sort(), ['Former staff', 'Unassigned']);
  assert.equal(t.find((r) => r.name === 'Unassigned').medianReplyMinutes, null);
});

test('the reports\' window: as asked, else the last six months; refused when backwards or too long', () => {
  assert.deepEqual(reportWindow({}, '2026-12-04'), { ok: true, from: '2026-07-01', to: '2026-12-04' });
  assert.deepEqual(reportWindow({ from: '2026-11-01', to: '2026-11-30' }, '2026-12-04'), { ok: true, from: '2026-11-01', to: '2026-11-30' });
  assert.equal(reportWindow({ from: '2026-12-01', to: '2026-11-01' }, '2026-12-04').ok, false);
  assert.equal(reportWindow({ from: '2025-01-01', to: '2026-12-01' }, '2026-12-04').ok, false);
  assert.deepEqual(reportWindow({ from: 'junk' }, '2026-12-04').from, '2026-07-01');
});

// ── filters (2026-12-04) ──

test('a name typed in small letters gets capitals; the spelling with capitals wins in a count', () => {
  assert.equal(niceName('kannur'), 'Kannur');
  assert.equal(niceName('near kochi (west)'), 'Near Kochi (West)');
  assert.equal(niceName('KOCHI'), 'KOCHI', 'any other spelling is kept');
  assert.deepEqual(countBy(['kannur', 'Kannur', 'kannur'], (x) => x), [{ name: 'Kannur', count: 3 }]);
  assert.deepEqual(countBy(['idukki'], (x) => x), [{ name: 'Idukki', count: 1 }]);
});

test('parseSalesFilter: comma lists, case and spaces ignored, at most 50 each; nothing asked = not filtered', () => {
  const f = parseSalesFilter({ place: 'Kochi, kozhikode ,', source: 'Meta Ads', salesperson: `u1,${NONE}`, eventType: 'Wedding', priority: 'hot' });
  assert.deepEqual([...f.places], ['kochi', 'kozhikode']);
  assert.deepEqual([...f.sources], ['meta ads']);
  assert.deepEqual([...f.salespeople], ['u1', NONE]);
  assert.deepEqual([...f.priorities], ['hot']);
  assert.equal(isFiltered(f), true);
  assert.equal(isFiltered(parseSalesFilter({})), false);
  assert.equal(parseSalesFilter({ place: Array.from({ length: 80 }, (_, i) => `p${i}`).join(',') }).places.size, 50);
  // a repeated parameter (place[]=…, as the app sends it; qs gives an array, or an object past 20) keeps "Edappal, Malappuram" whole
  assert.deepEqual([...parseSalesFilter({ place: ['Edappal, Malappuram', 'Kochi'] }).places], ['edappal, malappuram', 'kochi']);
  assert.deepEqual([...parseSalesFilter({ place: { 0: 'Kochi', 21: 'Thrissur' } }).places], ['kochi', 'thrissur']);
  assert.equal(usesLeadOnlyFilters(parseSalesFilter({ place: 'Kochi', salesperson: 'u1' })), false);
  assert.equal(usesLeadOnlyFilters(parseSalesFilter({ priority: 'Hot' })), true);
});

test('leadMatches: every filter must pass; "not set" picks the leads with none', () => {
  const lead = { district: 'Kochi', source: 'Meta Ads', assignedTo: 'u1', eventType: 'Wedding', priority: 'Hot' };
  assert.equal(leadMatches(parseSalesFilter({}), lead), true);
  assert.equal(leadMatches(parseSalesFilter({ place: 'kochi' }), lead), true);
  assert.equal(leadMatches(parseSalesFilter({ place: 'Kochi', priority: 'Cold' }), lead), false);
  assert.equal(leadMatches(parseSalesFilter({ source: 'meta ads', salesperson: 'u1,u2' }), lead), true);
  assert.equal(leadMatches(parseSalesFilter({ salesperson: NONE }), lead), false);
  assert.equal(leadMatches(parseSalesFilter({ salesperson: NONE }), { ...lead, assignedTo: null }), true);
  assert.equal(leadMatches(parseSalesFilter({ place: NONE }), { source: 'x' }), true);
  assert.equal(leadMatches(parseSalesFilter({ eventType: 'reception' }), lead), false);
});

test('bookingMatches: place = region, district or its lead\'s; salesperson = credited, else the lead\'s owner; source etc. need a lead', () => {
  const lead = { district: 'Ernakulam', source: 'Meta Ads', assignedTo: 'u2', eventType: 'Wedding', priority: 'Hot' };
  const b = { region: 'Kochi', district: '', salesPersonId: null };
  assert.equal(bookingMatches(parseSalesFilter({ place: 'Kochi' }), b, null), true);
  assert.equal(bookingMatches(parseSalesFilter({ place: 'Ernakulam' }), b, lead), true, 'its lead\'s place');
  assert.equal(bookingMatches(parseSalesFilter({ place: 'Ernakulam' }), b, null), false);
  assert.equal(bookingMatches(parseSalesFilter({ salesperson: 'u2' }), b, lead), true, 'the lead\'s owner when none is credited');
  assert.equal(bookingMatches(parseSalesFilter({ salesperson: 'u2' }), { ...b, salesPersonId: 'u9' }, lead), false, 'the credited one first');
  assert.equal(bookingMatches(parseSalesFilter({ salesperson: NONE }), b, null), true);
  assert.equal(bookingMatches(parseSalesFilter({ source: 'Meta Ads' }), b, lead), true);
  assert.equal(bookingMatches(parseSalesFilter({ source: 'Meta Ads' }), b, null), false, 'no lead, no source');
  assert.equal(bookingMatches(parseSalesFilter({ priority: 'Hot', eventType: 'Wedding' }), b, lead), true);
  assert.equal(bookingMatches(parseSalesFilter({}), b, null), true);
});

test('overviewPeriod: today, the week, the month, the last 7 / 30 days, own dates — each against the one before it', () => {
  const t = '2026-12-04'; // a Friday
  assert.deepEqual(overviewPeriod({}, t), { ok: true, key: 'week', from: '2026-11-30', to: t, prevFrom: '2026-11-23', prevTo: '2026-11-27', label: 'This week', prevLabel: 'the same days last week' });
  const today = overviewPeriod({ period: 'today' }, t);
  assert.deepEqual([today.from, today.to, today.prevFrom, today.prevTo], [t, t, '2026-12-03', '2026-12-03']);
  const month = overviewPeriod({ period: 'month' }, '2026-03-31');
  assert.deepEqual([month.from, month.prevFrom, month.prevTo], ['2026-03-01', '2026-02-01', '2026-02-28'], 'a shorter month before');
  const d30 = overviewPeriod({ period: '30d' }, t);
  assert.deepEqual([d30.from, d30.prevFrom, d30.prevTo], ['2026-11-05', '2026-10-06', '2026-11-04']);
  const own = overviewPeriod({ period: 'custom', from: '2026-11-01', to: '2026-11-10' }, t);
  assert.deepEqual([own.prevFrom, own.prevTo], ['2026-10-22', '2026-10-31']);
  assert.equal(overviewPeriod({ period: 'custom', from: '2026-11-10', to: '2026-11-01' }, t).ok, false);
  assert.equal(overviewPeriod({ period: 'custom', from: '2026-11-10', to: '2026-12-09' }, t).ok, false, 'not past today');
  assert.equal(overviewPeriod({ period: 'custom', from: '2025-01-01', to: t }, t).ok, false, 'at most 400 days');
  assert.equal(overviewPeriod({ period: 'year' }, t).ok, false);
});

test('filterOptionsOf: places and event types most used first, sources, people by name (+ Unassigned), priorities', () => {
  const leads = [
    { district: 'Kochi', source: 'Meta Ads', assignedTo: 'u1', eventType: 'Wedding' },
    { district: 'kochi', source: 'Instagram', assignedTo: 'u2', eventType: 'Wedding' },
    { district: 'Kannur', source: 'Instagram', assignedTo: null, eventType: '' },
    { source: 'Website', assignedTo: 'u3' },
  ];
  const o = filterOptionsOf(leads, new Map([['u1', 'Sana'], ['u2', 'Arjun']]));
  assert.deepEqual(o.places, ['Kochi', 'Kannur'], 'no "Not set" — it is offered by the app');
  assert.deepEqual(o.sources, ['Instagram (Main)', 'Meta Ads', 'Website']);
  assert.deepEqual(o.salespeople, [{ id: 'u2', name: 'Arjun' }, { id: 'u3', name: 'Former staff' }, { id: 'u1', name: 'Sana' }, { id: NONE, name: 'Unassigned' }]);
  assert.deepEqual(o.eventTypes, ['Wedding']);
  assert.deepEqual(o.priorities, ['Hot', 'Warm', 'Nurture', 'Cold']);
});
