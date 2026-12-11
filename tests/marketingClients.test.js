// Marketing Clients — the client list with review answers (utils/marketingClients.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EXPORT_CAP,
  artistsOf,
  cleanClientsQuery,
  clientBreakdowns,
  clientKpis,
  clientRow,
  clientRows,
  clientsReport,
  filterClients,
  maskEmail,
  packageOf,
  reviewOfBooking,
  reviewState,
} from '../utils/marketingClients.js';
import { sourceLabelOf } from '../utils/marketingLeadStages.js';

const GST = { enabled: true, rate: 18, inclusive: true };
const D1 = '6b178ae4d6d7543a6125bb01';
const on = (day) => new Date(`${day}T10:00:00+05:30`);
const bk = (id, over = {}) => ({
  _id: id,
  customerName: `Bride ${id}`,
  phone: '9876543210',
  email: 'asha.k@gmail.com',
  bookingNumber: `BK-${id}`,
  bookingDate: on('2026-12-10'),
  createdAt: on('2026-11-02'),
  status: 'confirmed',
  totalPrice: 11800,
  discountAmount: 0,
  address: '12 Rose Villa, Beach Road',
  ...over,
});
const submitted = (over = {}) => ({ status: 'submitted', submittedAt: on('2026-12-12'), overall: 5, brideScore: 4.8, nps: 10, ...over });

test('masking: email keeps its first letter and domain; the review that speaks is the latest submitted, else the latest sent', () => {
  assert.equal(maskEmail('asha.k@gmail.com'), 'a•••@gmail.com');
  assert.equal(maskEmail(''), '');
  assert.equal(maskEmail('nonsense'), '•••');
  const a = { status: 'pending', sentAt: on('2026-12-11') };
  const b = submitted({ submittedAt: on('2026-12-12') });
  const c = submitted({ submittedAt: on('2026-12-14'), overall: 3 });
  assert.equal(reviewOfBooking([a, b, c]), c);
  assert.equal(reviewOfBooking([{ status: 'expired', sentAt: on('2026-12-01') }, a]), a);
  assert.equal(reviewOfBooking([]), null);
  assert.equal(reviewState(null), 'not_sent');
  assert.equal(reviewState({ status: 'expired' }), 'not_submitted');
  assert.equal(reviewState(b), 'submitted');
});

test('who did the work and what was booked: lead artists of the booking and of each date; the package names once', () => {
  const b = {
    service: 'Bridal HD',
    assignedStaff: [{ artistName: 'Nihala', roleType: 'lead' }, { artistName: 'Asst', roleType: 'assistant' }, { artistName: 'Driver', roleType: 'driver' }],
    bookingItems: [{ service: 'Reception look', assignedStaff: [{ artistName: 'Hasna', roleType: 'lead' }, { artistName: 'Nihala', roleType: 'lead' }] }, { service: 'Bridal HD' }],
  };
  assert.deepEqual(artistsOf(b), ['Nihala', 'Hasna']);
  assert.deepEqual(artistsOf({ assignedStaff: [{ artistName: 'Asst', roleType: 'assistant' }, { artistName: 'Driver', roleType: 'driver' }] }), ['Asst'], 'no lead marked');
  assert.equal(packageOf(b), 'Bridal HD + Reception look');
  assert.equal(packageOf({}), '');
});

