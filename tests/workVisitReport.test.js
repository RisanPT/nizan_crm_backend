// The artist work-time report (utils/workVisitReport.js) — pure, no database.
//   node --test tests/workVisitReport.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import WorkVisit from '../models/WorkVisit.js';
import { REPORT_HIDDEN_FIELDS, buildWorkTimeReport, reportRow, LONG_WORK_MS } from '../utils/workVisitReport.js';

const A = 'a1';
const B = 'b2';
const t0 = Date.UTC(2026, 11, 10, 3, 0);
const min = 60e3;

// a visit: trip at t0, arrival after [travel] min, Complete after [work] min, closed after [closing] min
const visit = (lead, name, day, packages, work, { travel = 30, closing = 5, open = false, review = null, ...extra } = {}) => ({
  _id: `${lead}-${day}-${packages}`,
  booking: 'bk',
  day,
  leadId: lead,
  leadName: name,
  packages: [packages],
  tripStartedAt: new Date(t0),
  arrivedAt: new Date(t0 + travel * min),
  completeRequestedAt: work == null ? null : new Date(t0 + (travel + work) * min),
  closedAt: open || work == null ? null : new Date(t0 + (travel + work + closing) * min),
  review: review ? { ...review, submittedAt: new Date(t0) } : {},
  ...extra,
});

const visits = [
  visit(A, 'Anu', '2026-12-01', 'Bridal', 150, { review: { artistRating: 5, makeupRating: 5 } }),
  visit(A, 'Anu', '2026-12-02', 'Bridal', 170, { review: { artistRating: 4, makeupRating: 3, note: 'late' }, arrivalBypass: { reason: 'trust' } }),
  visit(B, 'Bina', '2026-12-03', 'Bridal', 220),
  visit(B, 'Bina', '2026-12-04', 'Bridal', 220, { completionBypass: { reason: 'no_mobile' } }),
  visit(B, 'Bina', '2026-12-05', 'Family', 60),
  visit(B, 'Bina', '2026-12-06', 'Bridal', 20 * 60), // forgot Complete: 20 h
  visit(A, 'Anu', '2026-12-07', 'Bridal', null), // still working, day over
];

test('a row: the three times, flags, bypass labels, payment', () => {
  const r = reportRow({ ...visits[1], paymentMode: 'upi' }, '2026-12-20');
  assert.equal(r.travelMs, 30 * min);
  assert.equal(r.workMs, 170 * min);
  assert.equal(r.closingMs, 5 * min);
  assert.equal(r.arrivalBypass, 'Trust issue');
  assert.equal(r.payment, 'UPI');
  assert.equal(r.artistRating, 4);
  assert.equal(r.long, false);
  assert.equal(reportRow(visits[5], '2026-12-20').long, true);
  const open = reportRow(visits[6], '2026-12-20');
  assert.equal(open.notClosed, true);
  assert.equal(open.stage, 'working');
  assert.equal(reportRow(visits[6], '2026-12-07').notClosed, false, 'today is not "not closed" yet');
  assert.equal(reportRow({ ...visits[0], startedAtVenue: true }, '2026-12-20').travelMs, null);
});

test('everyone: averages leave out the forgotten 20 h work; team comparison per package', () => {
  const rep = buildWorkTimeReport(visits, { today: '2026-12-20' });
  assert.equal(rep.summary.works, 7);
  assert.equal(rep.summary.closed, 6);
  assert.equal(rep.summary.notClosed, 1);
  assert.equal(rep.summary.longWorks, 1);
  // usable work times: 150, 170, 220, 220, 60
  assert.equal(rep.summary.avgWorkMs, Math.round(((150 + 170 + 220 + 220 + 60) / 5) * min));
  assert.equal(rep.summary.arrivalBypasses, 1);
  assert.equal(rep.summary.completionBypasses, 1);
  assert.equal(rep.summary.reviews, 2);
  assert.equal(rep.summary.lowRatings, 1);
  assert.equal(rep.summary.avgArtistRating, 4.5);

  // Bridal team average = (150+170+220+220)/4 = 190 min; Family has 1 work → not compared
  const bridal = rep.packages.find((p) => p.label === 'Bridal');
  assert.equal(bridal.avgWorkMs, 190 * min);
  assert.equal(bridal.counted, true);
  assert.equal(rep.packages.find((p) => p.label === 'Family').counted, false);

  const anu = rep.artists.find((a) => a.employeeId === A);
  const bina = rep.artists.find((a) => a.employeeId === B);
  // Anu: 150/190, 170/190 → mean 0.842 → −16 %; Bina: 220/190 twice → +16 %
  assert.equal(anu.vsTeamPct, -16);
  assert.equal(bina.vsTeamPct, 16);
  assert.equal(anu.avgWorkMs, 160 * min);
  assert.deepEqual(rep.artists.map((a) => a.name), ['Anu', 'Bina']);
  assert.equal(rep.rows[0].day, '2026-12-07', 'newest first');
});

test('one artist: only her rows, compared with the whole team', () => {
  const rep = buildWorkTimeReport(visits, { today: '2026-12-20', employeeId: A });
  assert.equal(rep.rows.length, 3);
  assert.ok(rep.rows.every((r) => r.leadId === A));
  assert.equal(rep.artists.length, 1);
  assert.equal(rep.summary.vsTeamPct, -16);
});

test('empty and odd input', () => {
  const rep = buildWorkTimeReport([], { today: '2026-12-20' });
  assert.equal(rep.summary.works, 0);
  assert.equal(rep.summary.avgWorkMs, null);
  assert.equal(rep.summary.vsTeamPct, null);
  assert.deepEqual(rep.artists, []);
  assert.equal(buildWorkTimeReport(null).summary.works, 0);
  assert.ok(LONG_WORK_MS === 16 * 3600e3);
  // a visit with no packages is grouped as "Work"
  assert.equal(reportRow({ day: '2026-12-01', packages: [] }, '').packages, 'Work');
});

// 2026-12-28: every Work Time page answered 500, "Path collision at arrivalGate.otp remaining portion otp"
test('the report\'s query is one MongoDB accepts, and the client codes stay out of it', () => {
  const q = WorkVisit.find({}).select(REPORT_HIDDEN_FIELDS);
  q._applyPaths(); // adds the model's own hidden fields, as it does just before the query is sent
  const hidden = Object.keys(q.projection());
  for (const a of hidden) for (const b of hidden) assert.ok(a === b || !b.startsWith(`${a}.`), `${a} and ${b} cannot both be left out`);
  for (const f of ['arrivalGate.otp', 'completionGate.otp', 'reviewToken']) assert.ok(hidden.includes(f), `${f} is hidden`);
});
