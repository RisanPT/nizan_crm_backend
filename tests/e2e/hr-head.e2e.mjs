// End-to-end check of the HR Head dashboard (GET /api/hr-head/summary | today) — against a THROWAWAY local MongoDB (needs a mongod
// on 127.0.0.1:27099; refuses to run against anything else and drops its database first):
//
//   mkdir -p /tmp/lead-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/lead-e2e --fork --logpath /tmp/lead-e2e/log
//   node tests/e2e/hr-head.e2e.mjs
//
// Staff in three departments (an associate artist and a leaver among them), probations, leave, requests in the approval inbox,
// documents, hiring (posts, candidates, an offer), an onboarding and an exit, last month's salaries and evaluations, grievances.
// Dates are relative to today (IST), as the endpoints are. Timebox is never called: its address is blanked, and the "connected" case
// goes through the service's test hooks.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
// NOTHING leaves this machine: the code under test loads the real .env (dotenv does not override a variable that is already set, even
// to ''), so every outbound service's key is blanked first.
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'META_APP_SECRET', 'META_SYSTEM_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'DROPBOX_ACCESS_TOKEN']) {
  process.env[k] = '';
}
await mongoose.connect('mongodb://127.0.0.1:27099/hr_head_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const Employee = await imp('models/Employee.js');
const Department = await imp('models/Department.js');
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
const { todayIst, addDays } = await import(new URL('utils/istDate.js', root));
const { LEADERSHIP_ROLES } = await import(new URL('utils/leadership.js', root));
const { prevMonthKey } = await import(new URL('utils/financeHead.js', root));
const { hrHeadToday } = await import(new URL('services/hrHead.js', root));
const { timeboxMode } = await import(new URL('services/timeboxClient.js', root));
await import(new URL('utils/asyncErrors.js', root));
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
assert.equal(timeboxMode(), 'demo', 'SAFETY: Timebox must not be called');

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/hr-head', await imp('routes/hrHeadRoutes.js'));
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const origin = `http://127.0.0.1:${server.address().port}/api`;

const get = async (who, path, params = {}) => {
  const res = await fetch(`${origin}${path}?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${who.token}` } });
  const text = await res.text();
  let body = {};
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body, text };
};

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✔ ${name}`); } catch (e) { failures.push(name); console.log(`  ✖ ${name}\n      ${String(e.stack ?? e.message).split('\n').slice(0, 8).join('\n      ')}`); }
};

const T = todayIst();
const M = T.slice(0, 7);
const P = prevMonthKey(M);
const at = (day, time = '10:00') => new Date(`${day}T${time}:00+05:30`);
const LONG_AGO = at('2023-04-10');

const hrDept = await Department.create({ key: 'hr', name: 'HR', division: 'administrative' });
const salesDept = await Department.create({ key: 'sales', name: 'Sales', division: 'administrative' });

let n = 0;
const login = async (name, role, extra = {}) => {
  n += 1;
  const emp = await Employee.create({ name, department: extra.department ?? 'Admin', role, dateOfJoining: LONG_AGO, ...(extra.emp ?? {}) });
  const user = await User.create({ name, email: `u${n}@e2e.test`, password: 'secret123', role, employeeId: emp._id, ...(extra.user ?? {}) });
  return { emp, user, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const admin = await login('Admin', 'admin');
const hr = await login('Hiba', 'hr', { department: 'HR' });
// the HR department's head on another role: reads it as the head of HR
const hrHead = await login('Nihala', 'sales', { department: 'HR' });
await Department.updateOne({ _id: hrDept._id }, { head: hrHead.emp._id });
// a Sales department head: keeps their own team view, not this
const salesHead = await login('Sameer', 'sales', { department: 'Sales', user: { isDepartmentHead: true, departmentId: salesDept._id } });
await Department.updateOne({ _id: salesDept._id }, { head: salesHead.emp._id });
const artist = await login('Asha', 'artist', { department: 'Makeup' });
const leader = await login('Chief', LEADERSHIP_ROLES[0], { department: 'Management' });

// ── staff ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const emp = (name, department, extra = {}) => Employee.create({ name, department, dateOfJoining: LONG_AGO, ...extra });
const mia = await emp('Mia', 'Makeup', { dateOfBirth: at(`1996-${T.slice(5)}`), timeboxEmployeeId: 11 }); // birthday today
const tara = await emp('Tara', 'Makeup', { timeboxEmployeeId: 12 });
const newJoin = await emp('Neha', 'Sales', { dateOfJoining: at(`${M}-01`), employmentStatus: 'probation', probationEndDate: at(addDays(T, 10)) });
await emp('Lekha', 'Sales', { employmentStatus: 'probation', probationEndDate: at(addDays(T, -3)), timeboxEmployeeId: 13 });
await emp('Ravi', 'Sales', { status: 'inactive', exitDate: at(T, '09:00'), employmentStatus: 'exited' }); // left today
await emp('Zoya', 'Makeup', { isAssociate: true, dateOfJoining: at(`${M}-02`) }); // an associate artist: apart
await emp('Old Leaver', 'Makeup', { status: 'inactive', exitDate: at(`${P}-20`) });

// ── records (raw: only the fields the dashboard reads) ─────────────────────────────────────────────────────────────────────────
const raw = (model, doc) => mongoose.model(model).collection.insertOne({ createdAt: new Date(), ...doc });
const id = () => new mongoose.Types.ObjectId();
// leave: 2 waiting, 1 needing a pay decision, Tara on leave today
await raw('LeaveRequest', { employeeId: newJoin._id, employeeName: 'Neha', status: 'pending', fromDate: at(addDays(T, 5)), toDate: at(addDays(T, 5)) });
await raw('LeaveRequest', { employeeId: mia._id, employeeName: 'Mia', status: 'pending', fromDate: at(addDays(T, 8)), toDate: at(addDays(T, 9)) });
await raw('LeaveRequest', { employeeId: tara._id, employeeName: 'Tara', department: 'Makeup', leaveTypeName: 'Sick leave', halfDay: 'none', status: 'approved', fromDate: at(addDays(T, -1), '00:00'), toDate: at(addDays(T, 1), '00:00'), payReview: { status: 'pending' } });
// the approval inbox: 2 leave (one waiting 3 days, past its 24 h), 1 claim, 1 decided (not counted)
await raw('ApprovalRequest', { module: 'leave', status: 'pending', slaHours: 24, currentLevel: 0, chain: [{ level: 1 }], createdAt: at(addDays(T, -3)) });
await raw('ApprovalRequest', { module: 'leave', status: 'pending', slaHours: 24, currentLevel: 0, chain: [{ level: 1 }], createdAt: new Date() });
await raw('ApprovalRequest', { module: 'reimbursement', status: 'pending', slaHours: 48, currentLevel: 0, chain: [{ level: 1 }], createdAt: new Date() });
await raw('ApprovalRequest', { module: 'travel', status: 'approved', slaHours: 24, currentLevel: 0, chain: [], createdAt: at(addDays(T, -9)) });
// documents: one expired, one expiring soon, one far off, one of a leaver (not counted)
await raw('EmployeeDocument', { employeeId: mia._id, title: 'ID', expiresOn: at(addDays(T, -2)) });
await raw('EmployeeDocument', { employeeId: tara._id, title: 'ID', expiresOn: at(addDays(T, 12)) });
await raw('EmployeeDocument', { employeeId: tara._id, title: 'Licence', expiresOn: at(addDays(T, 200)) });
const ravi = await Employee.findOne({ name: 'Ravi' }).lean();
await raw('EmployeeDocument', { employeeId: ravi._id, title: 'ID', expiresOn: at(addDays(T, -5)) });
// hiring: 2 open posts (3 openings), 1 on hold; candidates this month; 1 offer sent
await raw('JobPost', { title: 'Makeup artist', status: 'open', openings: 2 });
await raw('JobPost', { title: 'Sales executive', status: 'open', openings: 1 });
await raw('JobPost', { title: 'Driver', status: 'on_hold', openings: 4 });
await raw('Candidate', { name: 'C1', stage: 'applied', appliedOn: at(`${M}-01`) });
await raw('Candidate', { name: 'C2', stage: 'interview', stageHistory: [{ stage: 'screening' }, { stage: 'interview' }], appliedOn: at(`${M}-01`) });
await raw('Candidate', { name: 'C3', stage: 'rejected', stageHistory: [{ stage: 'screening' }, { stage: 'rejected' }], appliedOn: at(`${M}-01`) });
await raw('Candidate', { name: 'C4', stage: 'offer', stageHistory: [{ stage: 'offer' }], appliedOn: at(`${P}-10`) }); // last month
await raw('Offer', { candidateId: id(), candidateName: 'C4', status: 'sent' });
// an onboarding with a late task, joining in 2 days; an exit past its last day
await raw('Onboarding', { employeeId: id(), employeeName: 'Kiran', department: 'Sales', role: 'Executive', joiningDate: at(addDays(T, 2)), status: 'in_progress', tasks: [{ title: 'Laptop', done: false, dueDate: at(addDays(T, -1)) }] });
await raw('Offboarding', { employeeId: ravi._id, employeeName: 'Ravi', status: 'in_progress', lastWorkingDay: at(addDays(T, -1)) });
// last month: 3 salaries (2 still drafts), 1 evaluation (Mia)
const [py, pm] = P.split('-').map(Number);
for (const [who, status] of [[mia, 'draft'], [tara, 'draft'], [newJoin, 'approved_by_hr']]) {
  await raw('Salary', { employeeId: who._id, employeeName: who.name, month: pm, year: py, status, netAmount: 20000 });
}
await raw('PerformanceEvaluation', { employeeId: mia._id, month: pm, year: py, composite: 4 });
// grievances: one open, one confidential in review, one resolved
await raw('Grievance', { employeeId: mia._id, subject: 'Shift', status: 'open', confidential: false });
await raw('Grievance', { employeeId: tara._id, subject: 'Private', status: 'in_review', confidential: true });
await raw('Grievance', { employeeId: tara._id, subject: 'Old', status: 'resolved', confidential: false });

const counts = async () => Object.fromEntries(await Promise.all(Object.values(mongoose.models).map(async (m) => [m.modelName, await m.estimatedDocumentCount()])));
const before = await counts();

console.log('HR Head dashboard');

await check('who may read it: admin, hr, the HR department head — not another head, an artist or leadership', async () => {
  for (const who of [admin, hr, hrHead]) assert.equal((await get(who, '/hr-head/summary')).status, 200, who.user.name);
  for (const who of [salesHead, artist, leader]) {
    assert.equal((await get(who, '/hr-head/summary')).status, 403, who.user.name);
    assert.equal((await get(who, '/hr-head/today')).status, 403, who.user.name);
  }
});

const { body: s } = await get(hr, '/hr-head/summary');

await check('staff: active staff without the associate; joined and left this month', async () => {
  // admin, hr, Nihala, Sameer, Asha, Chief + Mia, Tara, Neha, Lekha = 10 (Zoya is an associate; Ravi and Old Leaver have left)
  assert.equal(s.staff.active, 10);
  assert.equal(s.staff.associates, 1);
  assert.equal(s.staff.joined, 1);
  assert.deepEqual(s.staff.joinedList.map((e) => e.name), ['Neha']);
  assert.deepEqual(s.staff.leftList.map((e) => [e.name, e.day]), [['Ravi', T]]);
  assert.deepEqual(s.period, { from: `${M}-01`, to: T, month: M, current: true, custom: false });
});

await check('requests waiting: 3, one past its time limit, oldest 3 days, by kind', async () => {
  assert.equal(s.requests.total, 3);
  assert.equal(s.requests.overdue, 1);
  assert.equal(s.requests.oldestDays, 3);
  assert.deepEqual(s.requests.byModule.map((m) => [m.label, m.count]), [['Leave', 2], ['Expense claims', 1]]);
});

await check('hiring: open posts and openings, pipeline, offers waiting, this month\'s funnel', async () => {
  assert.deepEqual([s.hiring.openPosts, s.hiring.openings, s.hiring.inPipeline, s.hiring.offersWaiting], [2, 3, 3, 1]);
  assert.deepEqual(s.hiring.funnel.stages.map((x) => x.count), [3, 2, 1, 0, 0]);
  assert.equal(s.hiring.funnel.rejected, 1);
});

await check('needs action: every count, the pressing first, each with its screen', async () => {
  const got = Object.fromEntries(s.actions.map((a) => [a.key, a.count]));
  assert.deepEqual(got, {
    requests_overdue: 1,
    probation_overdue: 1,
    docs_expired: 1,
    onboarding_late: 1,
    exits_past: 1,
    payroll_drafts: 2,
    leave_pending: 2,
    leave_pay: 1,
    probation_soon: 1,
    docs_soon: 1,
    offers_waiting: 1,
    grievances: 2, // the hr role sees the confidential one too
    joining_soon: 1,
    evaluations: 9, // 10 active staff, Mia evaluated
  });
  assert.deepEqual([...new Set(s.actions.map((a) => a.severity))], ['high', 'medium', 'low']);
  assert.ok(s.actions.every((a) => a.link.startsWith('/')));
});

await check('the HR head on another role does not count the confidential grievance', async () => {
  const { body } = await get(hrHead, '/hr-head/summary');
  assert.equal(body.actions.find((a) => a.key === 'grievances').count, 1);
});

await check('coming up: Mia\'s birthday today, Kiran joining in 2 days, probations', async () => {
  assert.deepEqual(s.upcoming.birthdays.map((b) => [b.name, b.inDays]), [['Mia', 0]]);
  assert.deepEqual(s.upcoming.joinings.map((j) => [j.name, j.day]), [['Kiran', addDays(T, 2)]]);
  assert.deepEqual(s.upcoming.probation.map((p) => [p.name, p.overdue]), [['Lekha', true], ['Neha', false]]);
});

await check('six-month trend ends on this month; departments; HR metrics summary', async () => {
  assert.equal(s.trend.length, 6);
  assert.deepEqual(s.trend.at(-1), { month: M, label: s.trend.at(-1).label, joined: 1, left: 1 });
  assert.equal(s.trend.at(-2).left, 1); // Old Leaver, last month
  // Makeup: Asha, Mia, Tara; Sales: Sameer, Neha, Lekha — a tie goes by name
  assert.deepEqual(s.departments.slice(0, 3), [{ department: 'Makeup', count: 3 }, { department: 'Sales', count: 3 }, { department: 'HR', count: 2 }]);
  assert.equal(typeof s.metrics.measured, 'number');
  assert.ok(Array.isArray(s.metrics.missed));
});

await check('periods: last month whole, and a custom range cut to today', async () => {
  const last = await get(hr, '/hr-head/summary', { month: P });
  assert.equal(last.status, 200);
  assert.deepEqual([last.body.period.from.slice(0, 7), last.body.staff.left, last.body.hiring.funnel.stages[0].count], [P, 1, 1]);
  const custom = await get(hr, '/hr-head/summary', { from: `${P}-01`, to: addDays(T, 30) });
  assert.deepEqual([custom.status, custom.body.period.to, custom.body.period.custom, custom.body.staff.left], [200, T, true, 2]);
});

await check('periods: refused for days to come, over a year, bad days, a month to come', async () => {
  assert.equal((await get(hr, '/hr-head/summary', { from: addDays(T, 1), to: addDays(T, 5) })).status, 400);
  assert.equal((await get(hr, '/hr-head/summary', { from: addDays(T, -400), to: T })).status, 400);
  assert.equal((await get(hr, '/hr-head/summary', { from: 'x', to: T })).status, 400);
  const next = `${Number(M.slice(0, 4)) + (M.endsWith('-12') ? 1 : 0)}-${M.endsWith('-12') ? '01' : String(Number(M.slice(5)) + 1).padStart(2, '0')}`;
  assert.equal((await get(hr, '/hr-head/summary', { month: next })).status, 400);
});

await check('today without Timebox: leave only, not connected', async () => {
  const { status, body } = await get(hr, '/hr-head/today');
  assert.equal(status, 200);
  assert.equal(body.connected, false);
  assert.equal(body.day, T);
  assert.deepEqual(body.leave.map((l) => [l.name, l.type]), [['Tara', 'Sick leave']]);
  assert.equal(body.checkedIn, undefined);
});

await check('today with Timebox (test hooks): checked in, on leave, not checked in; an unreachable Timebox is said', async () => {
  const live = await hrHeadToday({ mode: () => 'live', fetch: async (r, p) => {
    assert.deepEqual([r, p], ['attendance', { from: T, to: T }]);
    return { data: [{ employee: { id: 11 }, date: T }, { employee: { id: 99 }, date: T }, { employee: { id: 13 }, date: addDays(T, -1) }] };
  } });
  // linked staff: Mia (in), Tara (leave), Lekha (yesterday's row only → not in)
  assert.deepEqual([live.connected, live.expected, live.checkedIn, live.onLeaveLinked, live.notCheckedIn], [true, 3, 1, 1, 1]);
  assert.deepEqual(live.notIn.map((x) => x.name), ['Lekha']);
  assert.equal(live.unlinked, 7);
  const down = await hrHeadToday({ mode: () => 'live', fetch: async () => { throw new Error('ECONNREFUSED'); } });
  assert.equal(down.connected, false);
  assert.match(down.note, /could not be reached/);
  assert.equal(down.onLeave, 1);
});

await check('read only: nothing was written', async () => {
  assert.deepEqual(await counts(), before);
});

server.close();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
