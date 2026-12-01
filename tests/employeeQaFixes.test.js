// Pure unit tests (no database, no network): node --test tests/employeeQaFixes.test.js
// HRMS QA fixes 2026-11-25 in employeeController:
//  - delete refuses (409) when the person has a staff login, work history, direct reports or heads a department; a record entered by
//    mistake goes, with its self-service login (2026-11-26)
//  - reporting-loop guard shared by updateEmployee and setReportingDetails
//  - updateEmployee follows a department-name change to its departmentId
//  - duplicate Timebox ids are refused (409) on update
import test from 'node:test';
import assert from 'node:assert/strict';
import Employee from '../models/Employee.js';
import User from '../models/User.js';
import Department from '../models/Department.js';
import AuditLog from '../models/AuditLog.js';
import {
  deleteEmployee,
  updateEmployee,
  reportingLoopError,
  deleteBlockedMessage,
} from '../controllers/employeeController.js';
import { EMPLOYEE_HISTORY } from '../services/employeeHistory.js';

const q = (v) => {
  const o = { select: () => o, lean: () => o, sort: () => o, populate: () => o, limit: () => o, then: (r, j) => Promise.resolve(v).then(r, j) };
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

test('reportingLoopError: self, loop and clean chains', async () => {
  const chain = { b: 'c', c: 'a', d: null };
  const find = async (id) => chain[id] ?? null;
  assert.equal(await reportingLoopError('a', null, find), null);
  assert.match(await reportingLoopError('a', 'a', find), /themselves/);
  assert.match(await reportingLoopError('a', 'b', find), /loop/);
  assert.equal(await reportingLoopError('a', 'd', find), null);
});

test('deleteBlockedMessage lists every reason, null when safe', () => {
  assert.equal(deleteBlockedMessage({ name: 'X', staffLoginRole: '', history: [], reportCount: 0, headOf: [] }), null);
  const msg = deleteBlockedMessage({ name: 'Asha', staffLoginRole: 'sales', history: ['bookings', 'attendance'], reportCount: 2, headOf: ['HR'] });
  assert.match(msg, /CRM login \(sales\)/);
  assert.match(msg, /work history \(bookings, attendance\)/);
  assert.match(msg, /2 staff/);
  assert.match(msg, /head of HR/);
  assert.match(msg, /Inactive or use Offboarding/);
});

// the record being deleted, its logins and its history — no database
const deleteSetup = ({ logins = [], history = [] } = {}) => {
  const seen = { removed: 0, loginsDeleted: [] };
  stub(Employee, 'findById', async () => ({ _id: 'e1', name: 'Asha', deleteOne: async () => { seen.removed++; } }));
  stub(User, 'find', () => q(logins));
  stub(User, 'deleteOne', async (f) => { seen.loginsDeleted.push(f._id); });
  stub(Employee, 'countDocuments', async () => 0);
  stub(Department, 'find', () => q([]));
  stub(AuditLog, 'create', async () => null);
  for (const h of EMPLOYEE_HISTORY) stub(h.model, 'exists', async () => (history.includes(h.label) ? { _id: 'x' } : null));
  return seen;
};

test('deleteEmployee refuses with 409 when a STAFF login is linked, deletes nothing', async (t) => {
  t.after(restore);
  const seen = deleteSetup({ logins: [{ _id: 'u1', role: 'sales' }] });
  const res = mockRes();
  await deleteEmployee({ params: { id: 'e1' }, user: { _id: 'u9' } }, res);
  assert.equal(res.statusCode, 409);
  assert.match(res.body.message, /CRM login \(sales\)/);
  assert.deepEqual([seen.removed, seen.loginsDeleted.length], [0, 0]);
});

test('deleteEmployee refuses with 409 when the person has work history, even with only a self-service login', async (t) => {
  t.after(restore);
  const seen = deleteSetup({ logins: [{ _id: 'u1', role: 'employee' }], history: ['bookings', 'payroll'] });
  const res = mockRes();
  await deleteEmployee({ params: { id: 'e1' }, user: { _id: 'u9' } }, res);
  assert.equal(res.statusCode, 409);
  assert.match(res.body.message, /work history \(bookings, payroll\)/);
  assert.match(res.body.message, /Inactive or use Offboarding/);
  assert.deepEqual([seen.removed, seen.loginsDeleted.length], [0, 0]);
});

test('a record entered by mistake is deleted with its self-service login (the HRMS invite gave it one)', async (t) => {
  t.after(restore);
  const seen = deleteSetup({ logins: [{ _id: 'u1', role: 'employee', name: 'Asha', email: 'a@x.in' }] });
  const res = mockRes();
  await deleteEmployee({ params: { id: 'e1' }, user: { _id: 'u9', role: 'hr' } }, res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.loginsRemoved, 1);
  assert.deepEqual(seen.loginsDeleted, ['u1']);
  assert.equal(seen.removed, 1);
});

test('a record with no login and no history is deleted as before', async (t) => {
  t.after(restore);
  const seen = deleteSetup();
  const res = mockRes();
  await deleteEmployee({ params: { id: 'e1' }, user: { _id: 'u9', role: 'hr' } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual([res.body.message, res.body.loginsRemoved, seen.removed], ['Employee removed', 0, 1]);
});

const fakeEmployee = (over = {}) => ({
  _id: 'e1', name: 'Asha', email: '', department: 'Operations', departmentId: 'dOps',
  reportingManagerId: 'm1', timeboxEmployeeId: 5, works: [], specialization: 'Artist',
  save: async function () { this.saved = true; },
  ...over,
});

test('updateEmployee follows a department name change to its id, clears manager + timebox', async (t) => {
  t.after(restore);
  const emp = fakeEmployee();
  stub(Employee, 'findById', (id) => (id === 'e1' && !emp.saved ? Promise.resolve(emp) : q(emp)));
  stub(Department, 'findOne', () => q({ _id: 'dHr' }));
  stub(AuditLog, 'create', async () => null);
  stub(Employee, 'findOne', () => q(null));
  const res = mockRes();
  await updateEmployee({
    params: { id: 'e1' }, user: { _id: 'u9', role: 'admin' },
    body: { department: 'HR', reportingManagerId: '', timeboxEmployeeId: null, timeboxName: '' },
  }, res);
  assert.equal(emp.department, 'HR');
  assert.equal(emp.departmentId, 'dHr');
  assert.equal(emp.reportingManagerId, null);
  assert.equal(emp.timeboxEmployeeId, null);
});

test('updateEmployee refuses a Timebox id linked to someone else (409)', async (t) => {
  t.after(restore);
  const emp = fakeEmployee({ timeboxEmployeeId: null });
  stub(Employee, 'findById', async () => emp);
  stub(Employee, 'findOne', () => q({ _id: 'e2', name: 'Other', employeeCode: 'TN002' }));
  const res = mockRes();
  await updateEmployee({ params: { id: 'e1' }, user: { _id: 'u9' }, body: { timeboxEmployeeId: 7 } }, res);
  assert.equal(res.statusCode, 409);
  assert.match(res.body.message, /already linked to Other/);
  assert.equal(emp.saved, undefined);
});
