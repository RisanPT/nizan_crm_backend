// Pure unit tests: node --test tests/bookingIntel.test.js
// Booking intelligence rules (utils/bookingIntel.js) and who may use it (utils/bookingIntelAccess.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chanceOf, compareKeys, daysBetween, deadSlotCandidates, teamSlotsInQuietRegions, DEFAULT_INTEL_SETTINGS, expectedOf, isDatedLead, isQuietDay, istDay, lateFreedCandidates, leadRankKey,
  learnRates, levelOf, normalizeIntelSettings, offerable, windowOf,
  initialsOf, isInfluencerBooking, isRepeatBooking, phoneKey, phoneVariants, workStatusOf,
  atRiskOf, averageWorkValue, matchLeadsToSlot, resultsByWeek, weekStartOf, workCountOf,
} from '../utils/bookingIntel.js';
import { mayActOnBookingIntel, mayEditBookingIntel, mayViewBookingIntel, ownLeadsOnly } from '../utils/bookingIntelAccess.js';

const S = normalizeIntelSettings({});

test('settings: defaults kept, values clamped, windows kept in order', () => {
  assert.equal(S.quietShare, 0.6);
  assert.deepEqual(S.rates, { Hot: 0.5, Warm: 0.25, Nurture: 0.1, Cold: 0 });
  const odd = normalizeIntelSettings({ quietShare: 7, lastMinuteDays: 20, actDays: 10, watchDays: 5, rates: { Hot: 2 }, alertsOn: 'yes' });
  assert.equal(odd.quietShare, 1);
  assert.equal(odd.rates.Hot, 1);
  assert.ok(odd.lastMinuteDays < odd.actDays && odd.actDays < odd.watchDays);
  assert.equal(odd.alertsOn, true);
});

test('windows: last-minute 0–7, act 8–30, watch 31–60, later beyond, past before today', () => {
  assert.deepEqual([-1, 0, 7, 8, 30, 31, 60, 61].map((d) => windowOf(d, S)), ['past', 'last_minute', 'last_minute', 'act', 'act', 'watch', 'watch', 'later']);
  assert.equal(daysBetween('2026-12-02', '2026-12-14'), 12);
  assert.equal(istDay('2026-02-13T19:00:00Z'), '2026-02-14', 'IST midnight edge: 00:30 IST on 14 Feb is 14 Feb');
});

test('levels: quiet, open, filling, last slots, full, overflow, closed', () => {
  assert.equal(levelOf({ planned: 9, booked: 2 }, S), 'quiet');
  assert.equal(levelOf({ planned: 10, booked: 5 }, S), 'open');
  assert.equal(levelOf({ planned: 10, booked: 6 }, S), 'filling');
  assert.equal(levelOf({ planned: 9, booked: 8 }, S), 'last_slots', 'only 1 free');
  assert.equal(levelOf({ planned: 6, booked: 4 }, S), 'last_slots', '2 free and under the quiet share');
  assert.equal(levelOf({ planned: 9, booked: 9 }, S), 'full');
  assert.equal(levelOf({ planned: 9, booked: 9, expected: 11 }, S), 'overflow', 'full and more expected');
  assert.equal(levelOf({ planned: 9, booked: 10 }, S), 'overflow');
  assert.equal(levelOf({ planned: 0, booked: 0 }, S), 'closed');
  assert.equal(levelOf({ planned: 3, booked: 0 }, S), 'quiet', 'one free team is a quiet day, not "last slots"');
});

test('B1: Ernakulam, one team on leave: 6 + 3 planned, 5 + 3 booked → last slots', () => {
  assert.equal(levelOf({ planned: 9, booked: 8 }, S), 'last_slots');
});

test('quiet day: ≥ 60% free within 45 days, or ≥ 50% within 14', () => {
  assert.equal(isQuietDay({ planned: 9, booked: 2 }, 37, S), true, 'B3: 78% free 37 days out');
  assert.equal(isQuietDay({ planned: 9, booked: 2 }, 50, S), false, 'too far to call');
  assert.equal(isQuietDay({ planned: 10, booked: 5 }, 10, S), true, '50% within 14 days');
  assert.equal(isQuietDay({ planned: 10, booked: 5 }, 20, S), false);
  assert.equal(isQuietDay({ planned: 0, booked: 0 }, 5, S), false);
});

