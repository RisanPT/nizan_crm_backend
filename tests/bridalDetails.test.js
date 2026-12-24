// The bride's booking page: her answers, the approval views and the page itself — pure, no database.
//   node --test tests/bridalDetails.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { answerLines, artistView, cleanLink, crmView, missingOf, pageDays, parseAnswers, shortMissing, verificationStatus, waitingForCrm } from '../utils/bridalDetails.js';
import { bookingFacts } from '../utils/clientJourney.js';
import { journeyConfirmPage, journeyPageGone } from '../utils/clientJourneyPage.js';
import BridalDetails from '../models/BridalDetails.js';

const booking = (over = {}) => ({
  _id: 'b1', bookingNumber: 'TN-101', customerName: 'Fathima Khan', phone: '9876543210', secondaryContact: '', status: 'confirmed',
  selectedDates: ['2026-12-30', '2026-12-31'], address: 'Hilltop Hall', district: 'Kochi', totalPrice: 60000, advanceAmount: 15000,
  bookingItems: [
    { service: 'Bridal', selectedDates: ['2026-12-30'], startTime: '06:30', mapUrl: 'https://maps.app.goo.gl/a', assignedStaff: [], addons: [{ service: 'Second look', persons: 1 }] },
    { service: 'Reception', selectedDates: ['2026-12-31'], startTime: '16:00', assignedStaff: [] },
  ],
  ...over,
});
const typed = {
  days: [
    { day: '2026-12-30', outfit: 'saree', draping: 'yes', getReady: '05:30', outfitNote: 'Red Kanchipuram', place: 'Home', mapUrl: 'https://maps.app.goo.gl/x' },
    { day: '2026-12-31', outfit: 'gown', draping: 'yes', getReady: '15:00' },
    { day: '2027-01-05', outfit: 'gown' },
  ],
  addons: [{ service: 'Second look', from: '12:00', to: '13:00', place: 'Hall' }],
  extraPhone: '98470 12345', extension: 'long', requirements: '  soft   curls ',
};

test('answers: kept clean, only this booking\'s days, draping only with a saree', () => {
  const { answers, error } = parseAnswers(typed, booking());
  assert.equal(error, undefined);
  assert.deepEqual(answers.days.map((d) => [d.day, d.outfit, d.draping]), [['2026-12-30', 'saree', 'yes'], ['2026-12-31', 'gown', '']]);
  assert.equal(answers.extraPhone, '9847012345');
  assert.equal(answers.requirements, 'soft curls');
  assert.deepEqual(answers.addons[0], { service: 'Second look', from: '12:00', to: '13:00', place: 'Hall', mapUrl: '' });
  const odd = parseAnswers({ days: [{ day: '2026-12-30', outfit: 'constructor', getReady: '25:00' }], extension: 'toString' }, booking()).answers;
  assert.deepEqual([odd.days[0].outfit, odd.days[0].getReady, odd.extension], ['', '', '']);
  assert.equal(parseAnswers(null, booking()).answers.days.length, 2);
});

test('answers: a bad link or phone is refused with a clear message', () => {
  assert.match(parseAnswers({ days: [{ day: '2026-12-30', mapUrl: 'javascript:alert(1)' }] }, booking()).error, /Google Maps link/);
  assert.match(parseAnswers({ extraPhone: '12345' }, booking()).error, /phone/);
  assert.equal(cleanLink('javascript:alert(1)'), '');
});

const full = {
  ...typed,
  days: [typed.days[0], { day: '2026-12-31', outfit: 'gown', getReady: '15:00', outfitNote: 'Ivory', place: 'Hotel', mapUrl: 'https://maps.app.goo.gl/y' }],
  addons: [{ ...typed.addons[0], mapUrl: 'https://maps.app.goo.gl/z' }],
};
const allPhotos = (status = 'pending') => ['bride', 'outfit', 'ornaments', 'hair'].map((kind) => ({ _id: kind, kind, url: 'https://x/p.jpg', status }));

test('missing: every field and one photo of each kind is needed', () => {
  assert.equal(missingOf(null, booking()).length, 13);
  const { answers } = parseAnswers(full, booking());
  assert.deepEqual(missingOf({ answers, photos: allPhotos() }, booking()), []);
  assert.deepEqual(missingOf({ answers, photos: [...allPhotos().slice(0, 3), { kind: 'hair', status: 'rejected' }] }, booking()), ['hairstyle photo']);
  const less = (over) => missingOf({ answers: { ...answers, ...over }, photos: allPhotos() }, booking());
  assert.deepEqual(less({ requirements: '' }), ['special requirements']);
  assert.deepEqual(less({ days: [{ ...answers.days[0], draping: '' }, answers.days[1]] }), ['saree draping']);
  assert.deepEqual(less({ days: [answers.days[0], { ...answers.days[1], mapUrl: '' }] }), ['get-ready location']);
  assert.deepEqual(less({ days: [answers.days[0]] }), ['outfit', 'get-ready time', 'get-ready location', 'outfit colour and style'], 'a day added later is asked again');
  assert.equal(shortMissing(missingOf(null, booking())), 'outfit, get-ready time, get-ready location and more');
});

