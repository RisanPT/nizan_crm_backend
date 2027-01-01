// Pay from the joining date + "did not join" (2027-01-01). Stubbed models, no database.
//   node --test tests/joiningPay.test.js
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Employee from '../models/Employee.js';
import Offer from '../models/Offer.js';
import Onboarding from '../models/Onboarding.js';
import Salary from '../models/Salary.js';
import PayrollLock from '../models/PayrollLock.js';
import User from '../models/User.js';
import AuditLog from '../models/AuditLog.js';
import Department from '../models/Department.js';
import Holiday from '../models/Holiday.js';
import LeaveRequest from '../models/LeaveRequest.js';
import AttendanceRegularization from '../models/AttendanceRegularization.js';
import { beforeJoining, employedShare, joiningNote } from '../utils/joiningPay.js';

// The Timebox client reads its address when loaded: a made-up one, answered by the stubbed fetch below.
process.env.TIMEBOX_API_URL = 'http://timebox.test/api';
process.env.TIMEBOX_API_KEY = 'test';
const { generateMonthlySalaries } = await import('../controllers/salaryController.js');
const { generatePayrollFromAttendance } = await import('../controllers/timeboxController.js');
const { markOfferNoShow } = await import('../controllers/recruitmentController.js');

const q = (v) => {
  const o = { select: () => o, lean: () => o, sort: () => o, populate: () => o, limit: () => o, then: (r, j) => Promise.resolve(v).then(r, j) };
  return o;
};
const undoStubs = [];
const stub = (obj, name, fn) => { const old = obj[name]; undoStubs.push(() => { obj[name] = old; }); obj[name] = fn; };
afterEach(() => { while (undoStubs.length) undoStubs.pop()(); });
const run = (handler, req) => new Promise((resolve) => {
  const res = {
    statusCode: 200,
    status(c) { this.statusCode = c; return this; },
    json(b) { resolve({ status: this.statusCode, body: b }); return this; },
  };
  handler(req, res, (err) => resolve({ status: res.statusCode, error: err?.message || '' }));
});
const HR = { _id: 'u1', role: 'hr', permissions: ['staff'] };
const person = (name, dateOfJoining, over = {}) => ({
  _id: `id-${name}`, name, dateOfJoining, status: 'active', baseSalary: 31000, allowances: 3100, deductions: 0,
  category: 'administrative', artistRole: 'staff', department: 'Finance', role: 'Accountant', ...over,
});

test('days employed: joining day counts, IST day, before / after / missing date', () => {
  const jan = (d) => employedShare(d, '2027-01-01', '2027-01-31');
  assert.deepEqual(jan(new Date('2027-01-15')), { days: 17, total: 31, joined: '2027-01-15' });
  assert.equal(jan(new Date('2027-01-14T18:30:00Z')).joined, '2027-01-15'); // midnight IST
  assert.equal(jan(new Date('2027-01-31')).days, 1);
  assert.equal(jan(new Date('2027-02-01')).days, 0);
  for (const d of [new Date('2027-01-01'), new Date('2020-05-05'), null, 'nonsense']) assert.deepEqual(jan(d), { days: 31, total: 31, joined: null });
  assert.equal(beforeJoining(31000, jan(new Date('2027-01-15'))), 14000);
  assert.match(joiningNote(jan(new Date('2027-01-15')), 14000), /^Attendance .*15\/01\/2027: 17 of 31 days/);
});

test('monthly generate: full, part-month and not-yet-joined staff', async () => {
  const made = [];
  stub(PayrollLock, 'findOne', () => q(null));
  stub(PayrollLock, 'exists', async () => null);
  stub(Employee, 'find', () => q([person('Old', new Date('2024-01-01')), person('Mid', new Date('2027-01-15')), person('Later', new Date('2027-02-03'))]));
  stub(Salary, 'findOne', () => q(null));
  stub(Salary, 'create', async (d) => { made.push(d); return d; });
  const r = await run(generateMonthlySalaries, { user: HR, body: { month: 1, year: 2027 } });
  assert.equal(r.status, 200);
  assert.deepEqual(made.map((s) => [s.employeeName, s.netAmount, s.attendanceDeduction]), [['Old', 34100, undefined], ['Mid', 18700, 15400]]);
  assert.equal(made[1].baseSalary, 31000);
  assert.equal(made[1].deductions, 15400);
  assert.match(r.body.message, /joining date: Mid\..*not joined yet: Later\./);
});

