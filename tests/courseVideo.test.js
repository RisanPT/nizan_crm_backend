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

test('saving a course refuses a video link that is neither YouTube nor a Dropbox file', async (t) => {
  const orig = Course.create;
  t.after(() => { Course.create = orig; });
  let created = null;
  Course.create = async (d) => { created = d; return d; };
  const HR = { _id: 'u', role: 'admin', permissions: [] };
  const r = res();
  const err = await call(createCourse, { user: HR, body: { title: 'X', modules: [{ title: 'Base', videoUrl: 'https://vimeo.com/123' }] } }, r);
  assert.equal(r.statusCode, 400);
  assert.match(err.message, /"Base": Use a YouTube video link or a Dropbox link/);
  assert.equal(created, null);
  const r2 = res();
  await call(createCourse, { user: HR, body: { title: 'X', modules: [{ title: 'Base', videoUrl: LINK }] } }, r2);
  assert.equal(created.modules[0].videoUrl, LINK);
});

test('YouTube links are accepted in every pasted form and saved as one form', async (t) => {
  const orig = Course.create;
  t.after(() => { Course.create = orig; });
  let created = null;
  Course.create = async (d) => { created = d; return d; };
  const HR = { _id: 'u', role: 'admin', permissions: [] };
  const forms = [
    'https://youtu.be/dQw4w9WgXcQ?si=abc',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30s',
    'https://m.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtube.com/shorts/dQw4w9WgXcQ?feature=share',
    'https://www.youtube.com/embed/dQw4w9WgXcQ',
    'https://www.youtube.com/live/dQw4w9WgXcQ',
  ];
  for (const f of forms) {
    await call(createCourse, { user: HR, body: { title: 'X', modules: [{ title: 'Base', videoUrl: f }] } }, res());
    assert.equal(created.modules[0].videoUrl, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', f);
  }
  created = null;
  const r = res();
  const err = await call(createCourse, { user: HR, body: { title: 'X', modules: [{ title: 'Base', videoUrl: 'https://www.youtube.com/playlist?list=PL123' }] } }, r);
  assert.equal(r.statusCode, 400);
  assert.match(err.message, /not a link to one video/);
  assert.equal(created, null);
});

test('a YouTube module video answers with its id (nothing streamed through the server)', async (t) => {
  const orig = Course.findById;
  t.after(() => { Course.findById = orig; });
  Course.findById = () => q({ modules: [{ title: 'Base', videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }] });
  const r = res();
  const err = await call(getModuleVideo, { params: { id: 'a'.repeat(24), index: '0' }, query: {}, user: { _id: 'u', role: 'employee' } }, r);
  assert.equal(err, null);
  assert.deepEqual(r.body, { ok: true, kind: 'youtube', youtubeId: 'dQw4w9WgXcQ' });
});
