// Pure unit tests: node --test tests/galleryWorks.test.js
// The Artist Gallery's work finder (utils/galleryWorks.js): one row per work DAY with that day's artists; the bride / phone / booking
// search, the artist and date filters; the names given with each pasted link.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays,
  dayTeamOf,
  galleryWorkRows,
  itemDayOf,
  linkEntries,
  packagesOf,
  workDaysOf,
  workOnDay,
  workRangeFilter,
  workSearchFilter,
} from '../utils/galleryWorks.js';
import { parseDropboxLinks } from '../utils/portfolioLinks.js';

const A = '64a000000000000000000001'; // Nihala (lead on the engagement)
const B = '64a000000000000000000002'; // Asna (lead on the wedding)
const C = '64a000000000000000000003'; // Sana (assistant on both)
const D = '64a000000000000000000009'; // the driver
const lead = (id, name) => ({ employeeId: id, artistName: name, roleType: 'lead' });
const asst = (id, name) => ({ employeeId: id, artistName: name, roleType: 'assistant' });
const driver = { employeeId: D, artistName: 'Ravi', roleType: 'driver' };

// a bride with two events in one booking: the engagement on the 2nd (Nihala + Sana) and the wedding on the 4th (Asna + Sana)
const twoEvents = {
  _id: 'b2',
  bookingNumber: '2609028071',
  customerName: 'Ayana',
  status: 'confirmed',
  service: 'Bridal',
  selectedDates: ['2027-01-02', '2027-01-04'],
  bookingItems: [
    { service: 'Engagement', selectedDates: ['2027-01-02'], assignedStaff: [lead(A, 'Nihala'), asst(C, 'Sana'), driver] },
    { service: 'Platinum', selectedDates: ['2027-01-04'], assignedStaff: [asst(C, 'Sana'), lead(B, 'Asna')] },
  ],
};
// an older booking: no packages, the team on the booking itself, its day from serviceStart
const plain = { _id: 'b1', bookingNumber: '2606265076', customerName: 'Sooryamol TK', status: 'completed', service: 'Airbrush', serviceStart: '2026-12-20T04:30:00Z', assignedStaff: [lead(B, 'Asna')] };

test('a booking splits into its packages, each with its own days and artists; a booking with none is one package', () => {
  assert.deepEqual(packagesOf(twoEvents).map((p) => [p.label, p.days]), [['Engagement', ['2027-01-02']], ['Platinum', ['2027-01-04']]]);
  assert.deepEqual(packagesOf(plain).map((p) => [p.label, p.days]), [['Airbrush', ['2026-12-20']]]);
  assert.deepEqual(workDaysOf(twoEvents), ['2027-01-02', '2027-01-04']);
  // a package with no dates of its own is on the booking's days; with no team of its own, the booking's (an older booking)
  const old = { status: 'confirmed', selectedDates: ['2027-02-01'], assignedStaff: [lead(A, 'Nihala')], bookingItems: [{ service: 'Bridal' }] };
  assert.deepEqual(packagesOf(old).map((p) => [p.days, p.staff.length]), [[['2027-02-01'], 1]]);
});

test("a day's team = the artists of that day's packages: the lead first, each once, never the driver", () => {
  assert.deepEqual(dayTeamOf(twoEvents, '2027-01-02').map((m) => [m.id, m.role]), [[A, 'Lead Artist'], [C, 'Assistant']]);
  assert.deepEqual(dayTeamOf(twoEvents, '2027-01-04').map((m) => [m.id, m.role]), [[B, 'Lead Artist'], [C, 'Assistant']]);
  assert.deepEqual(dayTeamOf(twoEvents, '2027-01-03'), [], 'not a day of the work');
  // someone on the booking but on none of its packages (an older / hand-fixed record) cannot be placed: she counts for every day
  const loose = { ...twoEvents, assignedStaff: [lead(A, 'Nihala'), asst(C, 'Sana'), lead(B, 'Asna'), { employeeId: '64a00000000000000000000f', artistName: 'Fathima', roleType: 'assistant' }] };
  assert.deepEqual(dayTeamOf(loose, '2027-01-02').map((m) => m.name), ['Nihala', 'Sana', 'Fathima']);
  assert.deepEqual(dayTeamOf(loose, '2027-01-04').map((m) => m.name), ['Asna', 'Sana', 'Fathima']);
});

test('the work on one day: that day only, its packages only (what the look / month tags come from)', () => {
  const w = workOnDay(twoEvents, '2027-01-04');
  assert.deepEqual(w.selectedDates, ['2027-01-04']);
  assert.deepEqual(w.bookingItems.map((i) => i.service), ['Platinum']);
  assert.equal(w._id, 'b2', 'still the same booking');
});

