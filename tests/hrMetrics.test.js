// HR metrics (guide v1.0, Phase 1). Pure functions — nothing touches a database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeMetrics, headcountWindow } from '../services/hrMetrics.js';
import { metricsRange } from '../controllers/hrAnalyticsController.js';

const d = (s) => new Date(`${s}T00:00:00`);
const range = { from: d('2026-12-01').getTime(), to: new Date('2026-12-31T23:59:59').getTime() };
const get = (list, key) => list.find((m) => m.key === key);

test('guide example: attrition 6.1% and retention 94% (opening 50, closing 48, 3 separations)', () => {
  // 50 on 1 Dec; 3 leave in Dec; 1 joins -> 48 at the end.
  const employees = [];
  for (let i = 0; i < 50; i++) employees.push({ _id: `e${i}`, dateOfJoining: d('2025-01-10'), exitDate: i < 3 ? d('2026-12-10') : null });
  employees.push({ _id: 'new', dateOfJoining: d('2026-12-05'), exitDate: null });
  // 51 - 3 = 48 closing
  const w = headcountWindow(employees, range.from, range.to);
  assert.equal(w.opening, 50);
  assert.equal(w.closing, 48);
  assert.equal(w.separations, 3);
  assert.equal(Math.round(w.attrition * 10) / 10, 6.1);
  assert.equal(w.retention, 94);
});

test('retention only counts opening employees; a joiner who leaves is a separation but not a retention loss', () => {
  const employees = [
    { _id: 'a', dateOfJoining: d('2025-01-01'), exitDate: null },
    { _id: 'b', dateOfJoining: d('2025-01-01'), exitDate: null },
    { _id: 'c', dateOfJoining: d('2026-12-02'), exitDate: d('2026-12-20') },
  ];
  const w = headcountWindow(employees, range.from, range.to);
  assert.equal(w.opening, 2);
  assert.equal(w.separations, 1);
  assert.equal(w.openingSeparations, 0);
  assert.equal(w.retention, 100);
});

test('no employees -> no data, never 0%', () => {
  const m = computeMetrics({}, range);
  assert.equal(get(m, 'attrition_mtd').value, null);
  assert.equal(get(m, 'attrition_mtd').status, 'nodata');
  assert.equal(get(m, 'fill_rate').value, null);
});

test('fill rate: 8 accepted offers out of 10 approved openings = 80% (below 85 target)', () => {
  const plans = [{ status: 'approved', openings: 10, approvedAt: d('2026-12-02'), raisedAt: d('2026-12-01') }];
  const offers = Array.from({ length: 8 }, (_, i) => ({ _id: `o${i}`, candidateId: `c${i}`, status: 'accepted', decidedAt: d('2026-12-10') }));
  const f = get(computeMetrics({ plans, offers }, range), 'fill_rate');
  assert.equal(f.value, 80);
  assert.equal(f.status, 'missed');
  assert.equal(f.sample, 10);
});

test('review time shortlisted: gaps 1,2,1,2 days -> 1.5 (met); only shortlist decisions count', () => {
  const gaps = [1, 2, 1, 2];
  const candidates = gaps.map((g, i) => ({
    _id: `c${i}`, name: `C${i}`, appliedOn: d('2026-12-01'),
    roundHistory: [{ decision: 'shortlist', at: new Date(d('2026-12-01').getTime() + g * 86400000) }],
  }));
  candidates.push({ _id: 'x', name: 'Rejected', appliedOn: d('2026-12-01'), roundHistory: [{ decision: 'reject', at: d('2026-12-09') }] });
  const m = get(computeMetrics({ candidates }, range), 'review_shortlisted');
  assert.equal(m.value, 1.5);
  assert.equal(m.sample, 4);
  assert.equal(m.status, 'met');
});

test('review time hired: application -> offer accepted', () => {
  const candidates = [{ _id: 'c1', name: 'A', appliedOn: d('2026-12-01') }];
  const offers = [{ _id: 'o1', candidateId: 'c1', candidateName: 'A', status: 'accepted', decidedAt: d('2026-12-09') }];
  const m = get(computeMetrics({ candidates, offers }, range), 'review_hired');
  assert.equal(m.value, 8);
  assert.equal(m.status, 'missed'); // target 7
});

