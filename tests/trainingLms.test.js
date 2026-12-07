// Training & LMS (2026-12-04): assignment sheet, status steps, photos, learning
// paths, course files. Models and Cloudinary are stubbed — nothing is saved.
import test from 'node:test';
import assert from 'node:assert/strict';
import Course from '../models/Course.js';
import Employee from '../models/Employee.js';
import TrainingAssignment from '../models/TrainingAssignment.js';
import LearningPath from '../models/LearningPath.js';
import { cloudinary } from '../config/cloudinary.js';
import {
  createTrainings, advanceTraining, reopenTraining, addTrainingPhoto, getTrainings, assignPath, createPath, uploadCoursePresentation,
} from '../controllers/trainingController.js';
import { isLmsImage, isLmsPresentation } from '../middleware/lmsUpload.js';

const stubs = [];
const stub = (o, n, f) => { stubs.push([o, n, o[n]]); o[n] = f; };
const restore = () => { while (stubs.length) { const [o, n, f] = stubs.pop(); o[n] = f; } };
const q = (v) => { const o = { select: () => o, lean: () => o, sort: () => o, limit: () => o, then: (r, j) => Promise.resolve(v).then(r, j) }; return o; };
const res = () => { const r = { statusCode: 200 }; r.status = (c) => { r.statusCode = c; return r; }; r.json = (b) => { r.body = b; return r; }; return r; };
const call = (fn, req, r) => new Promise((resolve) => {
  const done = (e) => resolve(e || null);
  Promise.resolve(fn(req, r, done)).then(() => resolve(null), done);
});
const HR = { _id: 'u1', name: 'Hana', role: 'hr', permissions: [], employeeId: 'eHR' };
const id = (c) => c.repeat(24);
const row = (over = {}) => ({
  _id: id('a'), traineeId: id('f'), trainerId: id('e'), status: 'assigned', photos: [],
  save: async function () { this.saved = true; }, deleteOne: async () => {}, ...over,
});

test('upload filters: photos are images, presentations are PDF / PPT / PPTX', () => {
  assert.equal(isLmsImage({ originalname: 'a.jpg', mimetype: 'image/jpeg' }), true);
  assert.equal(isLmsImage({ originalname: 'a.pdf', mimetype: 'application/pdf' }), false);
  assert.equal(isLmsPresentation({ originalname: 'deck.pptx', mimetype: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }), true);
  assert.equal(isLmsPresentation({ originalname: 'x.exe', mimetype: 'application/octet-stream' }), false);
});

test('assign: one row per trainee with course, trainer, date and time', async (t) => {
  t.after(restore);
  let inserted;
  stub(Course, 'findById', () => q({ _id: id('c'), title: 'Face Makeup Fundamentals', subject: 'Face Makeup' }));
  stub(Employee, 'findById', () => q({ _id: id('e'), name: 'Anjali' }));
  stub(Employee, 'find', () => q([{ _id: id('1'), name: 'Sneha' }, { _id: id('2'), name: 'Divya' }]));
  stub(TrainingAssignment, 'insertMany', async (docs) => { inserted = docs; return docs; });
  const r = res();
  await call(createTrainings, { user: HR, body: { courseId: id('c'), trainerId: id('e'), traineeIds: [id('1'), id('2')], date: '2026-12-07', time: '10:00' } }, r);
  assert.equal(r.statusCode, 201);
  assert.equal(inserted.length, 2);
  assert.equal(inserted[0].trainerName, 'Anjali');
  assert.equal(inserted[1].traineeName, 'Divya');
  assert.equal(inserted[0].subject, 'Face Makeup');
  assert.equal(inserted[0].time, '10:00');
  assert.match(r.body.message, /2 trainees/);
});

test('steps: assigned → in training → submitted needs a photo → approved', async (t) => {
  t.after(restore);
  const a = row();
  stub(TrainingAssignment, 'findById', async () => a);
  await call(advanceTraining, { user: HR, params: { id: a._id } }, res());
  assert.equal(a.status, 'in_training');
  const r = res();
  const err = await call(advanceTraining, { user: HR, params: { id: a._id } }, r);
  assert.equal(r.statusCode, 400);
  assert.match(err.message, /result photo/);
  a.photos.push({ url: 'x' });
  await call(advanceTraining, { user: HR, params: { id: a._id } }, res());
  assert.equal(a.status, 'submitted');
  await call(advanceTraining, { user: HR, params: { id: a._id } }, res());
  assert.equal(a.status, 'approved');
  assert.equal(a.approvedByName, 'Hana');
  await call(reopenTraining, { user: HR, params: { id: a._id } }, res());
  assert.equal(a.status, 'in_training');
});