test('verification status: later / not sent / pending / review / verified', () => {
  const { answers } = parseAnswers(full, booking());
  const st = (details, sent = true, today = '2026-12-23') => verificationStatus({ details, booking: booking(), sent, today });
  assert.equal(st(null, false, '2026-11-29'), 'later');
  assert.equal(st(null, false, '2026-11-30'), 'not_sent');
  assert.equal(st(null), 'pending');
  assert.equal(st({ photos: allPhotos() }), 'pending', 'photos alone are not a submission');
  const sub = { submittedAt: new Date(), answers, rev: 1, approvedRev: 0, photos: allPhotos() };
  assert.equal(st(sub), 'review');
  const ok = { ...sub, approvedRev: 1, photos: allPhotos('approved') };
  assert.equal(st(ok), 'verified');
  assert.equal(st({ ...ok, photos: allPhotos('approved').map((p) => (p.kind === 'hair' ? { ...p, status: 'rejected' } : p)) }), 'pending', 'a rejected photo is needed again');
});

test('the artists see only what the CRM approved', () => {
  const { answers } = parseAnswers(typed, booking());
  const photo = (id, status) => ({ _id: id, kind: 'outfit', url: `https://x/${id}.jpg`, status });
  const waiting = { submittedAt: new Date(), answers, rev: 1, approvedRev: 0, approved: null, version: 0, photos: [photo('p1', 'pending'), photo('p2', 'rejected')], voices: [], checks: [] };
  assert.equal(waitingForCrm(waiting), true);
  assert.deepEqual([artistView(waiting).answers, artistView(waiting).photos], [[], []]);
  assert.equal(crmView(waiting, booking()).answersWaiting, true);

  const ok = { ...waiting, approved: answers, approvedRev: 1, version: 2, photos: [photo('p1', 'approved'), photo('p2', 'rejected')], voices: [{ _id: 'v1', url: 'https://x/v.mp3', durationMs: 9000, day: '2026-12-30', byName: 'Asha' }], checks: [{ employeeId: 'e1', name: 'Anu', version: 2, at: new Date() }, { employeeId: 'e2', name: 'Bina', version: 1, at: new Date() }] };
  assert.equal(waitingForCrm(ok), false);
  const a = artistView(ok, 'e1');
  assert.deepEqual(a.photos.map((p) => p.id), ['p1']);
  assert.equal(a.voices[0].dayLabel, 'Wed 30 Dec 2026');
  assert.ok(a.checkedAt);
  assert.equal(artistView(ok, 'e2').checkedAt, null, 'checked an older version: asked again');
  // she changes her answers: the artists keep the approved copy until the CRM approves the new one
  const again = { ...ok, rev: 2, answers: { ...answers, requirements: 'NEW' } };
  assert.equal(waitingForCrm(again), true);
  assert.ok(!JSON.stringify(artistView(again)).includes('NEW'));
});

test('readable lines', () => {
  const { answers } = parseAnswers(typed, booking());
  const g = answerLines(answers);
  assert.deepEqual(g.map((x) => x.title), ['Wed 30 Dec 2026', 'Thu 31 Dec 2026', 'Add-on: Second look', 'General']);
  assert.deepEqual(g[0].rows[1], { label: 'Saree draping', value: 'Needed' });
  assert.deepEqual(answerLines(null), []);
});

test('the page: every booking with its own days, packages, times; nothing unescaped', () => {
  const a = booking({ customerName: '<b>Fathima</b>' });
  const b = booking({ _id: 'b2', selectedDates: ['2027-01-10'], bookingItems: [], service: 'Engagement', address: '<script>x</script>' });
  const { answers } = parseAnswers({ ...typed, requirements: '"><img src=x>' }, a);
  const rows = [a, b].map((x) => ({ booking: x, facts: bookingFacts(x), details: null }));
  rows[0].details = { submittedAt: new Date(), rev: 1, approvedRev: 1, answers, confirmedKey: '2026-12-30', photos: [{ _id: 'p1', kind: 'bride', url: 'https://x/1.jpg', status: 'approved' }] };
  const html = journeyConfirmPage({ bookings: rows, customerName: a.customerName, addonNames: ['Draping "gold"'], supportPhone: '+91 90000 00000' });
  assert.ok(html.includes('Booking 1 of 2') && html.includes('data-booking="b2"') && html.includes('Reception') && html.includes('Engagement'));
  assert.ok(html.includes('Makeup starts 4:00 PM') && html.includes('Add-on: Second look'));
  assert.ok(!html.includes('<img src=x>') && !html.includes('<script>x') && !html.includes('<b>Fathima') && html.includes('Draping &quot;gold&quot;'));
  assert.equal(pageDays(a, null)[0].typed.getReady, '06:30', 'the booked time is filled in for her');
  const js = /<script>([\s\S]*)<\/script>/.exec(html)[1];
  assert.doesNotThrow(() => new Function(js), 'the page script parses');
  assert.ok(js.includes(String.raw`/^https?:\/\/\S+`) && js.includes(String.raw`/\D/g`), 'its patterns survive the template');
  assert.ok(journeyPageGone('<x>').includes('&lt;x&gt;'));
});

test('the record: valid as saved, the token-free defaults', async () => {
  const d = new BridalDetails({ booking: '64b000000000000000000001', answers: parseAnswers(typed, booking()).answers, photos: [{ kind: 'hair', url: 'https://x/1.jpg' }] });
  await d.validate();
  assert.equal(d.photos[0].status, 'pending');
  assert.equal(d.answers.days[0].getReady, '05:30');
});
