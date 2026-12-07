// HR templates (2026-12-02): A editable onboarding templates, B orientation
// day editor, C onboarding step assigns orientation, D Finance plan import data.
// Models are stubbed — nothing touches a database.
import test from 'node:test';
import assert from 'node:assert/strict';
import Onboarding from '../models/Onboarding.js';
import OnboardingTemplate from '../models/OnboardingTemplate.js';
import OrientationPlan from '../models/OrientationPlan.js';
import OrientationAssignment from '../models/OrientationAssignment.js';
import Employee from '../models/Employee.js';
import {
  resolveOnboardingTemplate,
  onboardingSeed,
  cleanTemplateBody,
  orientationTaskIndex,
  BUILT_IN_TASKS,
} from '../utils/onboardingTemplates.js';
import { normalizePlanDays, ensureOrientationForEmployee, pickPlanFor } from '../utils/orientationAssign.js';
import { updateOnboarding, saveOnboardingTemplate } from '../controllers/onboardingController.js';
import { updateOrientationProgress } from '../controllers/lmsController.js';
import { FINANCE_PLAN } from '../scripts/importFinanceOrientationPlan.js';

const stubs = [];
const stub = (obj, name, fn) => { stubs.push([obj, name, obj[name]]); obj[name] = fn; };
const restore = () => { while (stubs.length) { const [o, n, f] = stubs.pop(); o[n] = f; } };
const q = (v) => {
  const o = { select: () => o, lean: () => o, sort: () => o, populate: () => o, limit: () => o, then: (r, j) => Promise.resolve(v).then(r, j) };
  return o;
};
const mockRes = () => {
  const r = { statusCode: 200, body: undefined };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};
const call = (fn, req, res) => new Promise((resolve) => {
  const done = (err) => resolve(err || null);
  Promise.resolve(fn(req, res, done)).then(() => resolve(null), done);
});
const HR = { _id: 'u1', name: 'Hana', role: 'hr', permissions: [] };

// ── A ──
test('A: department template wins, then HR default, then built-in', async (t) => {
  t.after(restore);
  const fin = { deptKey: 'finance', tasks: [{ title: 'Finance step', assignsOrientation: true }], documents: [{ name: 'PAN', required: true }] };
  const def = { deptKey: '', tasks: [{ title: 'Default step' }], documents: [] };
  stub(OnboardingTemplate, 'find', (f) => q([fin, def].filter((r) => f.deptKey.$in.includes(r.deptKey))));
  assert.equal((await resolveOnboardingTemplate('Finance')).tasks[0].title, 'Finance step');
  assert.equal((await resolveOnboardingTemplate('Sales')).tasks[0].title, 'Default step');
  restore();
  stub(OnboardingTemplate, 'find', () => q([]));
  const b = await resolveOnboardingTemplate('Sales');
  assert.equal(b.source, 'built-in');
  assert.equal(b.tasks.length, 7);
  assert.equal(BUILT_IN_TASKS.find((x) => x.assignsOrientation).title, 'Day-1 orientation booked');
});

test('A: seed copies tasks (unticked) and documents with the employee as owner', async (t) => {
  t.after(restore);
  stub(OnboardingTemplate, 'find', () => q([{ deptKey: 'finance', tasks: [{ title: 'S1', assignsOrientation: true }], documents: [{ name: 'D1', required: false }] }]));
  const s = await onboardingSeed('Finance', { employeeName: 'Sadik', taskOwner: 'HR Team' });
  assert.deepEqual(s.tasks[0], { title: 'S1', done: false, owner: 'HR Team', note: '', assignsOrientation: true });
  assert.deepEqual(s.documents[0], { name: 'D1', owner: 'Sadik', required: false, status: 'Pending' });
});

test('A: template body is cleaned; empty or two orientation steps are refused', () => {
  const b = cleanTemplateBody({ tasks: [{ title: ' a ' }, { title: '' }], documents: [{ name: 'x', required: false }, { name: ' ' }] });
  assert.deepEqual(b.tasks, [{ title: 'a', assignsOrientation: false }]);
  assert.deepEqual(b.documents, [{ name: 'x', required: false }]);
  assert.throws(() => cleanTemplateBody({ tasks: [] }), /at least one/);
  assert.throws(() => cleanTemplateBody({ tasks: [{ title: 'a', assignsOrientation: true }, { title: 'b', assignsOrientation: true }] }), /Only one/);
});

