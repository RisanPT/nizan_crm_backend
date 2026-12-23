// The day-of work flow's rules (utils/workVisit.js) and the client's instant review page — pure, no database.
//   node --test tests/workVisit.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dayLeads,
  onDayTeam,
  startBlock,
  stageOf,
  checkOtp,
  parseBypass,
  parsePaymentMode,
  parseInstantReview,
  isLowRating,
  durationsOf,
  whatsAppWait,
  usableEmail,
  bookingCanComplete,
  staffView,
  newOtp,
  newToken,
  arrivalEmail,
  reviewEmail,
  OTP_MAX_ATTEMPTS,
} from '../utils/workVisit.js';
import { instantReviewPage, instantReviewGone } from '../utils/instantReviewPage.js';

const A = '64a000000000000000000001'; // lead artist A
const B = '64a000000000000000000002'; // lead artist B
const C = '64a000000000000000000003'; // assistant
const D = '64a000000000000000000004'; // driver

const staff = (id, roleType, name) => ({ employeeId: id, roleType, artistName: name });

// a 3-day wedding: bride package (A lead, C assistant) all days, family package (B) on day 2 only, a driver on the booking
const wedding = {
  _id: 'b1',
  status: 'confirmed',
  selectedDates: ['2026-12-24', '2026-12-25', '2026-12-26'],
  bookingItems: [
    { service: 'Bridal', selectedDates: ['2026-12-24', '2026-12-25', '2026-12-26'], assignedStaff: [staff(C, 'assistant', 'Cee'), staff(A, 'lead', 'Anu')] },
    { service: 'Family', selectedDates: ['2026-12-25'], assignedStaff: [staff(B, 'lead', 'Bina'), staff(D, 'driver', 'Dev')] },
  ],
};

test('leads of a day: one per lead, per package; drivers never; no lead marked → first artist', () => {
  assert.deepEqual(dayLeads(wedding, '2026-12-24').map((l) => l.employeeId), [A]);
  const d2 = dayLeads(wedding, '2026-12-25');
  assert.deepEqual(d2.map((l) => l.employeeId), [A, B]);
  assert.deepEqual(d2[0].packages, ['Bridal']);
  assert.equal(d2[0].name, 'Anu');
  assert.deepEqual(dayLeads(wedding, '2026-12-30'), []);
  const noLead = { status: 'confirmed', selectedDates: ['2026-12-24'], assignedStaff: [staff(D, 'driver', 'Dev'), staff(C, 'assistant', 'Cee')] };
  assert.deepEqual(dayLeads(noLead, '2026-12-24').map((l) => l.employeeId), [C]);
  // the same lead on two packages the same day = one visit
  const two = { status: 'confirmed', selectedDates: ['2026-12-24'], bookingItems: [{ service: 'Bride', assignedStaff: [staff(A, 'lead', 'Anu')] }, { service: 'Mother', assignedStaff: [staff(A, 'lead', 'Anu')] }] };
  const l = dayLeads(two, '2026-12-24');
  assert.equal(l.length, 1);
  assert.deepEqual(l[0].packages, ['Bride', 'Mother']);
});

test('day team: assistants see the day, drivers and other days do not count', () => {
  assert.equal(onDayTeam(wedding, '2026-12-24', C), true);
  assert.equal(onDayTeam(wedding, '2026-12-24', B), false);
  assert.equal(onDayTeam(wedding, '2026-12-25', D), false);
});

test('start window: day before to day after; dead bookings and wrong days refused', () => {
  assert.equal(startBlock(wedding, '2026-12-24', '2026-12-23'), '');
  assert.equal(startBlock(wedding, '2026-12-24', '2026-12-24'), '');
  assert.equal(startBlock(wedding, '2026-12-24', '2026-12-25'), '');
  assert.match(startBlock(wedding, '2026-12-24', '2026-12-22'), /day before/);
  assert.match(startBlock(wedding, '2026-12-24', '2026-12-26'), /over/);
  assert.match(startBlock(wedding, '2026-12-27', '2026-12-27'), /not a day/);
  assert.match(startBlock({ ...wedding, status: 'Cancelled' }, '2026-12-24', '2026-12-24'), /cancelled/);
  assert.match(startBlock({ ...wedding, status: 'postponed' }, '2026-12-24', '2026-12-24'), /postponed/);
  assert.match(startBlock(null, '2026-12-24', '2026-12-24'), /not found/);
});

