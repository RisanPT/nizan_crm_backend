// The bot's availability decision: node --test tests/botAvailability.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { bookingRoute } from '../utils/bookingWindow.js';
import { decideAvailability, heldPlaces } from '../utils/botAvailability.js';
import { holdHalves } from '../utils/websiteAvailability.js';

const route = (eventDate, windowDays = 120) => bookingRoute({ eventDate, today: '2026-12-08', windowDays });
const room = { capacity: 6, booked: 2, blocked: false };

test('a far date with room is bookable and says how many places are free', () => {
  assert.deepEqual(decideAvailability({ route: route('2027-07-01'), capacity: room }), { bookable: true, reason: 'inside_ai_window', freeCapacity: 4 });
});

test('a date nearer than the window is the sales team\'s even when the day is empty', () => {
  const d = decideAvailability({ route: route('2027-01-20'), capacity: room });
  assert.equal(d.bookable, false);
  assert.equal(d.reason, 'short_notice');
  assert.equal(d.freeCapacity, 4);
});

test('the window is the market\'s: 117 days makes a date 118 days away the AI\'s, 120 does not', () => {
  assert.equal(decideAvailability({ route: route('2027-04-05', 117), capacity: room }).bookable, true);
  assert.equal(decideAvailability({ route: route('2027-04-05', 120), capacity: room }).bookable, false);
});

test('a full day, a blocked day and held places stop it, and the reasons say which', () => {
  assert.deepEqual(decideAvailability({ route: route('2027-07-01'), capacity: { capacity: 6, booked: 6, blocked: false } }), { bookable: false, reason: 'day_full', freeCapacity: 0 });
  assert.deepEqual(decideAvailability({ route: route('2027-07-01'), capacity: { capacity: 6, booked: 1, blocked: true } }), { bookable: false, reason: 'date_blocked', freeCapacity: 0 });
  assert.equal(decideAvailability({ route: route('2027-07-01'), capacity: room, held: 4 }).bookable, false);
  assert.equal(decideAvailability({ route: route('2027-07-01'), capacity: room, held: 3 }).freeCapacity, 1);
});

test('no date means ask for it; a past date is the sales team\'s; free capacity is never below zero', () => {
  assert.deepEqual(decideAvailability({ route: route(''), capacity: null }), { bookable: false, reason: 'missing_date', freeCapacity: null });
  assert.equal(decideAvailability({ route: route('2026-12-01'), capacity: room }).reason, 'past_date');
  assert.equal(decideAvailability({ route: route('2027-07-01'), capacity: { capacity: 2, booked: 5, blocked: false } }).freeCapacity, 0);
});

test('held places count as the website calendar counts them: a full-day hold takes both halves', () => {
  assert.equal(heldPlaces([{ slot: 'Morning' }, { slot: 'evening' }, { slot: 'Full day' }], holdHalves), 4);
  assert.equal(heldPlaces([], holdHalves), 0);
});
