// Training & LMS — the Artist Head assigns trainings (2026-12-14). They assign,
// run, remove and see trainings for any staff member; the course catalogue and
// learning paths stay with HR. Models are stubbed — nothing is saved.
import test from 'node:test';
import assert from 'node:assert/strict';
import Course from '../models/Course.js';
import Employee from '../models/Employee.js';
import Department from '../models/Department.js';
import TrainingAssignment from '../models/TrainingAssignment.js';
import {
  createTrainings, advanceTraining, reopenTraining, deleteTraining, getTrainings, createPath,
} from '../controllers/trainingController.js';

const stubs = [];
const stub = (o, n, f) => { stubs.push([o, n, o[n]]); o[n] = f; };
const restore = () => { while (stubs.length) { const [o, n, f] = stubs.pop(); o[n] = f; } };
const q = (v) => { const o = { select: () => o, lean: () => o, sort: () => o, limit: () => o, then: (r, j) => Promise.resolve(v).then(r, j) }; return o; };
const res = () => { const r = { statusCode: 200 }; r.status = (c) => { r.statusCode = c; return r; }; r.json = (b) => { r.body = b; return r; }; return r; };
const call = (fn, req, r) => new Promise((resolve) => {
  const done = (e) => resolve(e || null);
  Promise.resolve(fn(req, r, done)).then(() => resolve(null), done);
});
const id = (c) => c.repeat(24);
/// TrainingAssignment.findOneAndUpdate on [r]: written only when it is still at the status read (2026-12-17).
const conditional = (r) => async (filter, update) => {
  if (filter.status !== undefined && filter.status !== r.status) return null;
  Object.assign(r, update.$set || {});
  return r;
};
// An artist who also leads the artist team (no HR or staff permission).
const HEAD = { _id: 'u9', name: 'Riya', role: 'artist', artistHead: true, permissions: ['dashboard', 'calendar'], employeeId: id('9') };
const ARTIST = { _id: 'u8', name: 'Sneha', role: 'artist', permissions: ['dashboard'], employeeId: id('8') };

test('the Artist Head assigns training to any staff member', async (t) => {
  t.after(restore);
  let inserted;
  stub(Course, 'findById', () => q({ _id: id('c'), title: 'Bridal Makeup', subject: 'Face Makeup' }));
  stub(Employee, 'findById', () => q({ _id: id('e'), name: 'Anjali' }));
  stub(Employee, 'find', () => q([{ _id: id('1'), name: 'Sneha' }]));
  stub(TrainingAssignment, 'insertMany', async (docs) => { inserted = docs; return docs; });
  const r = res();
  const err = await call(createTrainings, { user: HEAD, body: { courseId: id('c'), trainerId: id('e'), traineeIds: [id('1')], date: '2026-12-15', time: '10:00' } }, r);
  assert.equal(err, null);
  assert.equal(r.statusCode, 201);
  assert.equal(inserted[0].traineeName, 'Sneha');
});

test('a plain artist still cannot assign training', async (t) => {
  t.after(restore);
  const r = res();
  const err = await call(createTrainings, { user: ARTIST, body: {} }, r);
  assert.equal(r.statusCode, 403);
  assert.match(err.message, /Not allowed/);
});

test('the Artist Head sees every training and can move or remove one', async (t) => {
  t.after(restore);
  let filter;
  stub(TrainingAssignment, 'find', (f) => { filter = f; return q([]); });
  await call(getTrainings, { user: HEAD }, res());
  assert.deepEqual(filter, {});

  const row = { _id: id('a'), traineeId: id('f'), trainerId: id('e'), status: 'assigned', photos: [], save: async () => {}, deleteOne: async () => { row.deleted = true; } };
  stub(TrainingAssignment, 'findById', async () => row);
  stub(TrainingAssignment, 'findOneAndUpdate', conditional(row));
  await call(advanceTraining, { user: HEAD, params: { id: row._id } }, res());
  assert.equal(row.status, 'in_training');
  const r = res();
  await call(deleteTraining, { user: HEAD, params: { id: row._id } }, r);
  assert.equal(row.deleted, true);
});

test('the course catalogue stays with HR', async (t) => {
  t.after(restore);
  stub(Department, 'find', () => q([]));
  const r = res();
  const err = await call(createPath, { user: HEAD, body: { title: 'Artist path', courseIds: [id('c')] } }, r);
  assert.equal(r.statusCode, 403);
  assert.match(err.message, /Only HR/);
});

// 2026-12-17: the flagged Artist Head (an artist with artistHead) got 403 on Approve / Send back while the app showed her the buttons.
test('the Artist Head approves a submitted training and sends one back — never one she trains or takes herself', async (t) => {
  t.after(restore);
  const row = { _id: id('a'), traineeId: id('f'), trainerId: id('e'), status: 'submitted', photos: [{ url: 'x' }] };
  stub(TrainingAssignment, 'findById', async () => row);
  stub(TrainingAssignment, 'findOneAndUpdate', conditional(row));
  const ok = res();
  await call(advanceTraining, { user: HEAD, params: { id: row._id }, body: { from: 'submitted' } }, ok);
  assert.equal(ok.statusCode, 200);
  assert.equal(row.status, 'approved');
  assert.equal(row.approvedByName, 'Riya');
  const back = res();
  await call(reopenTraining, { user: HEAD, params: { id: row._id }, body: { from: 'approved' } }, back);
  assert.equal(back.statusCode, 200);
  assert.equal(row.status, 'in_training');

  for (const [who, msg] of [
    [{ trainerId: HEAD.employeeId }, /never the trainer/],
    [{ traineeId: HEAD.employeeId }, /your training — not you/],
  ]) {
    Object.assign(row, { traineeId: id('f'), trainerId: id('e'), status: 'submitted' }, who);
    const r = res();
    const err = await call(advanceTraining, { user: HEAD, params: { id: row._id } }, r);
    assert.equal(r.statusCode, 403);
    assert.match(err.message, msg);
    const r2 = res();
    await call(reopenTraining, { user: HEAD, params: { id: row._id } }, r2);
    assert.equal(r2.statusCode, 403);
    assert.equal(row.status, 'submitted');
  }
});