test('stages follow the times', () => {
  assert.equal(stageOf(null), 'not_started');
  assert.equal(stageOf({ tripStartedAt: 1 }), 'on_the_way');
  assert.equal(stageOf({ tripStartedAt: 1, arrivedAt: 2 }), 'working');
  assert.equal(stageOf({ arrivedAt: 2, completeRequestedAt: 3 }), 'review_pending');
  assert.equal(stageOf({ arrivedAt: 2, completeRequestedAt: 3, closedAt: 4 }), 'done');
});

test('codes: 4 digits, right / wrong / locked / expired', () => {
  for (let i = 0; i < 50; i++) assert.match(newOtp(), /^\d{4}$/);
  assert.match(newToken(), /^[a-f0-9]{48}$/);
  const now = new Date('2026-12-24T05:00:00Z');
  const gate = { otp: '0427', expiresAt: new Date(now.getTime() + 3600e3), attempts: 0 };
  assert.equal(checkOtp(gate, '0427', now).ok, true);
  assert.equal(checkOtp(gate, ' 04 27 ', now).ok, true);
  assert.match(checkOtp(gate, '12', now).error, /4-digit/);
  const wrong = checkOtp(gate, '1111', now);
  assert.equal(wrong.ok, false);
  assert.equal(wrong.set.attempts, 1);
  const fifth = checkOtp({ ...gate, attempts: OTP_MAX_ATTEMPTS - 1 }, '1111', now);
  assert.equal(fifth.locked, true);
  assert.ok(fifth.set.lockedUntil > now);
  // locked: even the right code waits
  assert.match(checkOtp({ ...gate, lockedUntil: fifth.set.lockedUntil }, '0427', now).error, /Try again in 10 min/);
  assert.match(checkOtp({ ...gate, expiresAt: new Date(now.getTime() - 1) }, '0427', now).error, /expired/);
  assert.match(checkOtp({}, '0427', now).error, /No code/);
});

test('bypass needs a known reason; Other needs words', () => {
  assert.deepEqual(parseBypass({ reason: 'no_mobile' }), { reason: 'no_mobile', note: '' });
  assert.deepEqual(parseBypass({ reason: 'trust', note: '  aunt  refused ' }), { reason: 'trust', note: 'aunt refused' });
  assert.match(parseBypass({ reason: 'other' }).error, /Type/);
  assert.equal(parseBypass({ reason: 'other', note: 'phone dead' }).reason, 'other');
  assert.match(parseBypass({ reason: 'whatever' }).error, /reason/);
});

test('payment mode and instant review answers', () => {
  assert.equal(parsePaymentMode('cash'), 'cash');
  assert.equal(parsePaymentMode('later'), 'later');
  assert.equal(parsePaymentMode('card'), '');
  assert.match(parseInstantReview({ artistRating: 5 }).error, /both/);
  assert.match(parseInstantReview({ artistRating: 6, makeupRating: 5 }).error, /both/);
  assert.deepEqual(parseInstantReview({ artistRating: '4', makeupRating: 5, note: ' nice ' }), { artistRating: 4, makeupRating: 5, note: 'nice' });
  assert.equal(parseInstantReview({ artistRating: 5, makeupRating: 5, note: 'x'.repeat(2000) }).note.length, 1000);
  assert.equal(isLowRating({ artistRating: 5, makeupRating: 3 }), true);
  assert.equal(isLowRating({ artistRating: 4, makeupRating: 4 }), false);
});

test('durations: travel, work, closing; started at the venue = travel unknown', () => {
  const t = (m) => new Date(Date.UTC(2026, 11, 24, 4, m));
  assert.deepEqual(durationsOf({ tripStartedAt: t(0), arrivedAt: t(40), completeRequestedAt: t(190), closedAt: t(195) }), { travelMs: 40 * 60e3, workMs: 150 * 60e3, closingMs: 5 * 60e3 });
  assert.equal(durationsOf({ startedAtVenue: true, tripStartedAt: t(0), arrivedAt: t(1) }).travelMs, null);
  assert.deepEqual(durationsOf({ tripStartedAt: t(0) }), { travelMs: null, workMs: null, closingMs: null });
});

