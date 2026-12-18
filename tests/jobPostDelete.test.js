// Job post delete keeps applicants (2026-12-17). Mongoose statics stubbed — no MongoDB.
import test from 'node:test';
import assert from 'node:assert/strict';
import Offer from '../models/Offer.js';
import Candidate from '../models/Candidate.js';
import JobPost from '../models/JobPost.js';
import { deleteJobPost } from '../controllers/recruitmentController.js';

const q = (v) => {
  const o = { select: () => o, lean: () => o, then: (r, j) => Promise.resolve(v).then(r, j) };
  return o;
};
const stubs = [];
const stub = (obj, name, fn) => { stubs.push([obj, name, obj[name]]); obj[name] = fn; };
const restore = () => { while (stubs.length) { const [o, n, f] = stubs.pop(); o[n] = f; } };
const call = async (req) => {
  const res = { statusCode: 200 };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  let error = null;
  await deleteJobPost(req, res, (e) => { error = e; });
  return { res, error };
};
const HR = { _id: 'u1', name: 'Hana', role: 'hr', permissions: [] };

test('post with applicants is deleted; candidates + offers unlinked, title kept', async () => {
  const updates = [];
  let deleted = null;
  stub(JobPost, 'findById', () => q({ _id: 'j1', title: 'Digital Marketing Executive', department: 'Marketing' }));
  stub(Candidate, 'updateMany', async (f, u) => { updates.push(['cand', f, u]); return { modifiedCount: f.jobTitle ? 0 : 2 }; });
  stub(Offer, 'updateMany', async (f, u) => { updates.push(['offer', f, u]); return { modifiedCount: 1 }; });
  stub(JobPost, 'findByIdAndDelete', async (id) => { deleted = id; return { _id: id }; });
  const { res, error } = await call({ user: HR, params: { id: 'j1' } });
  restore();
  assert.equal(error, null);
  assert.equal(deleted, 'j1');
  assert.deepEqual(updates[0], ['cand', { jobPostId: 'j1', jobTitle: { $in: ['', null] } }, { $set: { jobTitle: 'Digital Marketing Executive' } }]);
  assert.deepEqual(updates[1], ['cand', { jobPostId: 'j1' }, { $set: { jobPostId: null } }]);
  assert.deepEqual(updates[2], ['offer', { jobPostId: 'j1' }, { $set: { jobPostId: null } }]);
  assert.equal(res.body.unlinkedCandidates, 2);
  assert.match(res.body.message, /2 applicant\(s\) kept in Candidates/);
});

test('missing post → 404, nothing changed', async () => {
  let touched = false;
  stub(JobPost, 'findById', () => q(null));
  stub(Candidate, 'updateMany', async () => { touched = true; });
  stub(JobPost, 'findByIdAndDelete', async () => { touched = true; });
  const { res, error } = await call({ user: HR, params: { id: 'nope' } });
  restore();
  assert.ok(error);
  assert.equal(res.statusCode, 404);
  assert.equal(touched, false);
});

test('a non-HR user is refused', async () => {
  let touched = false;
  stub(JobPost, 'findByIdAndDelete', async () => { touched = true; });
  const { error } = await call({ user: { _id: 'x', role: 'sales', permissions: [] }, params: { id: 'j1' } });
  restore();
  assert.ok(error);
  assert.equal(touched, false);
});