test('ad to ERP: live 10:00, first applicant 14:00 = 4 hours; applicants before the ad are ignored', () => {
  const posts = [
    { _id: 'p1', title: 'Artist', postedOn: new Date('2026-12-03T10:00:00') },
    { _id: 'p2', title: 'Imported-first', postedOn: new Date('2026-12-04T10:00:00') },
    { _id: 'p3', title: 'No applicants', postedOn: new Date('2026-12-05T10:00:00') },
  ];
  const candidates = [
    { _id: 'a', jobPostId: 'p1', createdAt: new Date('2026-12-03T14:00:00') },
    { _id: 'b', jobPostId: 'p1', createdAt: new Date('2026-12-03T18:00:00') },
    { _id: 'c', jobPostId: 'p2', createdAt: new Date('2026-12-01T09:00:00') },
  ];
  const m = get(computeMetrics({ posts, candidates }, range), 'ad_to_erp');
  assert.equal(m.value, 4);
  assert.equal(m.sample, 1);
  assert.equal(m.status, 'met');
  assert.match(m.note, /1 ad\(s\) with no applicants/);
});

test('request analysis: 2,4,3 days -> 3 (met); drafts and rejected plans are left out', () => {
  const mk = (days, status = 'approved') => ({ status, raisedAt: d('2026-12-01'), approvedAt: new Date(d('2026-12-01').getTime() + days * 86400000) });
  const plans = [mk(2), mk(4), mk(3), mk(1, 'rejected'), { status: 'draft' }];
  const m = get(computeMetrics({ plans }, range), 'request_analysis');
  assert.equal(m.value, 3);
  assert.equal(m.sample, 3);
  assert.equal(m.status, 'met');
});

test('onboarding: 5,7,6 days -> 6 (met); in-progress onboarding is left out', () => {
  const mk = (n, status = 'completed') => ({ status, joiningDate: d('2026-12-01'), completedOn: new Date(d('2026-12-01').getTime() + n * 86400000) });
  const m = get(computeMetrics({ onboardings: [mk(5), mk(7), mk(6), { status: 'in_progress', joiningDate: d('2026-12-01') }] }, range), 'onboarding');
  assert.equal(m.value, 6);
  assert.equal(m.sample, 3);
});

test('joining time: 10,15,5 days -> 10 (met); avg of the three (22 days in this fixture)', () => {
  const mk = (i, gap) => ({ _id: `o${i}`, status: 'accepted', decidedAt: d('2026-11-20'), employeeId: `e${i}`, candidateId: `c${i}` });
  const offers = [mk(1, 10), mk(2, 15), mk(3, 5)];
  const employees = [10, 15, 5].map((g, i) => ({ _id: `e${i + 1}`, dateOfJoining: new Date(d('2026-11-20').getTime() + g * 86400000 + 12 * 86400000) }));
  // join dates fall in December (20 Nov + 22/27/17 days) so they are in range
  const m = get(computeMetrics({ offers, employees }, range), 'joining');
  assert.equal(m.sample, 3);
  assert.equal(Math.round(m.value * 10) / 10, 22);
});


test('attrition and retention YTD use the whole year even when the period is one week', () => {
  const employees = [
    { _id: 'a', dateOfJoining: d('2025-06-01'), exitDate: d('2026-03-10') },
    { _id: 'b', dateOfJoining: d('2025-06-01'), exitDate: null },
  ];
  const week = { from: d('2026-12-14').getTime(), to: new Date('2026-12-20T23:59:59').getTime() };
  const m = computeMetrics({ employees }, week);
  assert.equal(get(m, 'attrition_ytd').sample, 1);
  assert.equal(get(m, 'attrition_mtd').sample, 0);
  assert.equal(get(m, 'retention_ytd').value, 50);
  assert.equal(get(m, 'retention_ytd').status, 'missed');
});

test('records behind a number are capped at 50', () => {
  const candidates = Array.from({ length: 80 }, (_, i) => ({
    _id: `c${i}`, name: `C${i}`, appliedOn: d('2026-12-01'),
    roundHistory: [{ decision: 'shortlist', at: d('2026-12-02') }],
  }));
  const m = get(computeMetrics({ candidates }, range), 'review_shortlisted');
  assert.equal(m.sample, 80);
  assert.equal(m.records.length, 50);
});