const attendance = async (rows, { staff, existing = null }) => {
  const made = [];
  stub(globalThis, 'fetch', async (url) => {
    const data = String(url).includes('attendance-summary') ? rows : rows.map((x) => ({ id: x.employee.id, full_name: x.employee.name }));
    return { ok: true, status: 200, json: async () => ({ ok: true, data }) };
  });
  stub(PayrollLock, 'findOne', () => q(null));
  stub(PayrollLock, 'exists', async () => null);
  stub(Employee, 'find', () => q(staff));
  stub(Employee, 'findById', () => q(staff[0]));
  for (const m of [Department, Holiday, LeaveRequest, AttendanceRegularization]) stub(m, 'find', () => q([]));
  stub(Salary, 'findOne', () => q(existing));
  stub(Salary, 'create', async (d) => { made.push(d); return d; });
  const r = await run(generatePayrollFromAttendance, { user: HR, body: { from: '2027-01-01', to: '2027-01-31' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { made, body: r.body };
};
const summary = (name, present, expected) => ({ employee: { id: 1, name }, days_present: present, expected_days: expected, attendance_percent: 100, hours_worked: 1 });
const mid = () => person('Mid', new Date('2027-01-15'));

test('attendance payroll: a mid-month joiner is not paid in full when Timebox only expects days since joining', async () => {
  const { made } = await attendance([summary('Mid', 14, 14)], { staff: [mid()] });
  assert.equal(made[0].attendanceDeduction, 15400);
  assert.equal(made[0].netAmount, 18700);
});

test('attendance payroll after the monthly button: the days before joining are deducted once', async () => {
  const existing = {
    status: 'draft', baseSalary: 31000, allowances: 3100, incentives: 0, roomRent: 0, bonus: 0, deductions: 15900, attendanceDeduction: 15400,
    netAmount: 1, notes: joiningNote({ days: 17, total: 31, joined: '2027-01-15' }, 15400), save: async () => {},
  }; // 500 is HR's own deduction; the stale net shows the run rewrote the slip
  await attendance([summary('Mid', 14, 14)], { staff: [mid()], existing });
  assert.equal(existing.deductions, 15900);
  assert.equal(existing.netAmount, 18200);
  assert.equal(existing.notes.split('\n').length, 1);
});

test('attendance payroll: a joining date the attendance contradicts is ignored; not joined yet gets no slip', async () => {
  const a = await attendance([summary('Mid', 26, 26)], { staff: [mid()] });
  assert.equal(a.made[0].netAmount, 34100);
  const b = await attendance([summary('Later', 0, 26)], { staff: [person('Later', new Date('2027-02-03'))] });
  assert.equal(b.made.length, 0);
  assert.deepEqual(b.body.notJoinedYet, ['Later']);
});

const noShow = async ({ undo = false, offer = {}, employee = {}, hired = true, paidSlip = null, slips = [] } = {}) => {
  const writes = { employee: [], user: [] };
  const o = { _id: 'o1', status: 'accepted', department: 'Finance', employeeId: 'e1', createdAt: new Date('2026-12-01'), noShowAt: null, save: async () => {}, ...offer };
  stub(Offer, 'findById', async () => o);
  stub(Employee, 'findById', () => q({ _id: 'e1', name: 'Anu', status: 'active', employmentStatus: 'probation', createdAt: new Date('2026-12-10'), ...employee }));
  stub(Employee, 'updateOne', async (f, u) => { writes.employee.push(u.$set); });
  stub(User, 'updateMany', async (f, u) => { writes.user.push([f.role, u.$set]); });
  stub(Onboarding, 'exists', async () => (hired ? { _id: 'ob' } : null));
  stub(Salary, 'findOne', () => q(paidSlip));
  stub(Salary, 'find', async (f) => slips.filter((s) => s.status === f.status));
  stub(PayrollLock, 'findOne', () => q(null));
  stub(PayrollLock, 'exists', async () => null);
  stub(AuditLog, 'create', async () => ({}));
  const r = await run(markOfferNoShow, { user: HR, params: { id: 'o1' }, body: undo ? { undo: true } : {} });
  return { r, o, writes };
};

test('did not join: employee inactive, login off, drafts cancelled; undo restores them', async () => {
  const slip = { status: 'draft', month: 1, year: 2027, notes: 'HR note', save: async () => {} };
  const a = await noShow({ slips: [slip] });
  assert.equal(a.r.status, 200);
  assert.ok(a.o.noShowAt);
  assert.deepEqual(a.writes, { employee: [{ status: 'inactive' }], user: [[{ $ne: 'admin' }, { active: false }]] });
  assert.equal(slip.status, 'cancelled');

  const b = await noShow({ undo: true, offer: { noShowAt: new Date() }, employee: { status: 'inactive' }, slips: [slip] });
  assert.equal(b.o.noShowAt, null);
  assert.deepEqual(b.writes.employee, [{ status: 'active' }]);
  assert.deepEqual([slip.status, slip.notes], ['draft', 'HR note']);
});

test('did not join: someone who was already staff is left alone', async () => {
  for (const over of [{ employee: { createdAt: new Date('2024-01-01') } }, { hired: false }]) {
    const { o, writes } = await noShow(over);
    assert.ok(o.noShowAt);
    assert.deepEqual(writes, { employee: [], user: [] });
  }
});

test('did not join: refused once a salary slip was approved or paid; pressing twice changes nothing', async () => {
  const a = await noShow({ paidSlip: { month: 1, year: 2027 } });
  assert.equal(a.r.status, 409);
  assert.equal(a.o.noShowAt, null);
  const b = await noShow({ offer: { noShowAt: new Date() } });
  assert.deepEqual(b.writes, { employee: [], user: [] });
});