test('WhatsApp cooldown is 2 minutes', () => {
  const now = new Date('2026-12-24T05:00:00Z');
  assert.equal(whatsAppWait(null, now), 0);
  assert.equal(whatsAppWait(new Date(now.getTime() - 30e3), now), 90);
  assert.equal(whatsAppWait(new Date(now.getTime() - 121e3), now), 0);
});

test('emails: placeholder and broken ones are not used', () => {
  assert.equal(usableEmail('bride@gmail.com'), 'bride@gmail.com');
  assert.equal(usableEmail('anu-98@placeholder.local'), '');
  assert.equal(usableEmail('not an email'), '');
  assert.equal(usableEmail(''), '');
});

test('the booking completes only on its last day, when every lead of that day is done', () => {
  const v = (id, day, closed = true) => ({ leadId: id, day, closedAt: closed ? new Date() : null });
  assert.equal(bookingCanComplete(wedding, '2026-12-24', [v(A, '2026-12-24')]), false); // day 1 of 3
  assert.equal(bookingCanComplete(wedding, '2026-12-26', [v(A, '2026-12-26', false)]), false);
  assert.equal(bookingCanComplete(wedding, '2026-12-26', [v(A, '2026-12-26')]), true);
  // two leads on one last day: both must be done
  const oneDay = { status: 'confirmed', selectedDates: ['2026-12-25'], bookingItems: wedding.bookingItems.map((i) => ({ ...i, selectedDates: ['2026-12-25'] })) };
  assert.equal(bookingCanComplete(oneDay, '2026-12-25', [v(A, '2026-12-25')]), false);
  assert.equal(bookingCanComplete(oneDay, '2026-12-25', [v(A, '2026-12-25'), v(B, '2026-12-25')]), true);
});

test('staff view never carries the codes or the token', () => {
  const visit = {
    _id: 'v1',
    day: '2026-12-24',
    leadId: A,
    leadName: 'Anu',
    tripStartedAt: new Date(),
    arrivalGate: { otp: '1234', attempts: 0 },
    completionGate: { otp: '5678' },
    reviewToken: 'a'.repeat(48),
    arrivalBypass: { reason: 'trust', note: 'x' },
    arrivedAt: new Date(),
  };
  const view = staffView(visit);
  const json = JSON.stringify(view);
  assert.ok(!json.includes('1234') && !json.includes('5678') && !json.includes('aaaa'));
  assert.equal(view.stage, 'working');
  assert.equal(view.arrivalBy, 'bypass');
  assert.equal(view.arrivalBypass.label, 'Trust issue');
  const empty = staffView(null, { lead: { employeeId: A, name: 'Anu', packages: ['Bridal'] } });
  assert.equal(empty.stage, 'not_started');
  assert.equal(empty.leadName, 'Anu');
});

test('client emails carry the code / link and escape names', () => {
  const a = arrivalEmail({ customerName: 'Fathima <b>K</b>', artistName: 'Anu', otp: '0427' });
  assert.match(a.subject, /0427/);
  assert.ok(a.html.includes('0427') && a.html.includes('Fathima') && !a.html.includes('<b>K'));
  const r = reviewEmail({ customerName: 'Fathima', artistName: 'Anu', url: 'https://api.example/api/work-visits/review/abc' });
  assert.ok(r.html.includes('https://api.example/api/work-visits/review/abc'));
});

test('instant review page: form, then the code, then thank-you', () => {
  const base = { leadName: 'Anu <script>', completionGate: { otp: '5678' }, review: {} };
  const form = instantReviewPage({ visit: base, customerName: 'Fathima K' });
  assert.ok(form.includes('Your artist') && form.includes('Your makeup') && form.includes('Submit review'));
  assert.ok(!form.includes('5678'), 'the code is not on the page before the review');
  assert.ok(!form.includes('Anu <script>'));
  const code = instantReviewPage({ visit: { ...base, review: { submittedAt: new Date() } }, customerName: 'Fathima' });
  assert.ok(code.includes('5678'));
  const done = instantReviewPage({ visit: { ...base, closedAt: new Date(), review: { submittedAt: new Date() } }, customerName: 'Fathima' });
  assert.ok(done.includes('Thank you') && !done.includes('5678'));
  assert.ok(instantReviewGone('This link is not valid.').includes('not valid'));
});