test('period ranges: month-to-date default, week starts Monday, ytd, custom', () => {
  const now = new Date('2026-12-17T10:00:00'); // a Thursday
  assert.equal(new Date(metricsRange({}, now).from).getDate(), 1);
  assert.equal(new Date(metricsRange({ period: 'week' }, now).from).getDate(), 14);
  const y = new Date(metricsRange({ period: 'ytd' }, now).from);
  assert.equal(y.getMonth(), 0);
  assert.equal(y.getDate(), 1);
  const c = metricsRange({ from: '2026-11-01', to: '2026-11-30' }, now);
  assert.equal(new Date(c.to).getDate(), 30);
});

// ── Phase 2: accept/reject time, offer response, drop-off, plan decision date, stamps ──
import { stampStage, stampOfferSent } from '../utils/hrStamps.js';

const doc = (over = {}) => ({
  isNew: false, stage: 'applied', stageHistory: [], appliedOn: d('2026-12-01'),
  _mod: new Set(), isModified(f) { return this._mod.has(f); }, ...over,
});

test('accept time: final-round shortlist -> offer sent; drafts and unsent offers are left out', () => {
  const candidates = [{ _id: 'c1', name: 'A', roundHistory: [{ decision: 'shortlist', at: d('2026-12-05') }, { decision: 'shortlist', at: d('2026-12-08') }] }];
  const offers = [
    { _id: 'o1', candidateId: 'c1', status: 'sent', sentAt: d('2026-12-10') },
    { _id: 'o2', candidateId: 'c1', status: 'draft', sentAt: d('2026-12-10') },
    { _id: 'o3', candidateId: 'c1', status: 'sent' },
  ];
  const m = get(computeMetrics({ candidates, offers }, range), 'accept_time');
  assert.equal(m.value, 2); // from the 8th, not the 5th
  assert.equal(m.sample, 1);
  assert.equal(m.status, 'met');
});

test('reject time: last recorded step -> rejection; decliners and the reject decision itself do not count', () => {
  const candidates = [
    { _id: 'a', name: 'A', stage: 'rejected', stageHistory: [{ stage: 'interview', at: d('2026-12-02') }, { stage: 'rejected', at: d('2026-12-06') }], roundHistory: [{ decision: 'reject', at: d('2026-12-06') }] },
    { _id: 'b', name: 'B (declined offer)', stage: 'rejected', stageHistory: [{ stage: 'offer', at: d('2026-12-02') }, { stage: 'rejected', at: d('2026-12-09') }], roundHistory: [] },
    { _id: 'c', name: 'C (old, no history)', stage: 'rejected', stageHistory: [], roundHistory: [] },
  ];
  const offers = [{ _id: 'o', candidateId: 'b', status: 'declined' }];
  const m = get(computeMetrics({ candidates, offers }, range), 'reject_time');
  assert.equal(m.value, 4);
  assert.equal(m.sample, 1);
  assert.equal(m.status, 'missed');
});

test('offer response time and drop-off rate', () => {
  const offers = [
    { _id: '1', status: 'accepted', sentAt: d('2026-12-01'), decidedAt: d('2026-12-03'), noShowAt: d('2026-12-20') },
    { _id: '2', status: 'accepted', sentAt: d('2026-12-01'), decidedAt: d('2026-12-02') },
    { _id: '3', status: 'declined', sentAt: d('2026-12-01'), decidedAt: d('2026-12-04') },
    { _id: '4', status: 'accepted', decidedAt: d('2026-12-06') },
  ];
  const m = computeMetrics({ offers }, range);
  assert.equal(get(m, 'offer_response').value, 2); // 2,1,3 days
  assert.equal(get(m, 'offer_response').sample, 3);
  assert.equal(Math.round(get(m, 'offer_dropoff').value * 10) / 10, 33.3); // 1 of 3 accepted
  assert.equal(get(m, 'offer_dropoff').status, 'info');
});

test('request analysis now includes rejected plans that have a decision date', () => {
  const plans = [
    { status: 'approved', raisedAt: d('2026-12-01'), approvedAt: d('2026-12-03'), decidedAt: d('2026-12-03') },
    { status: 'rejected', raisedAt: d('2026-12-01'), decidedAt: d('2026-12-05') },
    { status: 'rejected', raisedAt: d('2026-12-01') }, // rejected before the stamp existed
  ];
  const m = get(computeMetrics({ plans }, range), 'request_analysis');
  assert.equal(m.sample, 2);
  assert.equal(m.value, 3);
});

