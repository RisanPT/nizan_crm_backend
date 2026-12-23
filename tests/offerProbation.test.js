// Offer probation per offer + salary after probation (2026-12-16).
// Mongoose statics are stubbed — nothing touches MongoDB.
import test from 'node:test';
import assert from 'node:assert/strict';
import JobRole from '../models/JobRole.js';
import Employee from '../models/Employee.js';
import Offer from '../models/Offer.js';
import OfferLetterTemplate from '../models/OfferLetterTemplate.js';
import Candidate from '../models/Candidate.js';
import JobPost from '../models/JobPost.js';
import Onboarding from '../models/Onboarding.js';
import OnboardingTemplate from '../models/OnboardingTemplate.js';
import { createOffer, updateOffer, linkHiredCandidateToOnboarding } from '../controllers/recruitmentController.js';

OnboardingTemplate.find = () => ({ lean: async () => [] });

const q = (v) => {
  const o = { select: () => o, lean: () => o, sort: () => o, populate: () => o, then: (r, j) => Promise.resolve(v).then(r, j) };
  return o;
};
const stubs = [];
const stub = (obj, name, fn) => { stubs.push([obj, name, obj[name]]); obj[name] = fn; };
const restore = () => { while (stubs.length) { const [o, n, f] = stubs.pop(); o[n] = f; } };
const mockRes = () => {
  const r = { statusCode: 200, body: undefined };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};
const call = async (handler, req) => {
  const res = mockRes();
  let error = null;
  await handler(req, res, (e) => { error = e; });
  return { res, error };
};
const HR = { _id: 'u1', name: 'Hana', role: 'hr', permissions: [] };

const offerFor = async (body) => {
  let created = null;
  stub(Candidate, 'findById', () => q({ _id: 'c1', name: 'Jumana', jobTitle: 'Digital Marketing Executive', stage: 'interview', save: async () => {} }));
  stub(OfferLetterTemplate, 'findOne', () => q(null));
  stub(Offer, 'create', async (d) => { created = d; return d; });
  const { error } = await call(createOffer, { user: HR, body: { candidateId: 'c1', department: 'Marketing', ...body } });
  restore();
  assert.equal(error, null);
  return created;
};

test('probation: not sent → 3 (old default); 0 = none; 2 kept; junk → 3', async () => {
  assert.equal((await offerFor({})).probationMonths, 3);
  assert.equal((await offerFor({ probationMonths: 0 })).probationMonths, 0);
  assert.equal((await offerFor({ probationMonths: '2' })).probationMonths, 2);
  assert.equal((await offerFor({ probationMonths: 'abc' })).probationMonths, 3);
});

test('salary after probation saved; responsibilities trimmed, blanks dropped, bullets kept', async () => {
  const o = await offerFor({
    salary: 15000, salaryAfterProbation: 18000,
    responsibilities: ['Campaign Management', '  - Plan and run paid campaigns ', '', 'Content Creation'],
  });
  assert.equal(o.salaryAfterProbation, 18000);
  assert.deepEqual(o.responsibilities, ['Campaign Management', '- Plan and run paid campaigns', 'Content Creation']);
});

test('edit: probation can be set to 0 (it used to jump back to 3)', async () => {
  const offer = { status: 'sent', department: 'Marketing', probationMonths: 3, salaryAfterProbation: 0, save: async function () { this.saved = true; } };
  stub(Offer, 'findById', async () => offer);
  const { error } = await call(updateOffer, { user: HR, params: { id: 'o1' }, body: { probationMonths: 0, salaryAfterProbation: 20000 } });
  restore();
  assert.equal(error, null);
  assert.equal(offer.probationMonths, 0);
  assert.equal(offer.salaryAfterProbation, 20000);
});

const hire = async (offer) => {
  stub(JobRole, 'findOne', () => q(null));
  stub(Onboarding, 'findOne', () => q(null));
  stub(Offer, 'findOne', () => q(null));
  stub(JobPost, 'findById', () => q(null));
  stub(Employee, 'findOne', () => q(null));
  stub(Employee, 'find', () => q([]));
  let emp = null;
  stub(Employee, 'create', async (d) => { emp = { _id: 'e1', ...d }; return emp; });
  stub(Onboarding, 'create', async (d) => d);
  await linkHiredCandidateToOnboarding({ _id: 'c1', name: 'Jumana', email: '', jobTitle: 'Helper' }, null, { save: async () => {}, ...offer });
  restore();
  return emp;
};

test('hire with 2 months probation → probation, ends 2 months after joining', async () => {
  const emp = await hire({ probationMonths: 2, joiningDate: new Date('2026-12-18T00:00:00Z'), salary: 15000 });
  assert.equal(emp.employmentStatus, 'probation');
  assert.equal(emp.probationEndDate.toISOString().slice(0, 10), '2027-02-18');
});

test('hire with no probation → confirmed, no end date', async () => {
  const emp = await hire({ probationMonths: 0, joiningDate: new Date('2026-12-18T00:00:00Z'), salary: 15000 });
  assert.equal(emp.employmentStatus, 'confirmed');
  assert.equal(emp.probationEndDate, undefined);
});
