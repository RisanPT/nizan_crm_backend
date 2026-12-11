// Who handles a date: the AI (event at least the window away) or the sales team, and the grandfathered quote: node --test tests/bookingWindow.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { bookingRoute, daysBetween } from '../utils/bookingWindow.js';

const TODAY = '2026-12-01';
const quote = (extra = {}) => ({ issuedOn: '2026-12-01', validUntil: '2026-12-04', eventDate: '2027-04-01', changed: false, ...extra });

test('daysBetween counts whole days and refuses things that are not dates', () => {
  assert.equal(daysBetween('2026-12-01', '2027-03-31'), 120);
  assert.equal(daysBetween('2026-12-01', '2026-12-01'), 0);
  assert.equal(daysBetween('2026-12-01', '2026-11-30'), -1);
  assert.equal(daysBetween('2026-12-01', '2027-02-31'), null);
  assert.equal(daysBetween('2026-12-01', ''), null);
  assert.equal(daysBetween(undefined, '2027-01-01'), null);
  assert.equal(daysBetween('2024-02-28', '2024-03-01'), 2); // a leap year
});

test('exactly the window away goes to the AI; one day less goes to sales', () => {
  assert.deepEqual(bookingRoute({ eventDate: '2027-03-31', today: TODAY, windowDays: 120 }), { route: 'ai', reason: 'inside_ai_window', daysAhead: 120 });
  const near = bookingRoute({ eventDate: '2027-03-30', today: TODAY, windowDays: 120 });
  assert.equal(near.route, 'sales');
  assert.equal(near.reason, 'short_notice');
  assert.equal(near.daysAhead, 119);
});

test('the window is a setting: a smaller number lets the AI take nearer dates, a larger one fewer', () => {
  assert.equal(bookingRoute({ eventDate: '2027-02-15', today: TODAY, windowDays: 60 }).route, 'ai');
  assert.equal(bookingRoute({ eventDate: '2027-02-15', today: TODAY, windowDays: 90 }).route, 'sales');
  assert.equal(bookingRoute({ eventDate: '2027-04-15', today: TODAY, windowDays: 180 }).route, 'sales');
});

test('no usable date: the agent asks for it; a past date goes to sales', () => {
  for (const eventDate of ['', undefined, null, 'soon', '2027-13-01']) {
    assert.equal(bookingRoute({ eventDate, today: TODAY, windowDays: 120 }).route, 'ask_date', String(eventDate));
  }
  const past = bookingRoute({ eventDate: '2026-11-20', today: TODAY, windowDays: 120 });
  assert.equal(past.route, 'sales');
  assert.equal(past.reason, 'past_date');
});

test('a quote made while the date was far enough stays bookable for its days, even at 117 days', () => {
  // Made on 2026-12-01 for 2027-04-01 (121 days). On 2026-12-04 the date is 118 days away: inside the window, but the quote is still valid.
  const r = bookingRoute({ eventDate: '2027-04-01', today: '2026-12-04', windowDays: 120, quote: quote() });
  assert.equal(r.route, 'ai_on_existing_quote');
  assert.equal(r.daysAhead, 118);
});

test('the quote stops counting when it expires, was changed, is for another date or was made too late', () => {
  const base = { eventDate: '2027-04-01', windowDays: 120 };
  assert.equal(bookingRoute({ ...base, today: '2026-12-05', quote: quote() }).reason, 'short_notice_quote_expired_or_changed'); // expired a day ago
  assert.equal(bookingRoute({ ...base, today: '2026-12-03', quote: quote({ changed: true }) }).route, 'sales'); // package or add-on changed
  assert.equal(bookingRoute({ ...base, today: '2026-12-03', quote: quote({ eventDate: '2027-04-02' }) }).route, 'sales'); // another date
  assert.equal(bookingRoute({ ...base, today: '2026-12-03', quote: quote({ issuedOn: '2026-12-03' }) }).route, 'sales'); // made at 119 days
});

test('on the last valid day the quote still works', () => {
  assert.equal(bookingRoute({ eventDate: '2027-04-01', today: '2026-12-04', windowDays: 120, quote: quote() }).route, 'ai_on_existing_quote');
});

test('a date far enough away is the AI\'s whatever the quote says', () => {
  assert.equal(bookingRoute({ eventDate: '2027-06-01', today: TODAY, windowDays: 120, quote: quote({ changed: true }) }).route, 'ai');
});