test('the finder: one row per work day, newest first, with the day number, the other days, the packages and the team', () => {
  const rows = galleryWorkRows([plain, twoEvents]);
  assert.deepEqual(rows.map((r) => [r.booking._id, r.day, r.dayIndex, r.dayCount]), [['b2', '2027-01-04', 2, 2], ['b2', '2027-01-02', 1, 2], ['b1', '2026-12-20', 1, 1]]);
  assert.deepEqual(rows[0].otherDays, ['2027-01-02']);
  assert.deepEqual(rows[0].packages, ['Platinum']);
  assert.deepEqual(rows[0].team.map((m) => m.name), ['Asna', 'Sana']);
});

test('the finder filters: dates (either end), an artist (only the days she was on); a cancelled or postponed work never shows', () => {
  assert.deepEqual(galleryWorkRows([plain, twoEvents], { from: '2027-01-01', to: '2027-01-03' }).map((r) => r.day), ['2027-01-02']);
  assert.deepEqual(galleryWorkRows([plain, twoEvents], { to: '2026-12-31' }).map((r) => r.day), ['2026-12-20']);
  assert.deepEqual(galleryWorkRows([plain, twoEvents], { artistId: A }).map((r) => r.day), ['2027-01-02'], 'Nihala was on the engagement only');
  assert.deepEqual(galleryWorkRows([plain, twoEvents], { artistId: C }).map((r) => r.day), ['2027-01-04', '2027-01-02']);
  assert.deepEqual(galleryWorkRows([plain, twoEvents], { artistId: B }).map((r) => r.day), ['2027-01-04', '2026-12-20']);
  for (const status of ['cancelled', 'Postponed', 'rejected', 'draft']) assert.deepEqual(galleryWorkRows([{ ...twoEvents, status }]), [], status);
});

test("the search: the bride's name or the booking number (as typed, safely), her phone with any spacing", () => {
  assert.equal(workSearchFilter('  '), null);
  const byName = workSearchFilter('Dr. Neha (K)');
  assert.deepEqual(byName.$or[0], { customerName: { $regex: 'Dr\\. Neha \\(K\\)', $options: 'i' } });
  assert.equal(byName.$or.length, 2, 'a name is not a phone');
  const byPhone = workSearchFilter('+91 98470 12345');
  assert.equal(byPhone.$or.length, 3);
  const re = new RegExp(byPhone.$or[2].phone.$regex);
  for (const stored of ['9847012345', '+91 98470 12345', '98470-12345']) assert.ok(re.test(stored), stored);
  assert.ok(!re.test('9847012346'));
});

test('the date filter reads the booking dates, a package\'s dates, or (none) the start; days are YYYY-MM-DD strings', () => {
  assert.equal(workRangeFilter('', ''), null);
  const f = workRangeFilter('2027-01-01', '2027-01-31');
  assert.deepEqual(f.$or[0], { selectedDates: { $elemMatch: { $gte: '2027-01-01', $lt: '2027-02-01' } } });
  assert.deepEqual(f.$or[1], { 'bookingItems.selectedDates': { $elemMatch: { $gte: '2027-01-01', $lt: '2027-02-01' } } });
  assert.equal(f.$or[2].serviceStart.$gte.toISOString(), '2026-12-31T18:30:00.000Z', 'IST midnight');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2027-03-01', -1), '2027-02-28');
});

test('pasted links: text, a list, or a list of { link, title } — each link once, its name kept; the parser remembers the raw link', () => {
  assert.deepEqual(linkEntries('https://x/a.mp4\nhttps://x/b.mp4, https://x/a.mp4'), [{ link: 'https://x/a.mp4', title: '' }, { link: 'https://x/b.mp4', title: '' }]);
  assert.deepEqual(linkEntries([{ link: ' https://x/a.mp4 ', title: ' Full film ' }, { link: 'https://x/b.mp4', title: 'Reel' }, 'https://x/c.jpg']), [
    { link: 'https://x/a.mp4', title: 'Full film' },
    { link: 'https://x/b.mp4', title: 'Reel' },
    { link: 'https://x/c.jpg', title: '' },
  ]);
  const raw = 'https://www.dropbox.com/scl/fi/abc/reel.mp4?rlkey=k&dl=0';
  assert.equal(parseDropboxLinks([raw]).items[0].raw, raw);
});

test("a gallery item's day: the day it was added for, else the day it is dated (IST)", () => {
  assert.equal(itemDayOf({ workDay: '2027-01-04', publishedDate: new Date('2027-01-02T06:30:00Z') }), '2027-01-04');
  assert.equal(itemDayOf({ workDay: '', publishedDate: new Date('2027-01-01T20:00:00Z') }), '2027-01-02');
  assert.equal(itemDayOf({}), '');
});
