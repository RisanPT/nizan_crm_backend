// The client's journey messages (utils/clientJourney.js, the confirm page, the switches) — pure, no database.
//   node --test tests/clientJourney.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  journeyEligible,
  firstEventDay,
  startTimeOn,
  eventStartAt,
  inSendingHours,
  verificationDue,
  greetingDue,
  bookingFacts,
  templateParams,
  reminderDue,
  scanWindow,
} from '../utils/clientJourney.js';
import { journeyConfig, runClientJourney } from '../services/clientJourney.js';

const ist = (s) => new Date(`${s}+05:30`); // '2026-12-01T10:00:00' IST

const staff = (id, roleType, name) => ({ employeeId: id, roleType, artistName: name });
const booking = (over = {}) => ({
  _id: 'b1',
  bookingNumber: 'TN-101',
  customerName: 'Fathima Khan',
  email: 'f@example.com',
  phone: '9876543210',
  status: 'Confirmed',
  createdAt: ist('2026-10-01T12:00:00'),
  selectedDates: ['2026-12-30', '2026-12-31'],
  serviceStart: ist('2026-12-30T07:00:00'),
  address: 'Hilltop Hall',
  district: 'Kochi',
  totalPrice: 60000,
  advanceAmount: 15000,
  discountAmount: 5000,
  bookingItems: [
    { service: 'Bridal', selectedDates: ['2026-12-30', '2026-12-31'], startTime: '06:30', assignedStaff: [staff('a', 'lead', 'Anu'), staff('c', 'assistant', 'Cee'), staff('d', 'driver', 'Dev')], addons: [{ service: 'Draping', persons: 2, amount: 1 }] },
    { service: 'Family', selectedDates: ['2026-12-31'], startTime: '08:00', assignedStaff: [staff('b', 'lead', 'Bina')] },
  ],
  ...over,
});

test('who gets messages: confirmed, paying, with a day (old bookings without an email too)', () => {
  assert.equal(journeyEligible(booking()), true);
  assert.equal(journeyEligible(booking({ status: 'pending' })), false);
  assert.equal(journeyEligible(booking({ status: 'postponed' })), false);
  assert.equal(journeyEligible(booking({ status: 'cancelled' })), false);
  assert.equal(journeyEligible(booking({ legacyBooking: true })), true);
  assert.equal(journeyEligible(booking({ workType: 'complimentary' })), false);
  assert.equal(journeyEligible(null), false);
});

test('first day and start time: the earliest fixed package time that day', () => {
  const b = booking();
  assert.equal(firstEventDay(b), '2026-12-30');
  assert.equal(startTimeOn(b, '2026-12-30'), '06:30');
  assert.equal(startTimeOn(b, '2026-12-31'), '06:30');
  const unfixed = booking({ bookingItems: [{ service: 'Bridal', timeNotFixed: true, assignedStaff: [] }], serviceStart: null });
  assert.equal(startTimeOn(unfixed, '2026-12-30'), '');
  assert.equal(eventStartAt(unfixed).toISOString(), ist('2026-12-30T09:00:00').toISOString(), 'unfixed counts as 9 AM');
  // a booking without packages: its own start on that day
  const plain = { status: 'confirmed', selectedDates: ['2026-12-30'], serviceStart: ist('2026-12-30T10:15:00') };
  assert.equal(startTimeOn(plain, '2026-12-30'), '10:15');
});

test('sending hours: 9 AM to 9 PM IST', () => {
  assert.equal(inSendingHours(ist('2026-12-01T08:59:00')), false);
  assert.equal(inSendingHours(ist('2026-12-01T09:00:00')), true);
  assert.equal(inSendingHours(ist('2026-12-01T20:59:00')), true);
  assert.equal(inSendingHours(ist('2026-12-01T21:00:00')), false);
});

test('verification: from T-30; at once when booked closer; never on the day; go-live gate', () => {
  const b = booking();
  assert.equal(verificationDue(b, ist('2026-11-29T10:00:00'), '2026-11-01').reason, 'too early');
  const d = verificationDue(b, ist('2026-11-30T10:00:00'), '2026-11-01');
  assert.equal(d.due, true);
  assert.equal(d.key, '2026-12-30');
  assert.equal(verificationDue(b, ist('2026-12-30T08:00:00'), '').reason, 'event today or past');
  // T-30 fell before go-live → never (no bulk on switch-on)
  assert.equal(verificationDue(b, ist('2026-12-10T10:00:00'), '2026-12-05').reason, 'before go-live');
  // booked after go-live, 10 days ahead → due at once
  const late = booking({ createdAt: ist('2026-12-20T11:00:00') });
  assert.equal(verificationDue(late, ist('2026-12-20T12:00:00'), '2026-12-05').due, true);
  // a new first day = a new key (the "updated" message)
  assert.equal(verificationDue(booking({ selectedDates: ['2027-01-05'], bookingItems: [] }), ist('2026-12-20T12:00:00'), '').key, '2027-01-05');
  assert.equal(verificationDue(booking({ status: 'cancelled' }), ist('2026-12-20T12:00:00'), '').due, false);
});