test('the trainer may move their training; a trainee may not', async (t) => {
  t.after(restore);
  const a = row();
  stub(TrainingAssignment, 'findById', async () => a);
  const trainer = { _id: 'u2', name: 'Anjali', role: 'employee', permissions: [], employeeId: id('e') };
  await call(advanceTraining, { user: trainer, params: { id: a._id } }, res());
  assert.equal(a.status, 'in_training');
  const trainee = { _id: 'u3', name: 'Sneha', role: 'employee', permissions: [], employeeId: id('f') };
  const r = res();
  await call(advanceTraining, { user: trainee, params: { id: a._id } }, r);
  assert.equal(r.statusCode, 403);
  assert.equal(a.status, 'in_training');
});

test('result photos go to Cloudinary; none can be added once approved', async (t) => {
  t.after(restore);
  const a = row({ status: 'in_training', photos: [] });
  stub(TrainingAssignment, 'findById', async () => a);
  stub(cloudinary.uploader, 'upload_stream', (opts, cb) => {
    assert.equal(opts.resource_type, 'image');
    assert.match(opts.folder, /team_n_crm\/lms\/results/);
    return { end: () => cb(null, { secure_url: 'https://res.cloudinary.com/x/image/upload/v1/team_n_crm/lms/results/p.jpg' }) };
  });
  await call(addTrainingPhoto, { user: HR, params: { id: a._id }, file: { buffer: Buffer.from('x'), originalname: 'p.jpg' } }, res());
  assert.equal(a.photos.length, 1);
  assert.equal(a.photos[0].byName, 'Hana');
  a.status = 'approved';
  const r = res();
  await call(addTrainingPhoto, { user: HR, params: { id: a._id }, file: { buffer: Buffer.from('x') } }, r);
  assert.equal(r.statusCode, 400);
});

test('a trainee only sees trainings they take or give', async (t) => {
  t.after(restore);
  let filter;
  stub(TrainingAssignment, 'find', (f) => { filter = f; return q([]); });
  await call(getTrainings, { user: { _id: 'u3', role: 'employee', permissions: [], employeeId: id('f') } }, res());
  assert.deepEqual(filter, { $or: [{ traineeId: id('f') }, { trainerId: id('f') }] });
});

test('learning path: needs courses; assigning makes one training per course on consecutive days', async (t) => {
  t.after(restore);
  const r0 = res();
  await call(createPath, { user: HR, body: { title: 'Makeup Artist path', courseIds: [] } }, r0);
  assert.equal(r0.statusCode, 400);

  let inserted;
  stub(LearningPath, 'findById', () => q({ _id: id('b'), title: 'Makeup Artist path', courseIds: [id('c'), id('d')] }));
  stub(Course, 'find', () => q([{ _id: id('d'), title: 'Bridal Makeup' }, { _id: id('c'), title: 'Face Makeup' }]));
  stub(Employee, 'findById', () => q({ _id: id('e'), name: 'Anjali' }));
  stub(Employee, 'find', () => q([{ _id: id('1'), name: 'Sneha' }]));
  stub(TrainingAssignment, 'insertMany', async (docs) => { inserted = docs; return docs; });
  const r = res();
  await call(assignPath, { user: HR, params: { id: id('b') }, body: { traineeIds: [id('1')], trainerId: id('e'), date: '2026-12-07', time: '10:00' } }, r);
  assert.equal(inserted.length, 2);
  assert.deepEqual(inserted.map((d) => d.courseTitle), ['Face Makeup', 'Bridal Makeup']); // path order
  assert.equal(inserted[1].date.getDate() - inserted[0].date.getDate(), 1);
});

test('course presentation: only HR uploads; stored as a raw file', async (t) => {
  t.after(restore);
  const c = { _id: id('c'), presentationUrl: '', save: async function () { this.saved = true; } };
  stub(Course, 'findById', async () => c);
  stub(cloudinary.uploader, 'upload_stream', (opts, cb) => {
    assert.equal(opts.resource_type, 'raw');
    return { end: () => cb(null, { secure_url: 'https://res.cloudinary.com/x/raw/upload/v1/team_n_crm/lms/presentations/deck.pptx' }) };
  });
  await call(uploadCoursePresentation, { user: HR, params: { id: c._id }, file: { buffer: Buffer.from('x'), originalname: 'deck.pptx' } }, res());
  assert.equal(c.presentationName, 'deck.pptx');
  const r = res();
  await call(uploadCoursePresentation, { user: { _id: 'e', role: 'employee', permissions: [] }, params: { id: c._id }, file: {} }, r);
  assert.equal(r.statusCode, 403);
});