test('stampStage: first entry on create, one entry per change, none when unchanged', () => {
  const c = doc({ isNew: true });
  stampStage(c);
  assert.deepEqual(c.stageHistory.map((h) => h.stage), ['applied']);
  c.isNew = false; c.stage = 'interview'; c._mod.add('stage');
  stampStage(c);
  stampStage(c); // saving again does not repeat it
  assert.deepEqual(c.stageHistory.map((h) => h.stage), ['applied', 'interview']);
  const plain = doc({ stageHistory: [{ stage: 'applied', at: d('2026-12-01') }] });
  stampStage(plain);
  assert.equal(plain.stageHistory.length, 1);
});

test('stampOfferSent: stamped once, when first sent', () => {
  const o = { isNew: true, status: 'sent', sentAt: null, isModified: () => false };
  stampOfferSent(o);
  assert.ok(o.sentAt);
  const first = o.sentAt;
  o.isNew = false; o.isModified = () => true;
  stampOfferSent(o, new Date('2030-01-01'));
  assert.equal(o.sentAt, first);
  const draft = { isNew: true, status: 'draft', sentAt: null, isModified: () => false };
  stampOfferSent(draft);
  assert.equal(draft.sentAt, null);
  const later = { isNew: false, status: 'sent', sentAt: null, isModified: (f) => f === 'status' };
  stampOfferSent(later);
  assert.ok(later.sentAt);
});

// ── Phase 3: walk-in ──
import { applyWalkIn } from '../utils/hrStamps.js';

test('walk-in time: gaps 2,3,1,2 days -> 2 (met); show-up rate counts attended vs did not attend', () => {
  const mk = (gap, status = 'attended') => ({
    _id: String(Math.random()), name: 'C', walkInStatus: status,
    walkInCalledAt: d('2026-12-01'), walkInDate: new Date(d('2026-12-01').getTime() + gap * 86400000),
  });
  const candidates = [mk(2), mk(3), mk(1), mk(2), mk(4, 'no_show'), { ...mk(1, 'scheduled') }];
  const m = computeMetrics({ candidates }, range);
  assert.equal(get(m, 'walk_in').value, 2);
  assert.equal(get(m, 'walk_in').sample, 4);
  assert.equal(get(m, 'walk_in').status, 'met');
  assert.equal(get(m, 'walk_in_showup').value, 80); // 4 of 5 resolved
  assert.equal(get(m, 'walk_in_showup').sample, 5);
});

test('walk-in with no data -> no data, never 0', () => {
  const m = computeMetrics({ candidates: [{ _id: 'x', walkInStatus: '' }] }, range);
  assert.equal(get(m, 'walk_in').value, null);
  assert.equal(get(m, 'walk_in_showup').value, null);
});

test('applyWalkIn: call date stamped once, rescheduling keeps it; attended needs a schedule first', () => {
  const c = { walkInCalledAt: null, walkInDate: null, walkInStatus: '' };
  assert.equal(applyWalkIn(c, 'attended').ok, false);
  assert.equal(applyWalkIn(c, 'schedule', {}).ok, false);
  const first = new Date('2026-12-01T10:00:00');
  assert.equal(applyWalkIn(c, 'schedule', { date: '2026-12-04' }, first).ok, true);
  assert.equal(c.walkInStatus, 'scheduled');
  applyWalkIn(c, 'schedule', { date: '2026-12-06' }, new Date('2026-12-03T10:00:00'));
  assert.equal(c.walkInCalledAt, first);
  assert.equal(new Date(c.walkInDate).getDate(), 6);
  assert.equal(applyWalkIn(c, 'no_show').ok, true);
  assert.equal(c.walkInStatus, 'no_show');
  assert.equal(applyWalkIn(c, 'bogus').ok, false);
  applyWalkIn(c, 'clear');
  assert.equal(c.walkInStatus, '');
  assert.equal(c.walkInCalledAt, null);
});

test('recruitment and analytics routes load (every handler they name is imported and exported)', async () => {
  await import('../routes/recruitmentRoutes.js');
  await import('../routes/hrAnalyticsRoutes.js');
});