test('A: only HR can save a template; a plain employee gets 403', async (t) => {
  t.after(restore);
  let saved = null;
  stub(OnboardingTemplate, 'findOneAndUpdate', async (f, u) => { saved = { f, u }; return u.$set; });
  const res = mockRes();
  await call(saveOnboardingTemplate, { user: HR, body: { department: 'Finance', tasks: [{ title: 'S1' }], documents: [] } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(saved.f, { deptKey: 'finance' });
  const res2 = mockRes();
  const err = await call(saveOnboardingTemplate, { user: { _id: 'e', role: 'employee', permissions: [] }, body: { tasks: [{ title: 'x' }] } }, res2);
  assert.equal(res2.statusCode, 403);
  assert.ok(err);
});

// ── B ──
test('B: days are renumbered, sessions become topics, any count up to 31', () => {
  const days = normalizePlanDays([
    { title: 'Mon', objective: 'Context', sessions: [{ time: '09:30', activity: 'Welcome', facilitator: 'HR' }, { activity: '' }] },
    { title: '', topics: ['Read policy'] },
  ]);
  assert.equal(days.length, 2);
  assert.equal(days[0].dayNumber, 1);
  assert.deepEqual(days[0].topics, ['09:30 · Welcome (HR)']);
  assert.equal(days[0].sessions.length, 1);
  assert.equal(days[1].title, 'Day 2');
  assert.deepEqual(days[1].topics, ['Read policy']);
  assert.throws(() => normalizePlanDays([]), /at least one day/);
  assert.throws(() => normalizePlanDays(Array.from({ length: 32 }, () => ({ title: 'x' }))), /at most 31/);
});

test('B: progress update only changes sign-off fields, never the day content', async (t) => {
  t.after(restore);
  const a = {
    employeeId: 'e1', status: 'On track', currentDay: 1,
    days: [
      { dayNumber: 1, title: 'Mon', objective: 'O', sessions: [{ activity: 'Welcome' }], topics: ['t'], signedOff: false, status: 'In progress' },
      { dayNumber: 2, title: 'Tue', objective: 'O2', sessions: [], topics: [], signedOff: false, status: 'Upcoming' },
    ],
    save: async function () { this.saved = true; },
  };
  stub(OrientationAssignment, 'findById', async () => a);
  const res = mockRes();
  await call(updateOrientationProgress, {
    params: { id: 'a1' }, user: { ...HR, role: 'admin' },
    body: { currentDay: 9, days: [{ dayNumber: 1, title: 'HACK', topics: [], signedOff: true, status: 'Signed' }] },
  }, res);
  assert.equal(a.days[0].title, 'Mon');
  assert.equal(a.days[0].sessions.length, 1);
  assert.equal(a.days[0].signedOff, true);
  assert.equal(a.currentDay, 2); // clamped to the number of days
  assert.equal(a.status, 'On track');
});

// ── C ──
test('C: orientation step — flag on template rows, title match on older rows', () => {
  const tasks = [{ title: 'Day-1 orientation booked', assignsOrientation: false }, { title: 'Induction', assignsOrientation: true }];
  assert.equal(orientationTaskIndex(tasks, true), 1);
  assert.equal(orientationTaskIndex(tasks, false), 0);
  assert.equal(orientationTaskIndex([{ title: 'x', assignsOrientation: false }], true), -1);
});

test('C: plan pick — one dept plan; several → role match; none → reason', async (t) => {
  t.after(restore);
  const plan = (id, role) => ({ _id: id, roleTitle: role, days: [{ dayNumber: 1 }] });
  stub(OrientationPlan, 'find', async () => [plan('p1', 'Finance Manager'), plan('p2', 'Accountant')]);
  assert.equal((await pickPlanFor({ name: 'S', department: 'Finance', role: 'accountant' })).plan._id, 'p2');
  assert.match((await pickPlanFor({ name: 'S', department: 'Finance', role: 'Clerk' })).reason, /several/);
  restore();
  stub(OrientationPlan, 'find', async () => []);
  assert.match((await pickPlanFor({ name: 'S', department: 'Finance' })).reason, /no orientation plan for Finance/);
});

test('C: ticking the orientation step assigns the plan once, and says so', async (t) => {
  t.after(restore);
  const row = {
    _id: 'o1', employeeId: 'e1', role: 'Finance Manager', fromTemplate: true, status: 'in_progress',
    tasks: [{ title: 'Offer signed', done: true }, { title: 'Orientation', done: false, assignsOrientation: true }],
    save: async () => {}, populate: async () => {},
    toObject() { return { _id: this._id, tasks: this.tasks }; },
  };
  let created = 0;
  stub(Onboarding, 'findById', async () => row);
  stub(OrientationAssignment, 'findOne', () => q(null));
  stub(Employee, 'findById', () => q({ _id: 'e1', name: 'Sadik', department: 'Finance', role: 'Finance Manager' }));
  stub(OrientationPlan, 'find', async () => [{ _id: 'p1', roleTitle: 'Finance Manager', department: 'Finance', days: [{ dayNumber: 1, title: 'Mon' }, { dayNumber: 2, title: 'Tue' }] }]);
  stub(OrientationAssignment, 'create', async (doc) => { created++; assert.equal(doc.totalDays, 2); return doc; });
  const res = mockRes();
  // The app sends the tasks back without the flag (older app): the flag is kept.
  await call(updateOnboarding, { params: { id: 'o1' }, user: HR, body: { tasks: [{ title: 'Offer signed', done: true }, { title: 'Orientation', done: true }] } }, res);
  assert.equal(created, 1);
  assert.match(res.body.orientationNote, /Finance Manager orientation \(2 days\) assigned to Sadik/);
  assert.equal(row.tasks[1].assignsOrientation, true);
});

test('C: an employee already in orientation is not assigned again', async (t) => {
  t.after(restore);
  stub(OrientationAssignment, 'findOne', () => q({ roleTitle: 'Finance Manager' }));
  const r = await ensureOrientationForEmployee('e1');
  assert.equal(r.status, 'exists');
});

// ── D ──
test('D: the Finance Manager plan matches the PDF (6 days, 8 sessions each, checklist, follow-ups)', () => {
  const days = normalizePlanDays(FINANCE_PLAN.days);
  assert.equal(days.length, 6);
  for (const d of days) assert.equal(d.sessions.length, 8, d.title);
  assert.equal(days[0].sessions[0].activity, 'Welcome, ID and access setup, workstation and tools handover');
  assert.equal(days[5].objective, 'Consolidate learning and agree priorities for the Finance Department.');
  assert.equal(FINANCE_PLAN.successChecklist.length, 8);
  assert.deepEqual(FINANCE_PLAN.followUps.map((f) => f.day), [8, 15, 30]);
});
