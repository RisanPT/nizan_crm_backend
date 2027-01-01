// The Forecast's split-up (2027-01-01): why each person gets a meal on a work, amounts changed by hand, and what to check on a work.
import test from 'node:test';
import assert from 'node:assert/strict';
import { changeKey, foodForJobs, foodPlan, summarise, workChecks } from '../utils/scheduleFood.js';

const DAY = '2026-12-25';
const allowances = [{ meal: 'breakfast', amountPerHead: 200 }, { meal: 'early_breakfast', amountPerHead: 250 }, { meal: 'lunch', amountPerHead: 250 }, { meal: 'dinner', amountPerHead: 280 }];
const job = (person, over = {}) => ({ bookingId: 'b1', bookingNumber: '101', client: 'Ardra', day: DAY, personKey: person.toLowerCase(), person, start: '04:30', end: '08:30', status: 'confirmed', lead: false, trialOnly: false, ...over });
const change = (personKey, meal, amount, over = {}) => ({ bookingId: 'b1', day: DAY, personKey, meal, amount, ruleAmount: 250, reason: 'client gave food', updatedByName: 'Anita', updatedAt: new Date('2027-01-01T05:00:00Z'), history: [{ amount, ruleAmount: 250, reason: 'client gave food', byName: 'Anita', at: new Date('2027-01-01T05:00:00Z') }], ...over });
const crew = () => [job('Fidha', { lead: true }), job('Malu'), job('Jasna')];
const run = (jobs, changes) => foodForJobs(jobs, { allowances, changes });
const of = (r, person, bookingId = 'b1') => r.jobs.find((j) => j.person === person && j.bookingId === bookingId);

test('the example: 4:30 to 8:30 with three people = 3 breakfasts of ₹250, each with the amount of the rules', () => {
  const r = run(crew());
  assert.equal(r.jobs.reduce((s, j) => s + j.total, 0), 750);
  for (const j of r.jobs) assert.deepEqual([j.ruleAmounts, j.paidOn, j.changed, j.unusedChanges, j.changeLog], [{ breakfast: 250 }, {}, {}, [], []]);
});

test('a changed amount replaces the rate for that person, that meal and that work only', () => {
  const r = run([...crew(), job('Malu', { bookingId: 'b2', bookingNumber: '102', start: '12:00', end: '14:00' })], [change('malu', 'breakfast', 100)]);
  const malu = of(r, 'Malu');
  assert.deepEqual([malu.meals.breakfast, malu.total, malu.ruleAmounts.breakfast, malu.earned.breakfast], [100, 100, 250, true]);
  assert.deepEqual([malu.changed.breakfast.amount, malu.changed.breakfast.reason, malu.changed.breakfast.byName, malu.changeLog.length], [100, 'client gave food', 'Anita', 1]);
  assert.deepEqual([of(r, 'Fidha').total, of(r, 'Malu', 'b2').total], [250, 250]);
  const { totals, people } = summarise(r.jobs);
  assert.deepEqual([totals.breakfast, totals.total, people.find((p) => p.person === 'Malu').total], [600, 850, 350]);
});

test('₹0 is no meal: no head, no line on the plan, and her next work that day does not get it instead', () => {
  const second = job('Malu', { bookingId: 'b2', bookingNumber: '102', start: '05:45', end: '09:00' });
  const r = run([...crew(), second], [change('malu', 'breakfast', 0)]);
  assert.deepEqual([of(r, 'Malu').total, of(r, 'Malu').earned.breakfast, of(r, 'Malu', 'b2').total], [0, false, 0]);
  assert.equal(of(r, 'Malu', 'b2').paidOn.breakfast.bookingNumber, '101');
  assert.equal(summarise(r.jobs).totals.heads.breakfast, 2);
  assert.deepEqual(foodPlan(r.jobs)[0].people, ['Fidha', 'Jasna']);
});

test('back to the rules (amount null): the rate again, and the log is kept', () => {
  const r = run(crew(), [change('malu', 'breakfast', null, { history: [{ amount: 100, at: new Date('2027-01-01') }, { amount: null, at: new Date('2027-01-02') }] })]);
  assert.deepEqual([of(r, 'Malu').total, of(r, 'Malu').changed], [250, {}]);
  assert.deepEqual(of(r, 'Malu').changeLog.map((h) => h.amount), [null, 100], 'the newest first');
});

test('the time changed after it: the amount is not used, and the work says so', () => {
  const later = crew().map((j) => ({ ...j, start: '07:00', end: '11:00' }));
  const r = run(later, [change('malu', 'breakfast', 100)]);
  assert.deepEqual([of(r, 'Malu').total, of(r, 'Malu').unusedChanges], [0, ['breakfast']]);
  assert.deepEqual(workChecks({ status: 'confirmed', start: '07:00', end: '11:00' }, r.jobs), ['change_unused']);
});

test('a meal already given on an earlier work that day says on which one', () => {
  const r = run([job('Malu', { lead: true }), job('Malu', { bookingId: 'b2', bookingNumber: '102', start: '05:30', end: '09:30' })]);
  assert.deepEqual(of(r, 'Malu', 'b2').paidOn, { breakfast: { bookingNumber: '101', client: 'Ardra', start: '04:30', end: '08:30' } });
  assert.deepEqual(of(r, 'Malu', 'b2').ruleAmounts, {});
});

test('no rate: to check, until somebody types the amount', () => {
  const snack = [job('Fidha', { lead: true, start: '16:00', end: '18:00' })];
  const work = { status: 'confirmed', start: '16:00', end: '18:00' };
  const none = run(snack);
  assert.deepEqual([none.jobs[0].ruleAmounts, none.missingRates.length, workChecks(work, none.jobs)], [{ snacks: null }, 1, ['no_rate']]);
  const typed = run(snack, [change('fidha', 'snacks', 80, { ruleAmount: null })]);
  assert.deepEqual([typed.jobs[0].total, typed.missingRates, workChecks(work, typed.jobs)], [80, [], []]);
});

test('what to check: the time, the default time, nobody marked lead; nothing on a postponed work', () => {
  const at = (start, end, status = 'confirmed') => ({ status, start, end });
  const checks = (work, people = [job('Fidha', { lead: true, ...work })]) => workChecks(work, run(people).jobs);
  assert.deepEqual(checks(at('04:30', '08:30')), []);
  assert.deepEqual(checks(at('', '')), ['time_missing']);
  assert.deepEqual(checks(at('10:00', '09:00')), ['wrong_time']);
  assert.deepEqual(checks(at('09:00', '10:00')), ['default_time']);
  assert.deepEqual(checks(at('04:30', '08:30'), [job('Malu'), job('Jasna')]), ['no_lead']);
  assert.deepEqual(checks(at('04:30', '08:30'), []), [], 'nobody assigned is its own state, not a fault');
  assert.deepEqual(checks(at('04:30', '08:30'), [job('Sandra', { trialOnly: true })]), []);
  assert.deepEqual(checks(at('', '', 'postponed')), []);
});

test('one key for a person’s meal on a work', () => {
  assert.equal(changeKey(change('malu', 'breakfast', 1)), `b1|${DAY}|malu|breakfast`);
});
