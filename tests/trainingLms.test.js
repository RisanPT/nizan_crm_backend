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
  createTrainings, advanceTraining, reopenTraining, addTrainingPhoto, removeTrainingPhoto, getTrainings, assignPath, createPath, uploadCoursePresentation,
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
/// TrainingAssignment.findOneAndUpdate on [r] as Mongo does it (2026-12-17: every step is a conditional write) — the filter's status /
/// photo guards, then $set / $push / $pull. Each filter is kept in [seen].
const conditional = (r, seen = []) => async (filter, update) => {
  seen.push(filter);
  if (filter.status !== undefined && filter.status !== r.status) return null;
  if (filter['photos.0'] && !(r.photos || []).length) return null;
  if (filter['photos.19'] && r.photos.length >= 20) return null;
  if (filter['photos.url'] && !r.photos.some((p) => p.url === filter['photos.url'])) return null;
  Object.assign(r, update.$set || {});
  if (update.$push?.photos) r.photos.push(update.$push.photos);
  if (update.$pull?.photos) r.photos = r.photos.filter((p) => p.url !== update.$pull.photos.url);
  return r;
};
const stubRow = (a, seen) => {
  stub(TrainingAssignment, 'findById', async () => a);
  stub(TrainingAssignment, 'findOneAndUpdate', conditional(a, seen));
};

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
  stubRow(a);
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
  stubRow(a);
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
  stubRow(a);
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
  assert.equal(r.statusCode, 409);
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

// ── 2026-12-17: the review fixes ─────────────────────────────────────────────

test('nobody approves (or sends back) her own training — not even HR; HR cannot assign a trainer as her own trainee', async (t) => {
  t.after(restore);
  const a = row({ status: 'submitted', traineeId: 'eHR', photos: [{ url: 'x' }] });
  stubRow(a);
  const r = res();
  const err = await call(advanceTraining, { user: HR, params: { id: a._id } }, r);
  assert.equal(r.statusCode, 403);
  assert.equal(err.message, 'HR or the Artist Head approves your training — not you');
  assert.equal(a.status, 'submitted');
  const back = res();
  const err2 = await call(reopenTraining, { user: HR, params: { id: a._id } }, back);
  assert.equal(back.statusCode, 403);
  assert.equal(err2.message, 'HR or the Artist Head sends back your training — not you');
  assert.equal(a.status, 'submitted');
  // another HR approves it
  await call(advanceTraining, { user: { ...HR, _id: 'u7', name: 'Huda', employeeId: 'eHR2' }, params: { id: a._id } }, res());
  assert.equal(a.status, 'approved');

  let inserted = false;
  stub(TrainingAssignment, 'insertMany', async (docs) => { inserted = true; return docs; });
  for (const [fn, req] of [
    [createTrainings, { user: HR, body: { courseId: id('c'), trainerId: id('1'), traineeIds: [id('2'), id('1')], date: '2026-12-20' } }],
    [assignPath, { user: HR, params: { id: id('b') }, body: { trainerId: id('1'), traineeIds: [id('1')], date: '2026-12-20' } }],
  ]) {
    stub(LearningPath, 'findById', () => q({ _id: id('b'), title: 'Path', courseIds: [id('c')] }));
    const rr = res();
    const e = await call(fn, req, rr);
    assert.equal(rr.statusCode, 400);
    assert.equal(e.message, 'The trainer can’t also be one of the trainees — choose another trainer');
  }
  assert.equal(inserted, false);
});

test('advance { from }: a stale button or a double tap is refused (409) — the step is written only where it was read', async (t) => {
  t.after(restore);
  const seen = [];
  const a = row({ status: 'submitted', photos: [{ url: 'x' }] });
  stubRow(a, seen);
  // the trainer's stale "Start" on a training she already submitted: no approval without anyone seeing the photos
  const trainer = { _id: 'u2', name: 'Anjali', role: 'employee', permissions: [], employeeId: id('e') };
  const r = res();
  const err = await call(advanceTraining, { user: trainer, params: { id: a._id }, body: { from: 'assigned' } }, r);
  assert.equal(r.statusCode, 409);
  assert.equal(err.message, 'This training changed — look again.');
  assert.equal(a.status, 'submitted');
  const r2 = res();
  await call(advanceTraining, { user: HR, params: { id: a._id }, body: { from: 'in_training' } }, r2);
  assert.equal(r2.statusCode, 409, 'HR saw it before it was submitted');
  assert.equal(a.status, 'submitted');
  assert.equal(seen.length, 0, 'nothing written');
  await call(advanceTraining, { user: HR, params: { id: a._id }, body: { from: 'submitted' } }, res());
  assert.equal(a.status, 'approved');
  assert.deepEqual(seen.at(-1), { _id: a._id, status: 'submitted' });

  // a double tap: both read "assigned"; the second write matches nothing → 409, no step skipped
  const b = row();
  const snapshot = { ...b, photos: [] };
  stub(TrainingAssignment, 'findById', async () => ({ ...snapshot }));
  stub(TrainingAssignment, 'findOneAndUpdate', conditional(b));
  const first = res();
  await call(advanceTraining, { user: HR, params: { id: b._id }, body: { from: 'assigned' } }, first);
  assert.equal(first.statusCode, 200);
  const second = res();
  const e2 = await call(advanceTraining, { user: HR, params: { id: b._id } }, second); // an old app: no from — still guarded
  assert.equal(second.statusCode, 409);
  assert.equal(e2.message, 'This training changed — look again.');
  assert.equal(b.status, 'in_training');

  // submitted needs a photo still there when it is written
  const c = row({ status: 'in_training', photos: [{ url: 'x' }] });
  const read = { ...c, photos: [...c.photos] }; // read with its photo…
  stub(TrainingAssignment, 'findById', async () => read);
  c.photos = []; // …removed before the write
  stub(TrainingAssignment, 'findOneAndUpdate', conditional(c, seen));
  const r3 = res();
  await call(advanceTraining, { user: HR, params: { id: c._id }, body: { from: 'in_training' } }, r3);
  assert.equal(r3.statusCode, 409);
  assert.deepEqual(seen.at(-1)['photos.0'], { $exists: true });
});

