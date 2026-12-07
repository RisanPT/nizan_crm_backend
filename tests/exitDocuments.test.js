// Exit documents + editable exit checklist (2026-12-03). Models are stubbed —
// nothing touches a database.
import test from 'node:test';
import assert from 'node:assert/strict';
import Offboarding from '../models/Offboarding.js';
import OffboardingTemplate from '../models/OffboardingTemplate.js';
import {
  BUILT_IN_CLEARANCE,
  cleanTemplateItems,
  markDocIssued,
  resolveClearanceTemplate,
} from '../utils/offboardingTemplates.js';
import { markExitDocument, saveClearanceTemplate, updateOffboarding } from '../controllers/offboardingController.js';

const stubs = [];
const stub = (obj, name, fn) => { stubs.push([obj, name, obj[name]]); obj[name] = fn; };
const restore = () => { while (stubs.length) { const [o, n, f] = stubs.pop(); o[n] = f; } };
const q = (v) => {
  const o = { select: () => o, lean: () => o, sort: () => o, then: (r, j) => Promise.resolve(v).then(r, j) };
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
const row = (over = {}) => ({
  _id: 'x1', employeeId: 'e1', status: 'in_progress', issuedDocs: [], experienceLetterIssued: false,
  clearanceItems: [
    { label: 'Return assets / kit', cleared: false, docKey: '' },
    { label: 'Final payslip issued', cleared: false, docKey: 'final_payslip' },
  ],
  save: async function () { this.saved = true; }, populate: async function () { return this; },
  ...over,
});

test('built-in checklist: the 5 clearance items + the 4 exit documents', () => {
  assert.equal(BUILT_IN_CLEARANCE.length, 9);
  assert.deepEqual(BUILT_IN_CLEARANCE.filter((i) => i.docKey).map((i) => i.docKey),
    ['final_payslip', 'experience_letter', 'salary_certificate', 'settlement_statement']);
});

test('issuing a document ticks its linked item and records who/when', () => {
  const r = row();
  markDocIssued(r, 'final_payslip', 'Hana');
  assert.equal(r.clearanceItems[1].cleared, true);
  assert.equal(r.clearanceItems[0].cleared, false);
  assert.equal(r.issuedDocs[0].key, 'final_payslip');
  assert.equal(r.issuedDocs[0].issuedByName, 'Hana');
  markDocIssued(r, 'final_payslip', 'Hana'); // again: updated, not duplicated
  assert.equal(r.issuedDocs.length, 1);
});

test('an older exit without the item gets it added, already ticked', () => {
  const r = row();
  markDocIssued(r, 'salary_certificate', 'Hana');
  const added = r.clearanceItems.find((i) => i.docKey === 'salary_certificate');
  assert.equal(added.cleared, true);
  assert.equal(added.label, 'Salary certificate issued');
});

test('experience letter issued also sets the old flag', () => {
  const r = row();
  markDocIssued(r, 'experience_letter', 'Hana');
  assert.equal(r.experienceLetterIssued, true);
});

test('unknown documents are ignored', () => {
  const r = row();
  assert.equal(markDocIssued(r, 'passport', 'x'), false);
  assert.equal(r.issuedDocs.length, 0);
});

test('endpoint: HR marks a document issued; unknown key → 400', async (t) => {
  t.after(restore);
  const r = row();
  stub(Offboarding, 'findById', async () => r);
  const res = mockRes();
  await call(markExitDocument, { user: HR, params: { id: 'x1', key: 'final_payslip' } }, res);
  assert.equal(r.saved, true);
  assert.equal(r.clearanceItems[1].cleared, true);
  const res2 = mockRes();
  await call(markExitDocument, { user: HR, params: { id: 'x1', key: 'nope' } }, res2);
  assert.equal(res2.statusCode, 400);
});

test('an older app saving the checklist without docKey keeps the link', async (t) => {
  t.after(restore);
  const r = row();
  stub(Offboarding, 'findById', async () => r);
  const res = mockRes();
  await call(updateOffboarding, {
    user: HR, params: { id: 'x1' },
    body: { clearanceItems: [{ label: 'Return assets / kit', cleared: true }, { label: 'Final payslip issued', cleared: false }] },
  }, res);
  assert.equal(r.clearanceItems[1].docKey, 'final_payslip');
});

test('template: department → default → built-in', async (t) => {
  t.after(restore);
  stub(OffboardingTemplate, 'find', (f) => q([
    { deptKey: 'finance', items: [{ label: 'Hand over cheque books', docKey: '' }] },
    { deptKey: '', items: [{ label: 'Default item', docKey: '' }] },
  ].filter((x) => f.deptKey.$in.includes(x.deptKey))));
  assert.equal((await resolveClearanceTemplate('Finance')).items[0].label, 'Hand over cheque books');
  assert.equal((await resolveClearanceTemplate('Sales')).items[0].label, 'Default item');
  restore();
  stub(OffboardingTemplate, 'find', () => q([]));
  assert.equal((await resolveClearanceTemplate('Sales')).source, 'built-in');
});

test('template items are cleaned; a document can be linked once only', () => {
  assert.deepEqual(cleanTemplateItems([{ label: ' ID card returned ', docKey: 'bogus' }, { label: '' }]), [{ label: 'ID card returned', docKey: '' }]);
  assert.throws(() => cleanTemplateItems([]), /at least one/);
  assert.throws(() => cleanTemplateItems([{ label: 'a', docKey: 'final_payslip' }, { label: 'b', docKey: 'final_payslip' }]), /Only one/);
});

test('only HR saves templates', async (t) => {
  t.after(restore);
  let saved = null;
  stub(OffboardingTemplate, 'findOneAndUpdate', async (f, u) => { saved = f; return u.$set; });
  const res = mockRes();
  await call(saveClearanceTemplate, { user: HR, body: { department: 'Finance', items: [{ label: 'x' }] } }, res);
  assert.deepEqual(saved, { deptKey: 'finance' });
  const res2 = mockRes();
  await call(saveClearanceTemplate, { user: { _id: 'e', role: 'employee', permissions: [] }, body: { items: [{ label: 'x' }] } }, res2);
  assert.equal(res2.statusCode, 403);
});