test('a row: contact masked unless she ticked "contact"; Instagram only with tag or contact; no address, no management block', () => {
  const booking = bk('1', {
    venueGeo: { area: 'Feroke', districtId: D1, districtName: 'Kozhikode', pincode: '673631' },
    region: 'Kerala',
    culture: '',
    service: 'Nikah bridal',
    assignedStaff: [{ artistName: 'Nihala', roleType: 'lead' }],
    selectedDates: ['2026-12-10', '2026-12-11'],
    leadId: 'L1',
  });
  const lead = { _id: 'L1', source: 'IG Leads — Kerala Page', campaignId: 'C1' };
  const campaigns = new Map([['C1', { _id: 'C1', title: 'Nikah season', brand: 'kerala' }]]);
  const masked = clientRow({ booking, review: submitted({ instagram: '@asha', marketingConsent: true, managerComments: 'rude', complaint: true }), lead, campaignsById: campaigns, gst: GST });
  assert.equal(masked.phone, '98••••••10');
  assert.equal(masked.email, 'a•••@gmail.com');
  assert.equal(masked.contactShown, false);
  assert.equal(masked.review.instagram, '', 'no tag / contact consent → hidden');
  assert.equal(masked.review.mayUse, true);
  assert.equal('managerComments' in masked.review || 'complaint' in masked.review, false, 'no management block');
  assert.equal(JSON.stringify(masked).includes('Rose Villa'), false, 'no street address');
  assert.deepEqual(
    { eventDate: masked.eventDate, days: masked.days, bookedOn: masked.bookedOn, area: masked.area, district: masked.district, districtId: masked.districtId, pincode: masked.pincode },
    { eventDate: '2026-12-10', days: 2, bookedOn: '2026-11-02', area: 'Feroke', district: 'Kozhikode', districtId: D1, pincode: '673631' },
  );
  assert.equal(masked.culture, 'Muslim', 'read from the package');
  assert.equal(masked.cultureSet, false);
  assert.equal(masked.value, 10000, 'ex-GST');
  assert.deepEqual(masked.artists, ['Nihala']);
  assert.equal(masked.source, sourceLabelOf('ig_kerala'));
  assert.equal(masked.campaign, 'Nikah season');
  assert.equal(masked.brand, 'kerala');

  const open = clientRow({ booking, review: submitted({ contactConsent: true, instagram: '@asha' }), gst: GST });
  assert.equal(open.phone, '9876543210');
  assert.equal(open.email, 'asha.k@gmail.com');
  assert.equal(open.contactShown, true);
  assert.equal(open.review.instagram, '@asha');
  assert.equal(clientRow({ booking, review: submitted({ tagConsent: true, instagram: '@asha' }) }).review.instagram, '@asha', 'tag consent shows the handle');
  assert.equal(clientRow({ booking, review: submitted({ tagConsent: true }) }).phone, '98••••••10', 'tag consent is not contact consent');

  // a review not submitted: no answers, no consent (a tick on an unsent form means nothing)
  const waiting = clientRow({ booking, review: { status: 'pending', sentAt: on('2026-12-11'), contactConsent: true } });
  assert.deepEqual(waiting.review, { state: 'not_submitted', sentAt: on('2026-12-11') });
  assert.equal(waiting.phone, '98••••••10');
  assert.equal(clientRow({ booking: bk('2', { culture: 'Sikh' }) }).culture, 'Other');
  assert.equal(clientRow({ booking: bk('2', { culture: 'Sikh' }) }).review.state, 'not_sent');
});

test('the rows: live bookings only, earliest event first', () => {
  const rows = clientRows({
    bookings: [bk('a', { bookingDate: on('2026-12-20') }), bk('b', { status: 'cancelled' }), bk('c', { status: 'completed', bookingDate: on('2026-12-05') }), bk('d', { status: 'pending' })],
    reviewsByBooking: new Map([['c', [submitted()]]]),
    gst: GST,
  });
  assert.deepEqual(rows.map((r) => r.id), ['c', 'a']);
  assert.equal(rows[0].review.state, 'submitted');
});

const sample = () => [
  { ...clientRow({ booking: bk('1', { culture: 'Hindu', districtId: D1, district: 'Kozhikode', pincode: '673001' }), review: submitted({ overall: 5, nps: 10, contactConsent: true, marketingConsent: true }) }), brand: 'kerala' },
  { ...clientRow({ booking: bk('2', { culture: 'Muslim', customerName: 'Fathima' }), review: submitted({ overall: 3, nps: 5, tagConsent: true }) }), brand: 'main' },
  { ...clientRow({ booking: bk('3', { culture: 'Muslim', pincode: '676505' }), review: submitted({ overall: 4, nps: 8, marketingConsent: true }) }), brand: 'kerala' },
  { ...clientRow({ booking: bk('4'), review: { status: 'pending' } }), brand: 'kerala' },
  { ...clientRow({ booking: bk('5', { culture: 'Christian' }) }), brand: 'main' },
];

test('filters: brand, district, culture (and not known), review, rating, consent and search — never by phone', () => {
  const rows = sample();
  const ids = (f) => filterClients(rows, f).map((r) => r.id);
  assert.deepEqual(ids({}), ['1', '2', '3', '4', '5']);
  assert.deepEqual(ids({ brand: 'main' }), ['2', '5']);
  assert.deepEqual(ids({ district: D1 }), ['1']);
  assert.deepEqual(ids({ culture: 'Muslim' }), ['2', '3']);
  assert.deepEqual(ids({ culture: 'unknown' }), ['4']);
  assert.deepEqual(ids({ review: 'submitted' }), ['1', '2', '3']);
  assert.deepEqual(ids({ review: 'not_submitted' }), ['4']);
  assert.deepEqual(ids({ review: 'not_sent' }), ['5']);
  assert.deepEqual(ids({ rating: '5' }), ['1']);
  assert.deepEqual(ids({ rating: '4plus' }), ['1', '3']);
  assert.deepEqual(ids({ rating: '3minus' }), ['2']);
  assert.deepEqual(ids({ consent: 'contact' }), ['1']);
  assert.deepEqual(ids({ consent: 'use' }), ['1', '3']);
  assert.deepEqual(ids({ consent: 'tag' }), ['2']);
  assert.deepEqual(ids({ q: 'fath' }), ['2']);
  assert.deepEqual(ids({ q: 'bk-3' }), ['3']);
  assert.deepEqual(ids({ q: '676505' }), ['3']);
  assert.deepEqual(ids({ q: '98765' }), [], 'a phone is not searchable');
});

