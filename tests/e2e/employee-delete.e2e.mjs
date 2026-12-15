// End-to-end check of WHO may delete an employee record, and WHICH records may go — against a THROWAWAY local MongoDB (needs a mongod
// on 127.0.0.1:27099; refuses to run against anything else and drops its database first):
//
//   mkdir -p /tmp/lead-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/lead-e2e --fork --logpath /tmp/lead-e2e/log
//   node tests/e2e/employee-delete.e2e.mjs
//
// The rule (owner 2026-11-26): deleting is HR's (admin / manager, the hr role, a role with the Staff module or Staff → Employees, the
// HR department's head). Only a record entered by mistake goes — no work history, no staff login, nobody reporting to them, no
// department to head — and the self-service login the HRMS invite gave it goes with it. A department head is told deleting is HR's.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'META_APP_SECRET', 'META_SYSTEM_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'DROPBOX_ACCESS_TOKEN']) {
  process.env[k] = '';
}
await mongoose.connect('mongodb://127.0.0.1:27099/employee_delete_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const M = (n) => mongoose.model(n);
const [Role, User, Employee, Department, Attendance, Booking, AuditLog] = ['Role', 'User', 'Employee', 'Department', 'Attendance', 'Booking', 'AuditLog'].map(M);
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
await ensureDefaultRoles();
// HR roles as an administrator might make them in Settings → Roles
await Role.updateOne({ key: 'hr' }, { $setOnInsert: { key: 'hr', label: 'HR', permissions: ['staff'] } }, { upsert: true });
await Role.create({ key: 'hr_executive', label: 'HR Executive', permissions: ['staff.employees'] });
await Role.create({ key: 'hr_attendance', label: 'HR Attendance', permissions: ['staff.attendance', 'staff.leave'] });

const app = express();
app.use(express.json());
app.use('/api/employees', (await import(new URL('routes/employeeRoutes.js', root))).default);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api/employees`;

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✔ ${name}`); } catch (e) { failures.push(name); console.log(`  ✖ ${name}\n      ${String(e.stack ?? e.message).split('\n').slice(0, 8).join('\n      ')}`); }
};

const dHR = await Department.create({ key: 'hr', name: 'HR', division: 'administrative' });
const dSales = await Department.create({ key: 'sales', name: 'Sales', division: 'administrative' });
let n = 0;
const login = async (name, role, extra = {}, dept = dHR) => {
  n += 1;
  const e = await Employee.create({ name, department: dept.name, departmentId: dept._id });
  const u = await User.create({ name, email: `u${n}@e2e.test`, password: 'secret123', role, employeeId: e._id, ...extra });
  return { e, u, token: jwt.sign({ id: String(u._id) }, process.env.JWT_SECRET) };
};
const admin = await login('Admin', 'admin');
const hr = await login('Hana', 'hr');
const hrExec = await login('Hema', 'hr_executive');
const hrAttendance = await login('Hari', 'hr_attendance');
const hrHead = await login('Hadi', 'employee', { isDepartmentHead: true, departmentId: dHR._id });
const salesHead = await login('Sana', 'sales', { isDepartmentHead: true, departmentId: dSales._id }, dSales);
await Department.updateOne({ _id: dHR._id }, { head: hrHead.e._id });
await Department.updateOne({ _id: dSales._id }, { head: salesHead.e._id });

const record = async (name, { loginRole = '', attendance = false, booking = false } = {}) => {
  const e = await Employee.create({ name, department: 'Sales', departmentId: dSales._id });
  if (loginRole) await User.create({ name, email: `r${(n += 1)}@e2e.test`, password: 'secret123', role: loginRole, employeeId: e._id });
  if (attendance) await Attendance.collection.insertOne({ employeeId: e._id, date: new Date(), status: 'present' });
  if (booking) await Booking.collection.insertOne({ customerName: 'Bride', service: 'Bridal', assignedStaff: [{ employeeId: e._id, artistName: name }] });
  return e;
};
const del = async (who, id) => {
  const r = await fetch(`${base}/${id}`, { method: 'DELETE', headers: { authorization: `Bearer ${who.token}` } });
  return { status: r.status, body: await r.json() };
};

await check('HR (the hr role, Staff → Employees, the HR head, an admin) deletes a record entered by mistake', async () => {
  for (const who of [admin, hr, hrExec, hrHead]) {
    const e = await record(`Typo for ${who.u.name}`);
    const r = await del(who, e._id);
    assert.equal(r.status, 200, `${who.u.name}: ${JSON.stringify(r.body)}`);
    assert.equal(await Employee.exists({ _id: e._id }), null);
  }
});

await check('…and its self-service login goes with it — written to the audit log', async () => {
  const e = await record('Invited by mistake', { loginRole: 'employee' });
  const r = await del(hr, e._id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.loginsRemoved, 1);
  assert.match(r.body.message, /self-service login removed/);
  assert.equal(await User.countDocuments({ employeeId: e._id }), 0);
  const log = await AuditLog.findOne({ entity: 'User', action: 'login deleted', employeeId: e._id }).lean();
  assert.ok(log, 'the removed login is on record');
  assert.equal(log.byName, 'Hana');
});

await check('a STAFF login keeps the record (and the login)', async () => {
  const e = await record('Salesperson', { loginRole: 'sales' });
  const r = await del(hr, e._id);
  assert.equal(r.status, 409);
  assert.match(r.body.message, /CRM login \(sales\).*Inactive or use Offboarding/);
  assert.ok(await Employee.exists({ _id: e._id }));
  assert.equal(await User.countDocuments({ employeeId: e._id }), 1);
});

await check('work history keeps the record: attendance, a booking — named in the reason', async () => {
  const a = await record('Came to work', { loginRole: 'employee', attendance: true });
  const b = await record('Did a bride', { booking: true });
  const ra = await del(admin, a._id);
  const rb = await del(admin, b._id);
  assert.equal(ra.status, 409);
  assert.match(ra.body.message, /work history \(attendance\)/);
  assert.equal(rb.status, 409);
  assert.match(rb.body.message, /work history \(bookings\)/);
  assert.ok(await Employee.exists({ _id: a._id }));
  assert.equal(await User.countDocuments({ employeeId: a._id }), 1, 'the login stays too');
});

await check('a department head is told deleting is HR\'s — even for their own team; nothing is deleted', async () => {
  const e = await record('Sales typo');
  const r = await del(salesHead, e._id);
  assert.equal(r.status, 403);
  assert.match(r.body.message, /Deleting staff records is HR's job/);
  assert.ok(await Employee.exists({ _id: e._id }));
});

await check('an HR role with only some Staff screens (attendance, leave) cannot delete', async () => {
  const e = await record('Another typo');
  const r = await del(hrAttendance, e._id);
  assert.equal(r.status, 403);
  assert.ok(await Employee.exists({ _id: e._id }));
});

await check('nobody but an admin deletes their own record', async () => {
  const r = await del(hr, hr.e._id);
  assert.equal(r.status, 403);
  assert.match(r.body.message, /your own employee record/);
});

console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) console.log(`FAILED:\n${failures.map((f) => ` - ${f}`).join('\n')}`);
server.close();
await mongoose.disconnect();
process.exit(failures.length ? 1 : 0);