test('greeting: inside 48 h of the first start, not in the last 6 h, go-live gate', () => {
  const b = booking(); // starts 30 Dec 06:30 IST
  assert.equal(greetingDue(b, ist('2026-12-28T06:00:00'), '').reason, 'too early');
  assert.equal(greetingDue(b, ist('2026-12-28T06:30:00'), '').due, true);
  assert.equal(greetingDue(b, ist('2026-12-29T21:00:00'), '').due, true);
  assert.equal(greetingDue(b, ist('2026-12-30T01:00:00'), '').reason, 'too close');
  assert.equal(greetingDue(b, ist('2026-12-29T10:00:00'), '2026-12-29').reason, 'before go-live');
  // booked 30 h before: due at once (became due at its creation, after go-live)
  const late = booking({ createdAt: ist('2026-12-29T00:30:00') });
  assert.equal(greetingDue(late, ist('2026-12-29T10:00:00'), '2026-12-29').due, true);
});

test('facts: dates, packages, add-ons, venue, leads (no drivers), money', () => {
  const f = bookingFacts(booking());
  assert.equal(f.schedule.length, 2);
  assert.equal(f.schedule[0].time, '6:30 AM');
  assert.deepEqual(f.schedule[1].packages, ['Bridal', 'Family']);
  assert.equal(f.packagesText, 'Bridal, Family');
  assert.deepEqual(f.addons, ['Draping × 2']);
  assert.equal(f.venue, 'Hilltop Hall, Kochi');
  assert.equal(f.leadsText, 'Anu, Bina');
  assert.equal(f.teamText, 'Anu, Cee, Bina');
  assert.equal(f.balance, '₹40,000');
  assert.equal(f.discount, '₹5,000');
  const none = bookingFacts(booking({ bookingItems: [{ service: 'Bridal', assignedStaff: [] }] }));
  assert.equal(none.leadsText, 'will be confirmed soon');
  assert.equal(none.artistsAssigned, false);
});

test('template values: never empty, never multi-line, updated marked', () => {
  const b = booking();
  const facts = bookingFacts(b);
  const p = templateParams('verification', { booking: b, facts, token: 't'.repeat(48), updated: true });
  assert.equal(p.bodyParams.length, 2);
  assert.equal(p.bodyParams[0], 'Fathima');
  assert.match(p.bodyParams[1], /^\(updated\) TN-101 · Wed 30 Dec 2026/);
  assert.deepEqual(p.buttonParams, ['t'.repeat(48)]);
  for (const kind of ['greeting', 'on_the_way', 'work_started', 'work_completed']) {
    const q = templateParams(kind, { booking: b, facts, artistName: '', time: '' });
    assert.ok(q.bodyParams.every((x) => x && !/\n/.test(x)), kind);
  }
});

test('reminder: 7 to 2 days before, at least 3 days after the verification', () => {
  const b = booking(); // first day 30 Dec
  const sent = ist('2026-12-01T10:00:00');
  assert.equal(reminderDue(b, ist('2026-12-22T10:00:00'), sent).reason, 'too early');
  assert.equal(reminderDue(b, ist('2026-12-23T10:00:00'), sent).due, true);
  assert.equal(reminderDue(b, ist('2026-12-28T10:00:00'), sent).due, true);
  assert.equal(reminderDue(b, ist('2026-12-29T10:00:00'), sent).reason, 'too close');
  assert.equal(reminderDue(b, ist('2026-12-24T10:00:00'), null).reason, 'verification not sent');
  assert.equal(reminderDue(b, ist('2026-12-24T10:00:00'), ist('2026-12-22T10:00:00')).reason, 'just sent');
  const p = templateParams('details_reminder', { booking: b, facts: bookingFacts(b), token: 'x', missing: ['outfit', 'photos'] });
  assert.deepEqual(p, { bodyParams: ['Fathima', 'Wed 30 Dec 2026', 'outfit, photos'], buttonParams: ['x'] });
});

test('switches: off by default; go-live and each WhatsApp separately', async () => {
  const keep = { ...process.env };
  try {
    delete process.env.CLIENT_JOURNEY_FROM;
    const off = journeyConfig();
    assert.equal(off.goLive, '');
    assert.equal(off.whatsapp.verification.enabled, false);
    assert.equal(off.whatsapp.greeting.template, 'event_greeting');
    // off → the run does nothing (and touches no database)
    assert.deepEqual(await runClientJourney({ now: ist('2026-12-20T10:00:00') }), { checked: 0, verification: 0, details_reminder: 0, greeting: 0, failed: 0, skippedHours: false });
    process.env.CLIENT_JOURNEY_FROM = '2026-12-20';
    process.env.CJ_WHATSAPP_WORK_STARTED = 'true';
    process.env.CJ_TEMPLATE_GREETING = 'greet_v2';
    const on = journeyConfig();
    assert.equal(on.goLive, '2026-12-20');
    assert.equal(on.whatsapp.work_started.enabled, true);
    assert.equal(on.whatsapp.on_the_way.enabled, false);
    assert.equal(on.whatsapp.greeting.template, 'greet_v2');
    // at night the run stops before the database
    assert.equal((await runClientJourney({ now: ist('2026-12-20T23:00:00') })).skippedHours, true);
  } finally {
    process.env = keep;
  }
  assert.deepEqual(scanWindow(ist('2026-12-20T10:00:00')), { from: '2026-12-20', to: '2027-01-20' });
});