test('the cards: reviewed of sent, average rating, NPS, consents; breakdowns by culture and district', () => {
  const k = clientKpis(sample());
  assert.deepEqual(k, {
    clients: 5,
    reviewsSent: 4,
    reviewed: 3,
    responseRate: 75,
    avgRating: 4,
    nps: 0, // 1 promoter (10), 1 passive (8), 1 detractor (5)
    npsAnswers: 3,
    promoters: 1,
    detractors: 1,
    mayContact: 1,
    mayUse: 2,
    mayTag: 1,
  });
  assert.deepEqual(clientKpis([]), { clients: 0, reviewsSent: 0, reviewed: 0, responseRate: null, avgRating: null, nps: null, npsAnswers: 0, promoters: 0, detractors: 0, mayContact: 0, mayUse: 0, mayTag: 0 });
  const b = clientBreakdowns(sample());
  assert.deepEqual(b.cultures[0], { key: 'Muslim', label: 'Muslim', clients: 2, reviewed: 2, avgRating: 3.5 });
  assert.deepEqual(b.cultures.find((c) => c.key === 'unknown'), { key: 'unknown', label: 'Not known', clients: 1, reviewed: 0, avgRating: null });
  assert.deepEqual(b.districts.find((d) => d.key === D1), { key: D1, label: 'Kozhikode', clients: 1, reviewed: 1, avgRating: 5 });
});

test('the query: every filter checked, sent once; a page or every row for the export', () => {
  const today = '2026-12-08';
  const ok = cleanClientsQuery({ from: '2026-12-01', to: '2026-12-31', brand: 'kerala', district: D1, culture: 'unknown', review: 'submitted', rating: '4plus', consent: 'contact', q: '  asha ', page: '2', size: '50' }, today);
  assert.deepEqual(ok, { ok: true, value: { from: '2026-12-01', to: '2026-12-31', brand: 'kerala', district: D1, culture: 'unknown', review: 'submitted', rating: '4plus', consent: 'contact', q: 'asha', page: 2, size: 50, all: false } });
  const d = cleanClientsQuery({}, today).value;
  assert.deepEqual([d.from, d.to, d.district, d.culture, d.review, d.page, d.size, d.all], ['2026-12-07', '2026-12-13', 'all', 'all', 'all', 1, 25, false], 'this week by default');
  assert.equal(cleanClientsQuery({ size: '7' }, today).value.size, 25);
  assert.equal(cleanClientsQuery({ all: '1' }, today).value.all, true);
  for (const [query, field] of [
    [{ district: 'Kozhikode' }, 'district'],
    [{ culture: 'Sikh' }, 'culture'],
    [{ review: 'maybe' }, 'review'],
    [{ rating: '2' }, 'rating'],
    [{ consent: 'phone' }, 'consent'],
    [{ q: ['a', 'b'] }, 'q'],
    [{ page: 'x' }, 'page'],
    [{ from: '2026-12-10', to: '2026-12-01' }, 'to'],
  ]) {
    const r = cleanClientsQuery(query, today);
    assert.equal(r.ok, false, JSON.stringify(query));
    assert.equal(r.field, field);
  }
});

test('the answer: cards over everything matched, then a page — or every row up to the cap for the export', () => {
  const rows = sample();
  const q = { ...cleanClientsQuery({ from: '2026-12-01', to: '2026-12-31', size: '10' }, '2026-12-08').value };
  const r = clientsReport(rows, { ...q, size: 10, page: 1, culture: 'Muslim' });
  assert.equal(r.total, 2);
  assert.equal(r.kpis.clients, 2);
  assert.deepEqual(r.items.map((x) => x.id), ['2', '3']);
  assert.equal(clientsReport(rows, { ...q, size: 10, page: 2 }).items.length, 0);
  const all = clientsReport(rows, { ...q, all: true });
  assert.equal(all.items.length, 5);
  assert.equal(all.exportCapped, false);
  assert.equal(EXPORT_CAP, 5000);
});