test('dated leads: an enquiry date on the day she came in, or marked unknown, is no date', () => {
  assert.equal(isDatedLead({ enquiryDate: '2026-02-14T00:00:00+05:30', leadDate: '2026-12-01T10:00:00+05:30' }), true);
  assert.equal(isDatedLead({ enquiryDate: '2026-12-01T12:00:00+05:30', leadDate: '2026-12-01T10:00:00+05:30' }), false, 'B5: the "today" default');
  assert.equal(isDatedLead({ enquiryDate: '2026-02-14T00:00:00+05:30', leadDate: '2026-12-01T10:00:00+05:30', enquiryDateKnown: false }), false);
  assert.equal(isDatedLead({ createdAt: '2026-12-01T10:00:00+05:30' }), false);
});

test('chance and expected: by priority (no priority = Warm); learned only with enough leads', () => {
  assert.equal(chanceOf({ priority: 'Hot' }), 0.5);
  assert.equal(chanceOf({}), 0.25);
  assert.equal(expectedOf(5, 1.75), 6.8);
  const { rates, learned } = learnRates([{ priority: 'Hot', n: 40, converted: 18 }, { priority: 'Cold', n: 10, converted: 1 }], S);
  assert.equal(rates.Hot, 0.45);
  assert.equal(rates.Cold, 0, 'too few Cold leads: the default stays');
  assert.deepEqual(learned, { Hot: 40 });
});

const gridDay = {
  day: '2026-12-20',
  blocked: false,
  all: { morning: { planned: 4, booked: 1, free: 3 }, evening: { planned: 2, booked: 2, free: 0 } },
  regions: [
    { regionId: 'r1', regionName: 'Kerala North', morning: { planned: 4, booked: 1, free: 3 }, evening: { planned: 2, booked: 2, free: 0 }, total: { planned: 6, booked: 3, free: 3 } },
    { regionId: 'r2', regionName: 'Kerala South', morning: { planned: 2, booked: 0, free: 2 }, evening: { planned: 1, booked: 0, free: 1 }, total: { planned: 3, booked: 0, free: 3 } },
  ],
  teams: [
    { id: 't1', name: 'Team Irfana', regionId: 'r1', regionName: 'Kerala North', morning: { of: 2, used: 1, free: 1 }, evening: { of: 1, used: 1, free: 0 } },
    { id: 't2', name: 'Team Sandra', regionId: 'r2', regionName: 'Kerala South', morning: { of: 2, used: 0, free: 2 }, evening: { of: 1, used: 0, free: 1 } },
  ],
};

test('dead slots: free team slots within 30 days, quiet regions — one record key each; a quiet region\'s team slots fold into it', () => {
  const c = deadSlotCandidates(gridDay, 18, S);
  assert.deepEqual(c.filter((x) => x.kind === 'team_slot').map((x) => x.key), ['2026-12-20|team|t1|morning'], 'Team Sandra is in quiet Kerala South');
  assert.deepEqual([...teamSlotsInQuietRegions(gridDay, 18, S)], ['2026-12-20|team|t2|morning', '2026-12-20|team|t2|evening']);
  assert.deepEqual(c.filter((x) => x.kind === 'quiet_day').map((x) => [x.regionName, x.free]), [['Kerala South', 3]]);
  assert.equal(c[0].window, 'act');
  assert.equal(deadSlotCandidates(gridDay, 40, S).filter((x) => x.kind === 'team_slot').length, 0, 'team slots wait until 30 days out');
  assert.equal(deadSlotCandidates({ ...gridDay, blocked: true }, 5, S).length, 0);
});

test('late-freed: freed ≤ 21 days before, still free in its region; hot within 7', () => {
  const days = new Map([[gridDay.day, gridDay]]);
  const freed = [
    { _id: 'f1', day: '2026-12-20', half: 'morning', regionId: 'r1', leadDays: 12 },
    { _id: 'f2', day: '2026-12-20', half: 'evening', regionId: 'r1', leadDays: 12 }, // the evening is full again
    { _id: 'f3', day: '2026-12-20', half: 'morning', regionId: 'r2', leadDays: 40 }, // freed early: not "late"
  ];
  const c = lateFreedCandidates(freed, days, '2026-12-14', S);
  assert.deepEqual(c.map((x) => [x.key, x.hot]), [['2026-12-20|late|f1', true]]);
});

