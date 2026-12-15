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
  assert.match(msg, /Inactive or complete Offboarding first/);
});

// ── Delete (2026-11-26 & 2026-12-02): mistakes without history go; leavers can be deleted with cleanup ──
const HR = { _id: 'hr1', role: 'hr', permissions: [] };
const ADMIN = { _id: 'ad1', role: 'admin', permissions: [] };
const deleteSetup = ({ emp = {}, logins = [], history = [], reports = [], heads = [], manager = null } = {}) => {
  const calls = { removed: 0, usersDeleted: null, reportsMovedTo: undefined, deptCleared: false };
  const doc = { _id: 'e1', name: 'Asha', deleteOne: async () => { calls.removed++; }, ...emp };
  stub(Employee, 'findById', (id) => q(id === 'e1' ? doc : manager));
  stub(User, 'find', () => q(logins));
  stub(Employee, 'find', () => q(reports));
  stub(Department, 'find', () => q(heads));
  stub(Employee, 'updateMany', async (f, u) => { calls.reportsMovedTo = u.$set.reportingManagerId; });
  stub(Department, 'updateMany', async () => { calls.deptCleared = true; });
  stub(User, 'deleteMany', async (f) => { calls.usersDeleted = f._id.$in; });
  stub(AuditLog, 'create', async () => null);
  for (const h of EMPLOYEE_HISTORY) stub(h.model, 'exists', async () => (history.includes(h.label) ? { _id: 'x' } : null));
  return calls;
};
const offLogin = { _id: 'u1', email: 'asha@x.in', role: 'employee', active: false };

test('deleteEmployee refuses with 409 when a STAFF login is linked, deletes nothing', async (t) => {
  t.after(restore);
  const c = deleteSetup({ emp: { status: 'active' }, logins: [{ _id: 'u1', role: 'sales', active: true }] });
  const res = mockRes();
  await deleteEmployee({ params: { id: 'e1' }, query: {}, user: HR }, res);
  assert.equal(res.statusCode, 409);
  assert.match(res.body.message, /CRM login \(sales\)/);
  assert.match(res.body.message, /Inactive or complete Offboarding first/);
  assert.equal(c.removed, 0);
  assert.equal(c.usersDeleted, null);
});

test('deleteEmployee refuses with 409 when the person has work history, even with only a self-service login', async (t) => {
  t.after(restore);
  const c = deleteSetup({ logins: [{ _id: 'u1', role: 'employee' }], history: ['bookings', 'payroll'] });
  const res = mockRes();
  await deleteEmployee({ params: { id: 'e1' }, query: {}, user: HR }, res);
  assert.equal(res.statusCode, 409);
  assert.match(res.body.message, /work history \(bookings, payroll\)/);
  assert.match(res.body.message, /Inactive or complete Offboarding first/);
  assert.deepEqual([c.removed, c.usersDeleted], [0, null]);
});

test('a record entered by mistake is deleted with its self-service login (the HRMS invite gave it one)', async (t) => {
  t.after(restore);
  const c = deleteSetup({ logins: [{ _id: 'u1', role: 'employee', name: 'Asha', email: 'a@x.in' }] });
  const res = mockRes();
  await deleteEmployee({ params: { id: 'e1' }, query: {}, user: HR }, res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.loginsRemoved, 1);
  assert.deepEqual(c.usersDeleted, ['u1']);
  assert.equal(c.removed, 1);
});

test('a record with no login and no history is deleted as before', async (t) => {
  t.after(restore);
  const c = deleteSetup();
  const res = mockRes();
  await deleteEmployee({ params: { id: 'e1' }, query: {}, user: HR }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual([res.body.message, res.body.loginsRemoved, c.removed], ['Employee removed', 0, 1]);
});

test('deleteEmployee: offboarded leaver is deleted — login removed, reports move up, dept head cleared', async (t) => {
  t.after(restore);
  const c = deleteSetup({
    emp: { status: 'inactive', employmentStatus: 'exited', reportingManagerId: 'm1' },
    logins: [offLogin],
    reports: [{ _id: 'r1', name: 'R1' }, { _id: 'r2', name: 'R2' }],
    heads: [{ name: 'Operations' }],
    manager: { _id: 'm1', name: 'Boss' },
  });
  const res = mockRes();
  await deleteEmployee({ params: { id: 'e1' }, query: {}, user: HR }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(c.removed, 1);
  assert.deepEqual(c.usersDeleted, ['u1']);
  assert.equal(c.reportsMovedTo, 'm1');
  assert.equal(c.deptCleared, true);
});

test('deleteEmployee: preview describes the changes and changes nothing', async (t) => {
  t.after(restore);
  const c = deleteSetup({
    emp: { status: 'inactive', reportingManagerId: null },
    logins: [offLogin],
    reports: [{ _id: 'r1', name: 'R1' }],
  });
  const res = mockRes();
  await deleteEmployee({ params: { id: 'e1' }, query: { preview: 'true' }, user: HR }, res);
  assert.equal(res.body.canDelete, true);
  assert.deepEqual(res.body.loginsRemoved, ['asha@x.in']);
  assert.equal(res.body.reportsMoved, 1);
  assert.equal(res.body.newManager, null);
  assert.equal(c.removed, 0);
  assert.equal(c.usersDeleted, null);
});

test('deleteEmployee: leaver whose login is still switched on is refused', async (t) => {
  t.after(restore);
  const c = deleteSetup({ emp: { status: 'inactive' }, logins: [{ ...offLogin, active: true }] });
  const res = mockRes();
  await deleteEmployee({ params: { id: 'e1' }, query: {}, user: HR }, res);
  assert.equal(res.statusCode, 409);
  assert.match(res.body.message, /switched on/);
  assert.equal(c.removed, 0);
});

test('deleteEmployee: an administrator login is never removed', async (t) => {
  t.after(restore);
  const c = deleteSetup({ emp: { status: 'inactive' }, logins: [{ ...offLogin, role: 'admin' }] });
  const res = mockRes();
  await deleteEmployee({ params: { id: 'e1' }, query: {}, user: ADMIN }, res);
  assert.equal(res.statusCode, 409);
  assert.match(res.body.message, /administrator login/);
  assert.equal(c.removed, 0);
});

test('deleteEmployee: HR cannot remove a manager-role login (Settings → Users rule)', async (t) => {
  t.after(restore);
  const c = deleteSetup({ emp: { status: 'inactive' }, logins: [{ ...offLogin, role: 'manager' }] });
  const res = mockRes();
  await deleteEmployee({ params: { id: 'e1' }, query: {}, user: HR }, res);
  assert.equal(res.statusCode, 409);
  assert.equal(c.removed, 0);
  assert.equal(c.usersDeleted, null);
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