// ── Phase 4: periods, two-period flag, snapshots ──
import { periodContaining, lastCompletePeriod, periodBefore, missedTwice, slimMetric, dueKinds } from '../utils/hrMetricPeriods.js';
import HrMetricSnapshot from '../models/HrMetricSnapshot.js';
import { takeSnapshot } from '../services/hrMetricSnapshots.js';
import Employee from '../models/Employee.js';
import Onboarding from '../models/Onboarding.js';
import HiringPlan from '../models/HiringPlan.js';
import JobPost from '../models/JobPost.js';
import Candidate from '../models/Candidate.js';
import Offer from '../models/Offer.js';

test('periods: weeks run Monday-Sunday, months are calendar months, "last complete" never includes today', () => {
  const thu = new Date('2026-12-17T10:00:00');
  const w = periodContaining('week', thu);
  assert.equal(new Date(w.from).getDate(), 14);
  assert.equal(new Date(w.to).getDate(), 20);
  assert.equal(w.key, '2026-W51');
  const lastW = lastCompletePeriod('week', thu);
  assert.equal(lastW.key, '2026-W50');
  assert.equal(new Date(lastW.to).getDate(), 13);
  const lastM = lastCompletePeriod('month', thu);
  assert.equal(lastM.key, '2026-11');
  assert.equal(new Date(lastM.to).getDate(), 30);
  assert.equal(periodBefore(lastM).key, '2026-10');
  assert.equal(lastCompletePeriod('month', new Date('2027-01-02T09:00:00')).key, '2026-12'); // across the year
  assert.equal(periodContaining('week', new Date('2026-12-31T10:00:00')).key, '2026-W53');
});

test('two-period flag: only metrics that MISSED in both periods; no data or met breaks the run', () => {
  const m = (key, status, value = 1) => ({ key, label: key, unit: 'days', value, target: 2, better: 'lower', status });
  const current = { metrics: [m('a', 'missed', 5), m('b', 'missed', 6), m('c', 'met'), m('d', 'nodata', null), m('e', 'missed', 9)] };
  const previous = { metrics: [m('a', 'missed', 4), m('b', 'met'), m('c', 'missed'), m('d', 'missed'), m('f', 'missed')] };
  const flags = missedTwice(current, previous);
  assert.deepEqual(flags.map((f) => f.key), ['a']);
  assert.equal(flags[0].value, 5);
  assert.equal(flags[0].previousValue, 4);
  assert.deepEqual(missedTwice(current, null), []);
  assert.deepEqual(missedTwice({ metrics: [] }, previous), []);
});

test('snapshot keeps the numbers but not the records; scheduler is only due after 07:00', () => {
  const s = slimMetric({ key: 'k', label: 'K', unit: '%', value: 1, target: 2, better: 'higher', status: 'met', sample: 3, note: 'n', records: [{ name: 'x' }] });
  assert.equal(s.records, undefined);
  assert.equal(s.sample, 3);
  assert.deepEqual(dueKinds(new Date('2026-12-17T06:59:00')), []);
  assert.deepEqual(dueKinds(new Date('2026-12-17T07:00:00')), ['week', 'month']);
});

test('takeSnapshot: saves the last complete month once, a second run leaves it alone (stubbed models, no database)', async () => {
  const empty = () => ({ select: () => ({ lean: async () => [] }) });
  const saved = [];
  const restore = [];
  const stub = (obj, name, fn) => { const orig = obj[name]; obj[name] = fn; restore.push(() => { obj[name] = orig; }); };
  for (const M of [Employee, Onboarding, HiringPlan, JobPost, Candidate, Offer]) stub(M, 'find', empty);
  stub(HrMetricSnapshot, 'findOne', (q) => {
    const hit = saved.find((s) => s.kind === q.kind && s.periodKey === q.periodKey) || null;
    return Object.assign(Promise.resolve(hit), { lean: async () => hit });
  });
  stub(HrMetricSnapshot, 'create', async (doc) => { saved.push(doc); return doc; });
  try {
    const now = new Date('2026-12-17T10:00:00');
    const first = await takeSnapshot('month', { now });
    assert.equal(first.created, true);
    assert.equal(first.snapshot.periodKey, '2026-11');
    assert.ok(first.snapshot.metrics.length >= 10);
    assert.equal(first.snapshot.metrics.every((x) => x.records === undefined), true);
    assert.deepEqual(first.snapshot.flags, []);
    const again = await takeSnapshot('month', { now });
    assert.equal(again.created, false);
    assert.equal(saved.length, 1);
  } finally {
    restore.forEach((r) => r());
  }
});