test('worklist order (the Sales guide\'s routine): a slot freed late, a Hot lead on a last-slots date, then the nearer window, the emptier date, hotter, longest without contact', () => {
  const rows = [
    { id: 'far-quiet', daysOut: 40, level: 'quiet', priority: 'Hot' },
    { id: 'near-filling', daysOut: 10, level: 'filling', priority: 'Hot' },
    { id: 'near-quiet-warm', daysOut: 12, level: 'quiet', priority: 'Warm' },
    { id: 'near-quiet-hot', daysOut: 12, level: 'quiet', priority: 'Hot' },
    { id: 'freed', daysOut: 50, level: 'open', priority: 'Cold', lateFreed: true },
    { id: 'hot-last-slots', daysOut: 25, level: 'last_slots', priority: 'Hot' },
    { id: 'warm-last-slots', daysOut: 3, level: 'last_slots', priority: 'Warm' },
  ];
  const sorted = [...rows].sort((a, b) => compareKeys(leadRankKey(a, S), leadRankKey(b, S))).map((r) => r.id);
  assert.deepEqual(sorted, ['freed', 'hot-last-slots', 'warm-last-slots', 'near-quiet-hot', 'near-quiet-warm', 'near-filling', 'far-quiet']);
});

test('offer cooldown: not offered again within 3 days', () => {
  const now = new Date('2026-12-10T10:00:00Z');
  assert.equal(offerable({ intelLastOfferedAt: '2026-12-08T10:00:00Z' }, now, S), false);
  assert.equal(offerable({ intelLastOfferedAt: '2026-12-07T09:00:00Z' }, now, S), true);
  assert.equal(offerable({}, now, S), true);
});

test('access: sales, CRM, artist head, marketing see and act; HR sees; the sales manager edits; executives work only their own leads', () => {
  const u = (role, extra = {}) => ({ role, ...extra });
  assert.ok(['sales', 'sales_manager', 'crm', 'artist_head', 'marketing_manager', 'hr', 'manager', 'ceo'].every((r) => mayViewBookingIntel(u(r))));
  assert.equal(mayViewBookingIntel(u('artist')), false);
  assert.equal(mayViewBookingIntel(u('accounts')), false);
  assert.equal(mayActOnBookingIntel(u('hr')), false);
  assert.equal(mayActOnBookingIntel(u('sales_executive')), true);
  assert.equal(mayEditBookingIntel(u('sales_manager')), true);
  assert.equal(mayEditBookingIntel(u('sales')), false);
  assert.equal(mayEditBookingIntel(u('crm_manager')), true);
  assert.equal(ownLeadsOnly(u('sales_executive')), true);
  assert.equal(ownLeadsOnly(u('sales_manager')), false);
  assert.equal(ownLeadsOnly(u('crm')), false);
});

test('defaults are frozen (nothing changes them by accident)', () => {
  assert.throws(() => {
    'use strict';
    DEFAULT_INTEL_SETTINGS.quietShare = 0.1;
  });
});

test('the calendar\'s works: one client by phone (any spacing / +91), repeat only after her first booking', () => {
  assert.equal(phoneKey('+91 98954 00001'), '9895400001');
  assert.equal(phoneKey('09895400001'), '9895400001');
  assert.equal(phoneKey('12345'), '', 'too short to be a phone');
  assert.ok(phoneVariants('9895400001').includes('+919895400001'));
  assert.deepEqual(phoneVariants(''), []);
  const first = new Map([['9895400001', Date.parse('2026-10-01T00:00:00Z')]]);
  assert.equal(isRepeatBooking({ phone: '9895400001', createdAt: '2026-10-01T00:00:00Z' }, first), false, 'her first booking');
  assert.equal(isRepeatBooking({ phone: '+91 98954 00001', createdAt: '2026-11-12T00:00:00Z' }, first), true);
  assert.equal(isRepeatBooking({ phone: '9000000000', createdAt: '2026-11-12T00:00:00Z' }, first), false);
});

