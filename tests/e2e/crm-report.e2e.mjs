// End-to-end check of the CRM Weekly & Monthly Report (/api/crm-report): registers that fill in from the records, the CRM's notes over
// them, typed rows, the dashboard's figures, the weekly form's build rules, submit → approve (locks the week) → reopen, who may do what,
// and the PDF / Excel export.
// Against a THROWAWAY local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything else, and drops its database):
//
//   node tests/e2e/crm-report.e2e.mjs
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
// nothing leaves this machine: every outbound service's key is blanked before the code under test loads the real .env
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN']) {
  process.env[k] = '';
}
await mongoose.connect('mongodb://127.0.0.1:27099/crm_report_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const mod = (p) => import(new URL(p, root));
const User = await imp('models/User.js');
const Employee = await imp('models/Employee.js');
const Booking = await imp('models/Booking.js');
const Trial = await imp('models/Trial.js');
const Review = await imp('models/Review.js');
const LeaveRequest = await imp('models/LeaveRequest.js');
const MarketingShoot = await imp('models/MarketingShoot.js');
const Conversation = await imp('models/Conversation.js');
const Message = await imp('models/Message.js');
const CrmRegisterRow = await imp('models/CrmRegisterRow.js');
const CrmWeekReport = await imp('models/CrmWeekReport.js');
const { addDays, istDayKey, istWeekStart } = await mod('utils/istDate.js');
const { isoWeekOf } = await mod('utils/crmReportFigures.js');
await CrmRegisterRow.init();

const app = express();
app.use(express.json());
app.use('/api/crm-report', await imp('routes/crmReportRoutes.js'));
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api/crm-report`;

const api = async (method, path, token, body) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};
const download = async (path, token) => {
  const res = await fetch(`${base}${path}`, { headers: { authorization: `Bearer ${token}` } });
  return { status: res.status, type: res.headers.get('content-type') ?? '', name: res.headers.get('content-disposition') ?? '', bytes: Buffer.from(await res.arrayBuffer()) };
};
let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try {
    await fn();
    pass += 1;
    console.log(`  ✔ ${name}`);
  } catch (e) {
    failures.push(name);
    console.log(`  ✖ ${name}\n      ${String(e.stack ?? e.message).split('\n').slice(0, 8).join('\n      ')}`);
  }
};
const ok = (r, what) => assert.ok(r.status >= 200 && r.status < 300, `${what}: ${r.status} ${JSON.stringify(r.body)}`);

// ── people and records ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const mkUser = async (key, role, extra = {}) => {
  const user = await User.create({ name: key, email: `${key.toLowerCase()}@e2e.test`, password: 'secret123', role, ...extra });
  return { user, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const head = await mkUser('Meera', 'crm_manager');
const asha = await mkUser('Asha', 'crm');
const admin = await mkUser('Boss', 'admin');
const hr = await mkUser('Hana', 'hr');
const artist = await mkUser('Kavya', 'artist');

const today = istDayKey(new Date());
const mon = addDays(istWeekStart(today), -7); // last week, the one handed in on Monday
const dA = addDays(mon, 1);
const dB = addDays(mon, 2);
const at = (d) => new Date(`${d}T12:00:00+05:30`);
const week = `period=week&week=${mon}`;

const kavya = await Employee.create({ name: 'Kavya', artistRole: 'artist', status: 'active' });
const rani = await Employee.create({ name: 'Rani Outsource', artistRole: 'artist', isAssociate: true, status: 'active' });
const raw = async (fields) => {
  const first = fields.selectedDates?.[0] ?? mon;
  const r = await Booking.collection.insertOne({ service: 'Bridal', totalPrice: 1, status: 'confirmed', serviceStart: at(first), serviceEnd: at(first), bookingDate: at(first), createdAt: at(addDays(mon, -30)), updatedAt: new Date(), ...fields });
  return String(r.insertedId);
};
const bkA = await raw({ customerName: 'Bride A', phone: '9895100001', bookingNumber: 'B-1', selectedDates: [dA], createdAt: at(dA), assignedStaff: [{ employeeId: kavya._id, artistName: 'Kavya', roleType: 'lead' }] });
const bkB = await raw({ customerName: 'Bride B', phone: '9895100002', bookingNumber: 'B-2', selectedDates: [dB], assignedStaff: [{ employeeId: rani._id, artistName: 'Rani Outsource', roleType: 'lead', role: '' }] });
await raw({ customerName: 'Gone Client', bookingNumber: 'B-3', status: 'cancelled', cancelReason: 'price', selectedDates: [addDays(today, 40)], statusHistory: [{ status: 'cancelled', from: 'confirmed', at: at(dA), byName: 'Asha' }] });
const bkD = await raw({ customerName: 'Later Client', bookingNumber: 'B-4', status: 'postponed', selectedDates: [dB], statusHistory: [{ status: 'postponed', from: 'confirmed', at: at(dB), byName: 'Asha' }] });
await raw({ customerName: 'Soon Staffed', bookingNumber: 'B-5', selectedDates: [addDays(today, 1)], assignedStaff: [{ employeeId: kavya._id, artistName: 'Kavya', roleType: 'lead' }] });
await raw({ customerName: 'Nobody Yet', bookingNumber: 'B-6', selectedDates: [addDays(today, 3)] });
await raw({ customerName: 'Just A Request', bookingNumber: 'B-7', status: 'pending', selectedDates: [dA], createdAt: at(dA) });
const trial = await Trial.collection.insertOne({ trialNumber: 'T-1', clientName: 'Bride T', phone: '9895100009', trialDate: dB, status: 'completed', assignedStaff: [{ employeeId: kavya._id, artistName: 'Kavya', roleType: 'lead' }], createdAt: at(dA), updatedAt: new Date() });
const review = await Review.collection.insertOne({ token: 'tok-1', booking: new mongoose.Types.ObjectId(bkB), brideName: 'Bride B', status: 'submitted', overall: 2, couldBeBetter: 'Late arrival', artistName: 'Rani Outsource', submittedAt: at(dB), createdAt: at(dB), updatedAt: at(dB) });
await LeaveRequest.collection.insertOne({ employeeId: kavya._id, employeeName: 'Kavya', leaveTypeName: 'Casual', reason: 'Personal', fromDate: at(addDays(today, 5)), toDate: at(addDays(today, 5)), days: 1, status: 'pending', createdAt: at(dA), updatedAt: at(dA) });
await MarketingShoot.collection.insertOne({ title: 'Bridal portfolio shoot', shootType: 'Full Shoot', status: 'completed', shootDate: dA, crew: [{ name: 'Kavya' }], createdAt: new Date(), updatedAt: new Date() });
const convo = await Conversation.create({ clientUserId: new mongoose.Types.ObjectId(), clientName: 'Diya', clientPhone: '9895044444', lastMessageAt: at(dA) });
await Message.collection.insertOne({ conversationId: convo._id, senderType: 'staff', senderId: asha.user._id, senderName: 'Asha', text: 'Hello!', createdAt: at(dA) });

// ── access ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
console.log('Who may see it');
await check('an artist is turned away; HR reads the staff requests only; the CRM team reads everything', async () => {
  assert.equal((await api('GET', `/dashboard?${week}`, artist.token)).status, 403);
  assert.equal((await api('GET', `/dashboard?${week}`, hr.token)).status, 403);
  assert.equal((await api('GET', `/registers/staff?${week}`, hr.token)).status, 200);
  assert.equal((await api('GET', `/registers/trials?${week}`, hr.token)).status, 403);
  assert.deepEqual((await api('GET', '/registers', hr.token)).body.registers.map((r) => r.key), ['staff']);
  const d = await api('GET', `/dashboard?${week}`, asha.token);
  ok(d, 'dashboard');
  assert.equal(d.body.canEdit, true);
  assert.equal(d.body.canApprove, false);
  assert.equal((await api('GET', '/dashboard?period=week&week=nope', asha.token)).status, 400);
});

// ── registers ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
console.log('Registers');
await check('bookings fill in by themselves (a request nobody confirmed is not one); a booking of Team N cannot be typed by hand', async () => {
  const r = await api('GET', `/registers/bookings?${week}`, asha.token);
  ok(r, 'bookings');
  const names = r.body.rows.map((x) => x.cells.bride).sort();
  // the cancelled one was booked and is worked outside the week: it is in the cancelled & postponed register instead
  assert.deepEqual(names, ['Bride A', 'Bride B', 'Later Client']);
  assert.deepEqual((await api('GET', `/registers/changes?${week}`, asha.token)).body.rows.map((x) => x.cells.client).sort(), ['Gone Client', 'Later Client']);
  assert.equal(r.body.rows.find((x) => x.cells.bride === 'Bride A').cells.workStatus, 'Completed');
  assert.equal(r.body.canAdd, false);
  assert.equal((await api('POST', '/registers/bookings', asha.token, { cells: { bride: 'X' } })).status, 400);
});

await check('the CRM marks a booking Nizan (saved on the booking) and when the starting message went', async () => {
  ok(await api('PUT', '/registers/bookings/notes', asha.token, { refId: bkA, cells: { owner: 'Nizan', startMsgOn: dA, bride: 'HACKED' } }), 'note');
  assert.equal((await Booking.findById(bkA).lean()).company, 'nizan');
  const row = (await api('GET', `/registers/bookings?${week}`, asha.token)).body.rows.find((x) => x.refId === bkA);
  assert.deepEqual([row.cells.owner, row.cells.startMsgOn, row.cells.bride], ['Nizan', dA, 'Bride A']);
  assert.equal((await api('PUT', '/registers/bookings/notes', asha.token, { refId: 'f'.repeat(24), cells: { startMsgOn: dA } })).status, 404);
  assert.equal((await api('PUT', '/registers/leave/notes', asha.token, { refId: bkA, cells: { reason: 'x' } })).status, 404);
});

await check('a trial complaint and the action taken; a typed verification form; outsource is "whole" when only the outside artist works', async () => {
  ok(await api('PUT', '/registers/trials/notes', asha.token, { refId: String(trial.insertedId), cells: { complaint: 'Shade mismatch', action: 'Re-trial offered', resolved: true } }), 'trial note');
  const add = await api('POST', '/registers/verification', asha.token, { cells: { client: 'Bride A', sentOn: dA, filled: false, sentBy: 'Asha' } });
  assert.equal(add.status, 201, JSON.stringify(add.body));
  assert.equal((await api('POST', '/registers/verification', asha.token, { cells: { client: 'Bride A' } })).status, 400);
  const os = (await api('GET', `/registers/outsource?${week}`, asha.token)).body.rows;
  assert.deepEqual(os.map((r) => [r.cells.artist, r.cells.scope, r.cells.part]), [['Rani Outsource', 'Whole', 'Full work']]);
});

let staffRow;
await check('a staff request starts Pending; only management decides it', async () => {
  assert.equal((await api('POST', '/registers/staff', asha.token, { cells: { raisedOn: dA, role: 'Artist', count: 2, reason: 'Season dates overlap', decision: 'Approved' } })).status, 201);
  const rows = (await api('GET', `/registers/staff?${week}`, hr.token)).body.rows;
  staffRow = rows[0];
  assert.equal(staffRow.cells.decision, 'Pending', 'a CRM login cannot approve it while adding it');
  assert.equal((await api('PUT', `/registers/staff/rows/${staffRow.id}`, asha.token, { cells: { decision: 'Approved' } })).status, 400);
  assert.equal((await api('PUT', `/registers/staff/rows/${staffRow.id}`, hr.token, { cells: { decision: 'Approved' } })).status, 403);
  assert.equal((await api('POST', '/registers/staff', asha.token, { cells: { raisedOn: dA, role: 'CRM executive', count: 1, reason: 'Follow-ups falling behind' } })).status, 201);
});

// ── the dashboard ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
console.log('Dashboard');
await check('last week from the registers: clients, Nizan vs Team, trials, forms, reviews, photos, outsource, shoots, leave, changes, staff', async () => {
  const f = (await api('GET', `/dashboard?${week}`, head.token)).body.figures;
  assert.equal(f.clients.total, 1, 'Diya, from the chat');
  assert.equal(f.clients.new, 1);
  assert.deepEqual(f.works.completed, { nizan: 1, team: 1, total: 2 });
  assert.deepEqual(f.works.booked, { nizan: 1, team: 0, total: 1 });
  assert.deepEqual(f.works.startingMessages, { nizan: 1, team: 0, total: 1 });
  assert.deepEqual([f.trials.booked, f.trials.completed, f.trials.complaints, f.trials.complaintsResolved], [1, 1, 1, 1]);
  assert.deepEqual([f.verification.sent, f.verification.filled, f.verification.pending], [1, 0, 1]);
  assert.deepEqual([f.reviews.count, f.reviews.average, f.reviews.negative], [1, 2, 1]);
  assert.equal(f.reviews.byMember[0].member, 'Rani Outsource');
  assert.deepEqual([f.photos.due, f.photos.received, f.photos.pending], [2, 0, 2]);
  assert.deepEqual([f.outsource.total, f.outsource.whole], [1, 1]);
  assert.equal(f.shoots.count, 1);
  assert.deepEqual([f.leave.applied, f.leave.pending], [1, 1]);
  assert.deepEqual([f.changes.cancelled, f.changes.postponed], [1, 1]);
  assert.equal(f.changes.reasons[0].label, 'Budget');
  assert.equal(f.staff.moreNeeded, 3);
  assert.equal(f.staff.allocatedUpTo, addDays(today, 2), 'the day before the first work nobody is on');
});

await check('management approves a staff request; it no longer counts as more staff required', async () => {
  ok(await api('PUT', `/registers/staff/rows/${staffRow.id}`, admin.token, { cells: { decision: 'Approved' } }), 'decide');
  assert.equal((await api('GET', `/dashboard?${week}`, head.token)).body.figures.staff.moreNeeded, 1);
});

await check('a row added by hand keeps who added it and why; the ERP\'s own row cannot be added again; every count is split ERP / by hand', async () => {
  const add = await api('POST', '/registers/support', asha.token, { cells: { date: dA, client: 'Gopika', type: 'New enquiry' }, reason: 'Called on the office phone' });
  assert.equal(add.status, 201, JSON.stringify(add.body));
  assert.deepEqual([add.body.row.addedBy, add.body.row.reason], ['Asha', 'Called on the office phone']);
  // Diya is in the chat that day, and Bride B's review came in from the form: adding them by hand would count them twice
  const twin = await api('POST', '/registers/support', asha.token, { cells: { date: dA, client: ' diya ', type: 'Follow-up' } });
  assert.equal(twin.status, 409, JSON.stringify(twin.body));
  assert.match(twin.body.message, /already in the register from the ERP/);
  assert.equal((await api('POST', '/registers/reviews', asha.token, { cells: { date: dB, client: 'Bride B', stars: 3 } })).status, 409);
  assert.equal((await api('POST', '/registers/support', asha.token, { cells: { date: dA, client: 'Hiba', type: 'Follow-up' }, reason: 'x'.repeat(201) })).status, 400);
  // only the rows added by hand, with who and why
  const hand = (await api('GET', `/registers/support?${week}&source=hand`, head.token)).body.rows;
  assert.deepEqual(hand.map((r) => [r.cells.client, r.addedBy, r.reason]), [['Gopika', 'Asha', 'Called on the office phone']]);
  const erp = (await api('GET', `/registers/support?${week}&source=erp`, head.token)).body.rows;
  assert.deepEqual(erp.map((r) => r.cells.client), ['Diya']);
  assert.equal((await api('GET', `/registers/support?${week}&source=typed`, head.token)).status, 400);
  const d = (await api('GET', `/dashboard?${week}`, head.token)).body;
  assert.equal(d.figures.clients.total, 2);
  assert.deepEqual(d.figures.sources.clientsTotal, { erp: 1, hand: 1 });
  assert.deepEqual(d.figures.sources.formsSent, { erp: 0, hand: 1 }, 'the form typed in the verification register');
  assert.deepEqual(d.figures.sources.completedTotal, { erp: 2, hand: 0 }, 'no Nizan work is typed yet');
  assert.deepEqual(d.figures.byHand.registers.map((r) => [r.key, r.count, r.people]), [['support', 1, ['Asha']], ['verification', 1, ['Asha']]]);
  assert.deepEqual([d.check.level, d.check.line], ['draft', 'Draft — not handed in or checked yet']);
});

// ── the weekly form ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
console.log('Weekly form');
await check("Nizan's works, typed as a number: counted as completed and booked on the form, the report and both files; Team N's are refused; removed again", async () => {
  const before = (await api('GET', `/week?week=${mon}`, asha.token)).body.effective;
  const bookings = await Booking.countDocuments();
  const post = (cells, token = asha.token) => api('POST', '/registers/bookings', token, { cells, reason: 'Nizan work, not in this ERP' });
  const rows = [];
  for (const cells of [
    { bride: 'No name 1', owner: 'Nizan', workDate: dA },
    { bride: 'No name 2', owner: 'Nizan', workDate: dA },
    { bride: 'No name 3', owner: 'Nizan', bookedOn: dB },
  ]) {
    const r = await post(cells);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    rows.push(r.body.row);
  }
  assert.deepEqual(rows.map((r) => [r.day, r.cells.workStatus, r.addedBy]), [[dA, 'Completed', 'Asha'], [dA, 'Completed', 'Asha'], [dB, 'Booked', 'Asha']]);
  assert.equal((await post({ bride: 'X', owner: 'Team N', workDate: dA })).status, 400);
  assert.equal((await post({ bride: 'X', owner: 'Nizan' })).status, 400);
  assert.equal((await post({ bride: 'X', owner: 'Nizan', workDate: dA }, artist.token)).status, 403);
  assert.equal((await api('PUT', `/registers/bookings/rows/${rows[0].id}`, asha.token, { cells: { owner: 'Team N' } })).status, 400);
  const v = (await api('GET', `/week?week=${mon}`, asha.token)).body;
  assert.equal(v.effective.completedNizan, before.completedNizan + 2);
  assert.equal(v.effective.bookedNizan, before.bookedNizan + 1);
  assert.deepEqual([v.effective.completedTeam, v.effective.bookedTeam, v.effective.sentNizan], [before.completedTeam, before.bookedTeam, before.sentNizan]);
  assert.deepEqual([v.sources.completedNizan.hand, v.sources.bookedNizan.hand, v.sources.completedTeam.hand], [2, 1, 0]);
  const d = (await api('GET', `/dashboard?${week}`, head.token)).body;
  assert.equal(d.figures.works.completed.nizan, before.completedNizan + 2);
  // the rows are in the register with who typed them; nothing was written to a booking
  const hand = (await api('GET', `/registers/bookings?${week}&source=hand`, asha.token)).body;
  assert.deepEqual([hand.total, hand.canAdd], [3, false]);
  assert.equal(await Booking.countDocuments(), bookings);
  for (const f of [`/export?${week}&format=pdf`, `/week/export?week=${mon}&format=pdf`]) assert.equal((await download(f, asha.token)).bytes.subarray(0, 4).toString(), '%PDF', f);
  const { default: XLSX } = await import('xlsx');
  const sheet = XLSX.utils.sheet_to_json(XLSX.read((await download(`/week/export?week=${mon}&format=xlsx`, asha.token)).bytes).Sheets['Weekly form'], { header: 1 });
  assert.deepEqual(sheet.find((r) => r[1] === 'Completed: Nizan').slice(2, 5), [before.completedNizan + 2, before.completedNizan, 2]);
  for (const r of rows) ok(await api('DELETE', `/registers/bookings/rows/${r.id}`, asha.token), 'removed');
  assert.deepEqual((await api('GET', `/week?week=${mon}`, asha.token)).body.effective, before);
});

await check('starting messages, typed as a number: Nizan and Team N counted on the form, the report and both files; no booking is touched; removed again', async () => {
  const before = (await api('GET', `/week?week=${mon}`, asha.token)).body.effective;
  const bookings = JSON.stringify(await Booking.find().sort({ _id: 1 }).lean());
  const post = (cells, token = asha.token) => api('POST', '/registers/bookings', token, { cells, reason: 'Starting messages, typed as a number' });
  const rows = [];
  for (const [i, owner] of ['Nizan', 'Team N', 'Team N'].entries()) {
    const r = await post({ bride: `No name ${i + 1}`, owner, startMsgOn: dA });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual([r.body.row.day, r.body.row.cells.workStatus, r.body.row.addedBy], [dA, 'Message sent', 'Asha']);
    rows.push(r.body.row);
  }
  assert.equal((await post({ bride: 'X', startMsgOn: dA })).status, 400);
  assert.equal((await post({ bride: 'X', owner: 'Team N', startMsgOn: dA, workDate: dA })).status, 400);
  assert.equal((await post({ bride: 'X', owner: 'Team N', startMsgOn: dA }, artist.token)).status, 403);
  const v = (await api('GET', `/week?week=${mon}`, asha.token)).body;
  assert.deepEqual(v.effective, { ...before, sentNizan: before.sentNizan + 1, sentTeam: before.sentTeam + 2, sentTotal: before.sentTotal + 3 }, 'only the messages changed');
  assert.deepEqual([v.sources.sentNizan.hand, v.sources.sentTeam.hand], [1, 2]);
  assert.equal((await api('GET', `/dashboard?${week}`, head.token)).body.figures.works.startingMessages.total, before.sentTotal + 3);
  assert.equal(JSON.stringify(await Booking.find().sort({ _id: 1 }).lean()), bookings);
  for (const f of [`/export?${week}&format=pdf`, `/week/export?week=${mon}&format=pdf`]) assert.equal((await download(f, asha.token)).bytes.subarray(0, 4).toString(), '%PDF', f);
  const { default: XLSX } = await import('xlsx');
  const sheet = XLSX.utils.sheet_to_json(XLSX.read((await download(`/week/export?week=${mon}&format=xlsx`, asha.token)).bytes).Sheets['Weekly form'], { header: 1 });
  assert.deepEqual(sheet.find((r) => r[1] === 'Sent: Team').slice(2, 5), [before.sentTeam + 2, before.sentTeam, 2]);
  for (const r of rows) ok(await api('DELETE', `/registers/bookings/rows/${r.id}`, asha.token), 'removed');
  assert.deepEqual((await api('GET', `/week?week=${mon}`, asha.token)).body.effective, before);
});

await check('the build rules stop the hand-in until the reasons are there', async () => {
  const v = (await api('GET', `/week?week=${mon}`, asha.token)).body;
  assert.equal(v.status, 'draft');
  assert.equal(v.records.completedNizan, 1);
  assert.equal(v.effective.completedTotal, 2);
  assert.equal(v.auto.leaveApplied, 1);
  assert.equal(v.missing.length, 4, v.missing.join(' | '));
  const s = await api('POST', '/week/submit', asha.token, { week: mon });
  assert.equal(s.status, 400);
  assert.equal(s.body.missing.length, 4);
});

await check('counts are never typed: a number sent over one is ignored, one typed before is history; reasons added; handed in', async () => {
  // an older app still sends numbers typed over the counts — they are dropped, the counts stay the rows'
  const odd = await api('PUT', '/week', asha.token, { week: mon, overrides: { formsFilled: 5, newClients: 30 } });
  ok(odd, 'save with typed numbers');
  assert.deepEqual([odd.body.effective.formsFilled, odd.body.effective.newClients], [0, 2]);
  // a number typed before the change stays beside the count, not in it
  await CrmWeekReport.updateOne({ weekFrom: mon }, { $set: { 'typed.overrides.newClients': 3 } });
  const saved = await api('PUT', '/week', asha.token, { week: mon, notes: { formsPendingReason: 'Awaiting reply', remarks: 'Close the pending forms first.' } });
  ok(saved, 'save');
  assert.equal(saved.body.effective.clientsTotal, 2, 'Diya from the chat and Gopika added by hand');
  assert.deepEqual(saved.body.legacy, [{ key: 'newClients', label: 'New clients', typed: 3, records: 2 }]);
  assert.deepEqual(saved.body.sources.newClients, { erp: 1, hand: 1 });
  ok(await api('PUT', '/registers/reviews/notes', asha.token, { refId: String(review.insertedId), cells: { action: 'Called and apologised' } }), 'review action');
  for (const id of [bkA, bkB]) ok(await api('PUT', '/registers/photos/notes', asha.token, { refId: id, cells: { requestedOn: dB, pendingReason: 'Travelling' } }), 'photo reason');
  ok(await api('PUT', '/registers/changes/notes', asha.token, { refId: bkD, cells: { dateNotFixed: true, reason: 'Date change' } }), 'postponed');
  const s = await api('POST', '/week/submit', asha.token, { week: mon });
  ok(s, 'submit');
  assert.equal(s.body.status, 'submitted');
  assert.equal(s.body.preparedBy, 'Asha');
  assert.equal(s.body.canEdit, false);
  assert.equal((await api('PUT', '/week', asha.token, { week: mon, notes: { remarks: 'x' } })).status, 409);
});

await check('the CRM Head approves: the week is locked (its rows cannot change); reopened, they can', async () => {
  assert.equal((await api('POST', '/week/approve', asha.token, { week: mon })).status, 403);
  const a = await api('POST', '/week/approve', head.token, { week: mon });
  ok(a, 'approve');
  assert.equal(a.body.status, 'approved');
  assert.equal(a.body.reviewedBy, 'Meera');
  const form = (await api('GET', `/registers/verification?${week}`, asha.token)).body.rows[0];
  assert.equal(form.locked, true);
  assert.equal((await api('PUT', `/registers/verification/rows/${form.id}`, asha.token, { cells: { filled: true, filledOn: dB } })).status, 409);
  assert.equal((await api('PUT', '/registers/trials/notes', asha.token, { refId: String(trial.insertedId), cells: { action: 'x' } })).status, 409);
  ok(await api('POST', '/week/reopen', head.token, { week: mon, note: 'One more form came back' }), 'reopen');
  ok(await api('PUT', `/registers/verification/rows/${form.id}`, asha.token, { cells: { filled: true, filledOn: dB } }), 'edit after reopen');
});

await check('the CRM Head cannot approve a week they handed in themselves — management does', async () => {
  ok(await api('POST', '/week/submit', head.token, { week: mon }), 'head submits');
  assert.equal((await api('POST', '/week/approve', head.token, { week: mon })).status, 403);
  const a = await api('POST', '/week/approve', admin.token, { week: mon });
  ok(a, 'admin approves');
  assert.equal(a.body.reviewedBy, 'Boss');
  const kept = (await api('GET', `/week?week=${mon}`, asha.token)).body;
  assert.equal(kept.figures.verification.filled, 1, 'the snapshot of the hand-in');
  assert.match(kept.check.line, /^Approved by Boss on \d{1,2} [A-Z][a-z]{2} \d{4}$/);
});

await check('an approved week shows what was approved; an ERP record that came later is listed beside it, not mixed in', async () => {
  // a review for that week is submitted after the approval
  await Review.collection.insertOne({ token: 'tok-2', booking: new mongoose.Types.ObjectId(bkA), brideName: 'Bride A', status: 'submitted', overall: 5, submittedAt: at(dA), createdAt: new Date(), updatedAt: new Date() });
  const d = (await api('GET', `/dashboard?${week}`, head.token)).body;
  assert.equal(d.figures.reviews.count, 1, 'the approved figure');
  assert.equal(d.figures.handedIn, 'approved');
  assert.equal(d.check.level, 'approved');
  assert.deepEqual(d.changes.map((c) => c.items.map((i) => [i.key, i.was, i.now])), [[['reviewsReceived', 1, 2]]]);
  const v = (await api('GET', `/week?week=${mon}`, asha.token)).body;
  assert.deepEqual(v.changed.map((i) => [i.key, i.was, i.now]), [['reviewsReceived', 1, 2]]);
  // the month is the registers as they are, and says which approved week changed
  const month = dA.slice(0, 7);
  const m = (await api('GET', `/dashboard?period=month&month=${month}`, head.token)).body;
  assert.match(m.check.line, /weeks? approved/);
  if (addDays(mon, 6).slice(0, 7) === month && mon.slice(0, 7) === month) {
    assert.deepEqual(m.changes.map((c) => c.monday), [mon], 'a whole week of the month');
    assert.equal(m.figures.reviews.count, 2, 'the month counts every row');
  }
});

// ── month remark and export ────────────────────────────────────────────────────────────────────────────────────────────────────────────
console.log('Month and export');
await check('the month shows the weeks\' remarks and its own', async () => {
  const month = dA.slice(0, 7);
  ok(await api('PUT', '/month-note', asha.token, { month, remark: 'Bookings stayed ahead of completions.' }), 'month note');
  const d = (await api('GET', `/dashboard?period=month&month=${month}`, head.token)).body;
  assert.equal(d.monthRemark, 'Bookings stayed ahead of completions.');
  const texts = d.figures.remarks.map((r) => r.text);
  assert.ok(texts.includes('Bookings stayed ahead of completions.'));
  assert.ok(texts.includes('Close the pending forms first.'), JSON.stringify(d.figures.remarks));
});

await check('export: "CRM_Report_Week<N>_<year>.pdf" and the Excel workbook; a custom range', async () => {
  const { week: wn, year } = isoWeekOf(mon);
  const pdf = await download(`/export?format=pdf&${week}`, head.token);
  assert.equal(pdf.status, 200, pdf.bytes.toString().slice(0, 200));
  assert.match(pdf.type, /pdf/);
  assert.match(pdf.name, new RegExp(`CRM_Report_Week${wn}_${year}\\.pdf`));
  assert.equal(pdf.bytes.subarray(0, 4).toString(), '%PDF');
  const xlsx = await download(`/export?format=xlsx&period=month&month=${dA.slice(0, 7)}`, head.token);
  assert.equal(xlsx.status, 200);
  assert.match(xlsx.name, /CRM_Report_[A-Z][a-z]{2}_\d{4}\.xlsx/);
  assert.equal(xlsx.bytes.subarray(0, 2).toString(), 'PK');
  const { default: XLSX } = await import('xlsx');
  const wb = XLSX.read(xlsx.bytes, { type: 'buffer' });
  assert.equal(wb.SheetNames[0], 'Summary');
  assert.equal(wb.SheetNames.length, 12);
  const custom = await download(`/export?format=pdf&period=custom&from=${mon}&to=${dB}`, asha.token);
  assert.match(custom.name, new RegExp(`CRM_Report_${mon}_to_${dB}\\.pdf`));
  assert.equal((await download(`/export?format=pdf&${week}`, artist.token)).status, 403);
});

await check('the weekly form downloads as entered: "CRM_Weekly_Report_Week<N>_<year>" PDF and Excel, each count split ERP / by hand', async () => {
  const { week: wn, year } = isoWeekOf(mon);
  const pdf = await download(`/week/export?week=${dB}&format=pdf`, asha.token);
  assert.equal(pdf.status, 200, pdf.bytes.toString().slice(0, 200));
  assert.match(pdf.name, new RegExp(`CRM_Weekly_Report_Week${wn}_${year}\\.pdf`));
  assert.equal(pdf.bytes.subarray(0, 4).toString(), '%PDF');
  const boxes = [...pdf.bytes.toString('latin1').matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)].map((m) => Number(m[1]) > Number(m[2]));
  assert.ok(boxes.length > 3, 'the dashboard and the form');
  assert.deepEqual(boxes.slice(0, 4), [true, true, true, false], "the week's dashboard first (3 landscape pages), then the form");
  const xlsx = await download(`/week/export?week=${mon}&format=xlsx`, head.token);
  assert.equal(xlsx.status, 200);
  assert.match(xlsx.name, new RegExp(`CRM_Weekly_Report_Week${wn}_${year}\\.xlsx`));
  const { default: XLSX } = await import('xlsx');
  const wb = XLSX.read(xlsx.bytes, { type: 'buffer' });
  assert.equal(wb.SheetNames[0], 'Weekly form');
  const rows = XLSX.utils.sheet_to_json(wb.Sheets['Weekly form'], { header: 1 });
  const nc = rows.find((r) => r[1] === 'New clients');
  assert.deepEqual(nc.slice(2, 6), [2, 1, 1, 3], 'the count, from the ERP, added by hand, and the number typed before (not counted)');
  assert.ok(rows.some((r) => r[0] === 'Checked' && /^Approved by Boss/.test(r[1])), 'whether it was checked');
  assert.ok(rows.some((r) => r[0] === 'Where the numbers come from' && /Added by hand this period: 2 rows/.test(r[1])), JSON.stringify(rows.filter((r) => r[0] === 'Where the numbers come from')));
  assert.ok(rows.some((r) => r[0] === 'Where the numbers come from' && /changed after it was approved: Reviews received 1 → 2/.test(r[1])));
  assert.ok(rows.some((r) => r[1] === 'Remarks' && r[2] === 'Close the pending forms first.'), 'the notes typed in');
  assert.ok(rows.some((r) => r[1] === 'Status' || r[0] === 'Status'));
  assert.ok(wb.SheetNames.includes('Cancelled and postponed'));
  assert.equal((await download(`/week/export?week=${mon}&format=doc`, head.token)).status, 400);
  assert.equal((await download(`/week/export?week=${mon}&format=pdf`, artist.token)).status, 403);
});

server.close();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log(`  ✖ ${f}`);
  process.exit(1);
}
