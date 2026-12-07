// Course module videos from Dropbox (2026-12-04). Models stubbed — nothing is saved or fetched.
import test from 'node:test';
import assert from 'node:assert/strict';
import Course from '../models/Course.js';
import { getModuleVideo } from '../controllers/trainingController.js';
import { createCourse } from '../controllers/lmsController.js';

const q = (v) => { const o = { select: () => o, lean: () => o, then: (r, j) => Promise.resolve(v).then(r, j) }; return o; };
const res = () => { const r = { statusCode: 200 }; r.status = (c) => { r.statusCode = c; return r; }; r.json = (b) => { r.body = b; return r; }; return r; };
const call = (fn, req, r) => new Promise((resolve) => {
  const done = (e) => resolve(e || null);
  Promise.resolve(fn(req, r, done)).then(() => resolve(null), done);
});
const LINK = 'https://www.dropbox.com/scl/fi/abc123/Bridal-Base.mp4?rlkey=xyz&dl=0';

test('a module video gives a signed stream address for the player', async (t) => {
  const orig = Course.findById;
  const prev = process.env.MEDIA_STREAM_SECRET;
  process.env.MEDIA_STREAM_SECRET = 'test-secret';
  t.after(() => { Course.findById = orig; process.env.MEDIA_STREAM_SECRET = prev; });
  Course.findById = () => q({ modules: [{ title: 'Intro' }, { title: 'Base', videoUrl: LINK }] });
  const r = res();
  const err = await call(getModuleVideo, { params: { id: 'a'.repeat(24), index: '1' }, query: {}, user: { _id: 'u', role: 'employee' } }, r);
  assert.equal(err, null);
  assert.equal(r.body.ok, true);
  assert.match(r.body.path, /^\/marketing\/media\/stream\//);
  assert.equal(r.body.fileName, 'Bridal-Base.mp4');
});

test('a module without a video → 404', async (t) => {
  const orig = Course.findById;
  t.after(() => { Course.findById = orig; });
  Course.findById = () => q({ modules: [{ title: 'Intro' }] });
  const r = res();
  await call(getModuleVideo, { params: { id: 'a'.repeat(24), index: '0' }, query: {}, user: {} }, r);
  assert.equal(r.statusCode, 404);
});

test('saving a course refuses a module video that is not a Dropbox file link', async (t) => {
  const orig = Course.create;
  t.after(() => { Course.create = orig; });
  let created = null;
  Course.create = async (d) => { created = d; return d; };
  const HR = { _id: 'u', role: 'admin', permissions: [] };
  const r = res();
  const err = await call(createCourse, { user: HR, body: { title: 'X', modules: [{ title: 'Base', videoUrl: 'https://youtube.com/watch?v=1' }] } }, r);
  assert.equal(r.statusCode, 400);
  assert.match(err.message, /"Base": Only Dropbox links/);
  assert.equal(created, null);
  const r2 = res();
  await call(createCourse, { user: HR, body: { title: 'X', modules: [{ title: 'Base', videoUrl: LINK }] } }, r2);
  assert.equal(created.modules[0].videoUrl, LINK);
});