test('the calendar\'s works: influencer (ticked or written), a package\'s own status, initials for those who only look', () => {
  assert.equal(isInfluencerBooking({ influencerWork: true }), true);
  assert.equal(isInfluencerBooking({ customerName: 'INFLUENCER WORK - Riya' }), true);
  assert.equal(isInfluencerBooking({ bookingItems: [{ service: 'Influencer Shoot' }] }), true);
  assert.equal(isInfluencerBooking({ customerName: 'Meera' }), false);
  const b = { status: 'Confirmed', bookingItems: [{ status: '' }, { status: 'Pending' }] };
  assert.equal(workStatusOf(b, 0), 'confirmed');
  assert.equal(workStatusOf(b, 1), 'pending');
  assert.equal(workStatusOf({ status: '' }), 'pending');
  assert.equal(initialsOf('Ayesha  Rahman'), 'A. R.');
  assert.equal(initialsOf(''), 'Client');
});

test('what one slot is worth: a booking\'s amount after discount ÷ its works; too few bookings → the fallback', () => {
  assert.equal(workCountOf({ bookingItems: [{ selectedDates: ['a', 'b'] }, { selectedDates: [] }] }), 3, '2 dates + a package with none counts once');
  assert.equal(workCountOf({ selectedDates: ['a', 'b', 'c'] }), 3);
  assert.equal(workCountOf({}), 1);
  const many = Array.from({ length: 20 }, () => ({ totalPrice: 31000, discountAmount: 1000, selectedDates: ['a', 'b'] }));
  assert.deepEqual(averageWorkValue(many), { value: 15000, from: 20, learned: true });
  assert.deepEqual(averageWorkValue(many.slice(0, 5), { fallback: 12000 }), { value: 12000, from: 5, learned: false });
  assert.equal(atRiskOf({ free: 4 }, 15000), 60000);
  assert.equal(atRiskOf({ free: -1 }, 15000), 0);
});

test('leads for a dead slot: within 3 days, its region (unknown matches any); the slot\'s day first, then nearer, hotter, offerable', () => {
  const slot = { day: '2026-12-20', regionId: 'r1' };
  const leads = [
    { id: 'far', day: '2026-12-25', regionId: 'r1', priority: 'Hot' },
    { id: 'other-region', day: '2026-12-20', regionId: 'r2', priority: 'Hot' },
    { id: 'near-warm', day: '2026-12-21', regionId: 'r1', priority: 'Warm' },
    { id: 'near-hot', day: '2026-12-19', regionId: 'r1', priority: 'Hot' },
    { id: 'same-day-cold', day: '2026-12-20', regionId: '', priority: 'Cold' },
    { id: 'same-day-offered', day: '2026-12-20', regionId: 'r1', priority: 'Cold', offerable: false },
  ];
  const got = matchLeadsToSlot(slot, leads);
  assert.deepEqual(got.map((l) => l.id), ['same-day-cold', 'same-day-offered', 'near-hot', 'near-warm']);
  assert.deepEqual(got.map((l) => l.daysAway), [0, 0, -1, 1]);
  assert.equal(matchLeadsToSlot({ day: '2026-12-20', regionId: '' }, leads).length, 5, 'a slot with no region: leads of every region');
});

test('results week by week: filled, filler, expired (or past and still open), fill rate; merged slots not counted twice', () => {
  assert.equal(weekStartOf('2026-12-03'), '2026-11-30', 'Thursday → Monday');
  assert.equal(weekStartOf('2026-11-30'), '2026-11-30');
  const slots = [
    { day: '2026-11-30', status: 'filled', free: 2 },
    { day: '2026-12-01', status: 'filler', free: 1 },
    { day: '2026-12-02', status: 'expired', free: 3 },
    { day: '2026-12-02', status: 'offered', free: 1 }, // the day passed: expired
    { day: '2026-12-04', status: 'open', free: 4 },
    { day: '2026-12-04', status: 'merged', free: 1 },
    { day: '2026-12-08', status: 'open', free: 2 },
  ];
  const [w1, w2] = resultsByWeek(slots, '2026-12-03');
  assert.deepEqual([w1.week, w1.found, w1.filled, w1.filler, w1.expired, w1.open, w1.freeSlots], ['2026-11-30', 5, 1, 1, 2, 1, 11]);
  assert.equal(w1.fillRate, 0.5);
  assert.equal(w2.fillRate, null, 'nothing settled yet');
});
