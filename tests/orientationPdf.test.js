// Orientation plan PDF (2026-12-02): HR uploads / replaces / removes the
// department's PDF; anyone signed in opens it through the server.
// Cloudinary, fetch and the database are stubbed — nothing is uploaded or saved.
import test from 'node:test';
import assert from 'node:assert/strict';
import OrientationPlan from '../models/OrientationPlan.js';
import { cloudinary } from '../config/cloudinary.js';
import {
  uploadOrientationDocument,
  removeOrientationDocument,
  openOrientationDocument,
} from '../controllers/lmsController.js';
import { isOrientationPdf } from '../middleware/orientationDocUpload.js';
import { isOurOrientationUrl } from '../utils/orientationMedia.js';

const stubs = [];
const stub = (obj, name, fn) => { stubs.push([obj, name, obj[name]]); obj[name] = fn; };
const restore = () => { while (stubs.length) { const [o, n, f] = stubs.pop(); o[n] = f; } };
const q = (v) => {
  const o = { select: () => o, lean: () => o, then: (r, j) => Promise.resolve(v).then(r, j) };
  return o;
};
const mockRes = () => {
  const r = { statusCode: 200, headers: {}, body: undefined, ended: null };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
  r.end = (b) => { r.ended = b; };
  return r;
};
// asyncHandler passes errors to next(); collect them.
const call = (fn, req, res) => new Promise((resolve) => {
  const done = (err) => resolve(err || null);
  Promise.resolve(fn(req, res, done)).then(() => resolve(null), done);
});

const cloud = process.env.CLOUDINARY_CLOUD_NAME || 'demo';
const OLD = `https://res.cloudinary.com/${cloud}/raw/upload/v1/team_n_crm/orientation/old_ab.pdf`;
const NEW = `https://res.cloudinary.com/${cloud}/raw/upload/v2/team_n_crm/orientation/bridal_cd.pdf`;
const HR = { _id: 'u1', name: 'Hana HR', role: 'hr', permissions: [] };
const pdf = { originalname: 'Bridal Orientation.pdf', mimetype: 'application/pdf', size: 1234, buffer: Buffer.from('%PDF-1.4') };

const planDoc = (over = {}) => ({
  _id: 'p1', roleTitle: 'Bridal Artist', documentUrl: '', documentName: '',
  save: async function () { this.saved = true; }, ...over,
});

test('only real PDFs are accepted; only our orientation folder counts as ours', () => {
  assert.equal(isOrientationPdf(pdf), true);
  assert.equal(isOrientationPdf({ originalname: 'x.pdf', mimetype: 'application/octet-stream' }), true);
  assert.equal(isOrientationPdf({ originalname: 'x.docx', mimetype: 'application/pdf' }), false);
  assert.equal(isOrientationPdf({ originalname: 'x.pdf', mimetype: 'image/png' }), false);
  assert.equal(isOurOrientationUrl(NEW), true);
  assert.equal(isOurOrientationUrl(`https://res.cloudinary.com/${cloud}/raw/upload/v1/team_n_crm/mail/a.pdf`), false);
  assert.equal(isOurOrientationUrl('https://evil.example/team_n_crm/orientation/a.pdf'), false);
});

test('HR upload replaces the PDF and removes the old file', async (t) => {
  t.after(restore);
  const plan = planDoc({ documentUrl: OLD, documentName: 'old.pdf' });
  let destroyed = null;
  stub(OrientationPlan, 'findById', async () => plan);
  stub(cloudinary.uploader, 'upload_stream', (opts, cb) => {
    assert.equal(opts.resource_type, 'raw');
    assert.equal(opts.folder, 'team_n_crm/orientation');
    return { end: () => cb(null, { secure_url: NEW, bytes: 1234 }) };
  });
  stub(cloudinary.uploader, 'destroy', async (id) => { destroyed = id; });
  const res = mockRes();
  const err = await call(uploadOrientationDocument, { params: { id: 'p1' }, file: pdf, user: HR }, res);
  assert.equal(err, null);
  assert.equal(plan.saved, true);
  assert.equal(plan.documentUrl, NEW);
  assert.equal(plan.documentName, 'Bridal Orientation.pdf');
  assert.equal(plan.documentUploadedBy, 'Hana HR');
  assert.equal(destroyed, 'team_n_crm/orientation/old_ab.pdf');
});

test('a plain employee cannot upload', async (t) => {
  t.after(restore);
  const plan = planDoc();
  stub(OrientationPlan, 'findById', async () => plan);
  const res = mockRes();
  const err = await call(uploadOrientationDocument, { params: { id: 'p1' }, file: pdf, user: { _id: 'e', role: 'employee', permissions: [] } }, res);
  assert.equal(res.statusCode, 403);
  assert.ok(err);
  assert.notEqual(plan.saved, true);
});

test('HR remove clears the fields and deletes the file', async (t) => {
  t.after(restore);
  const plan = planDoc({ documentUrl: NEW, documentName: 'b.pdf', documentSize: 9 });
  let destroyed = null;
  stub(OrientationPlan, 'findById', async () => plan);
  stub(cloudinary.uploader, 'destroy', async (id) => { destroyed = id; });
  const res = mockRes();
  await call(removeOrientationDocument, { params: { id: 'p1' }, user: HR }, res);
  assert.equal(plan.documentUrl, '');
  assert.equal(plan.documentName, '');
  assert.equal(destroyed, 'team_n_crm/orientation/bridal_cd.pdf');
});

test('open streams the PDF inline, retrying via a signed link when Cloudinary says 401', async (t) => {
  t.after(restore);
  stub(OrientationPlan, 'findById', () => q({ documentUrl: NEW, documentName: 'Bridal Orientation.pdf' }));
  const seen = [];
  stub(globalThis, 'fetch', async (url) => {
    seen.push(url);
    if (url === NEW) return { ok: false, status: 401 };
    return { ok: true, status: 200, arrayBuffer: async () => Buffer.from('%PDF-1.4 data') };
  });
  const res = mockRes();
  const err = await call(openOrientationDocument, { params: { id: 'p1' }, query: {}, user: { _id: 'e', role: 'employee' } }, res);
  assert.equal(err, null);
  assert.equal(seen.length, 2);
  assert.equal(res.headers['content-type'], 'application/pdf');
  assert.match(res.headers['content-disposition'], /^inline; filename="Bridal Orientation.pdf"/);
  assert.equal(res.ended.toString(), '%PDF-1.4 data');
});

test('open answers 404 when no PDF is uploaded', async (t) => {
  t.after(restore);
  stub(OrientationPlan, 'findById', () => q({ documentUrl: '' }));
  const res = mockRes();
  const err = await call(openOrientationDocument, { params: { id: 'p1' }, query: {}, user: HR }, res);
  assert.equal(res.statusCode, 404);
  assert.match(err.message, /No orientation PDF/);
});