test('send back { from }: refused when the training moved on', async (t) => {
  t.after(restore);
  const a = row({ status: 'in_training' });
  stubRow(a);
  const r = res();
  await call(reopenTraining, { user: HR, params: { id: a._id }, body: { from: 'submitted' } }, r);
  assert.equal(r.statusCode, 409);
  a.status = 'submitted';
  await call(reopenTraining, { user: HR, params: { id: a._id }, body: { from: 'submitted' } }, res());
  assert.equal(a.status, 'in_training');
});

test('result photos change only while In training — not once it is assigned only, submitted or approved (409)', async (t) => {
  t.after(restore);
  const a = row({ photos: [{ url: 'https://res.cloudinary.com/x/p.jpg' }] });
  stubRow(a);
  let uploaded = 0;
  stub(cloudinary.uploader, 'upload_stream', (opts, cb) => ({ end: () => { uploaded += 1; cb(null, { secure_url: 'https://res.cloudinary.com/x/q.jpg' }); } }));
  for (const status of ['assigned', 'submitted', 'approved']) {
    a.status = status;
    const add = res();
    const e = await call(addTrainingPhoto, { user: HR, params: { id: a._id }, file: { buffer: Buffer.from('x'), originalname: 'q.jpg' } }, add);
    assert.equal(add.statusCode, 409, status);
    assert.ok(e.message.length > 10, e.message);
    const del = res();
    await call(removeTrainingPhoto, { user: HR, params: { id: a._id }, body: { url: a.photos[0].url } }, del);
    assert.equal(del.statusCode, 409, status);
  }
  assert.equal(uploaded, 0, 'refused before anything is uploaded');
  assert.equal(a.photos.length, 1);
  a.status = 'in_training';
  await call(removeTrainingPhoto, { user: HR, params: { id: a._id }, body: { url: a.photos[0].url } }, res());
  assert.equal(a.photos.length, 0);
});

test('the trainer (a fellow artist) gets a training without the trainee\'s rejected work, its note without whose it was', async (t) => {
  t.after(restore);
  const notes = 'For the rejected video of Riya Menon (#BK-2425): Editing (colour, cuts, music)';
  const rows = [
    { _id: id('a'), trainerId: id('e'), traineeId: id('f'), status: 'assigned', notes, portfolioItemId: id('9'), photos: [] },
    { _id: id('b'), trainerId: id('d'), traineeId: id('e'), status: 'assigned', notes, portfolioItemId: id('9'), photos: [] },
  ];
  stub(TrainingAssignment, 'find', () => q(rows));
  const trainer = { _id: 'u2', name: 'Anjali', role: 'employee', permissions: [], employeeId: id('e') };
  const r = res();
  await call(getTrainings, { user: trainer }, r);
  const [given, taken] = r.body;
  assert.equal(given.portfolioItemId, undefined);
  assert.equal(given.notes, 'For a rejected video: Editing (colour, cuts, music)');
  assert.equal(String(taken.portfolioItemId), id('9'), 'her own training: whole');
  assert.equal(taken.notes, notes);
  const hr = res();
  await call(getTrainings, { user: HR }, hr);
  assert.deepEqual(hr.body.map((x) => x.notes), [notes, notes], 'HR: whole');
  assert.equal(rows[0].notes, notes, 'the stored row is untouched');

  // the answer to her own step is the trainer's view too
  const a = row({ notes, portfolioItemId: id('9') });
  stubRow(a);
  const step = res();
  await call(advanceTraining, { user: trainer, params: { id: a._id }, body: { from: 'assigned' } }, step);
  assert.equal(step.body.status, 'in_training');
  assert.equal(step.body.portfolioItemId, undefined);
  assert.equal(step.body.notes, 'For a rejected video: Editing (colour, cuts, music)');
});
