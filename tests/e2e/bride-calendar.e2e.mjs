// End-to-end check of the CRM report's "Other points" 1, 2, 3 and 5: the bride record (/api/bride-record), each client's team on the
// client list (/api/customers), the calendar's shoots + approved leave + work teams, the leave clash check and the calendar export
// (/api/calendar-marks).
// Against a THROWAWAY local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything else, and drops its database):
//
//   node tests/e2e/bride-calendar.e2e.mjs
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN']) {
  process.env[k] = '';
}
await mongoose.connect('mongodb://127.0.0.1:27099/bride_calendar_e2e');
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
const Customer = await imp('models/Customer.js');
const CrmBookingCare = await imp('models/CrmBookingCare.js');
const CrmRegisterRow = await imp('models/CrmRegisterRow.js');
const { addDays, istDayKey } = await mod('utils/istDate.js');
const { brideRecordRoutes, calendarMarksRoutes } = await mod('routes/brideCalendarRoutes.js');

const app = express();
app.use(express.json());
app.use('/api/bride-record', brideRecordRoutes);
app.use('/api/calendar-marks', calendarMarksRoutes);
app.use('/api/customers', await imp('routes/customerRoutes.js'));
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;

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
const today = istDayKey(new Date());
const d1 = addDays(today, 3);
const d2 = addDays(today, 4);
const past = addDays(today, -6);
const at = (d) => new Date(`${d}T12:00:00+05:30`);

const kavya = await Employee.create({ name: 'Kavya', artistRole: 'artist', status: 'active', skills: ['makeup'] });
const hana = await Employee.create({ name: 'Hana', artistRole: 'assistant', status: 'active', skills: ['hair'] });
const rani = await Employee.create({ name: 'Rani', artistRole: 'artist', status: 'active', isAssociate: true, skills: ['draping'] });
const tara = await Employee.create({ name: 'Tara', artistRole: 'artist', status: 'active', skills: ['makeup'] });

const mkUser = async (key, role, extra = {}) => {
  const user = await User.create({ name: key, email: `${key.toLowerCase()}@e2e.test`, password: 'secret123', role, ...extra });
  return { user, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const crm = await mkUser('Asha', 'crm');
const hr = await mkUser('Hema', 'hr');
const admin = await mkUser('Adm', 'admin');
const fleet = await mkUser('Fleet', 'fleet_manager');
const artist = await mkUser('KavyaLogin', 'artist', { employeeId: kavya._id });
const other = await mkUser('TaraLogin', 'artist', { employeeId: tara._id });

const raw = async (fields) => {
  const first = fields.selectedDates?.[0] ?? d1;
  const r = await Booking.collection.insertOne({ service: 'Bridal', totalPrice: 1, status: 'confirmed', serviceStart: at(first), serviceEnd: at(first), bookingDate: at(first), createdAt: at(past), updatedAt: new Date(), ...fields });
  return String(r.insertedId);
};
const bk = await raw({
  customerName: 'Bride One',
  phone: '+91 98951 00001',
  bookingNumber: 'B-1',
  selectedDates: [d1],
  assignedStaff: [
    { employeeId: kavya._id, artistName: 'Kavya', roleType: 'lead', role: 'Lead Artist' },
    { employeeId: hana._id, artistName: 'Hana', roleType: 'assistant', role: 'Assistant' },
    { employeeId: rani._id, artistName: 'Rani', roleType: 'assistant', role: 'Assistant', type: 'outsource' },
  ],
});
const bkPast = await raw({ customerName: 'Bride Two', phone: '9895100002', bookingNumber: 'B-2', selectedDates: [past], assignedStaff: [{ employeeId: tara._id, artistName: 'Tara', roleType: 'lead' }] });
await raw({ customerName: 'Gone', phone: '9895100003', bookingNumber: 'B-3', status: 'cancelled', selectedDates: [d1], assignedStaff: [{ employeeId: kavya._id, artistName: 'Kavya', roleType: 'lead' }] });
await Trial.collection.insertOne({ trialNumber: 'T-1', clientName: 'Bride One', phone: '9895100001', trialDate: past, status: 'completed', assignedStaff: [{ employeeId: tara._id, artistName: 'Tara', roleType: 'lead' }], createdAt: at(past), updatedAt: new Date() });
const trialOnLeave = await Trial.collection.insertOne({ trialNumber: 'T-2', clientName: 'Bride Three', phone: '9895100004', trialDate: d2, startTime: '10:00', status: 'scheduled', assignedStaff: [{ employeeId: kavya._id, artistName: 'Kavya', roleType: 'lead' }], createdAt: at(past), updatedAt: new Date() });
await Review.collection.insertOne({ token: 'tok-2', booking: new mongoose.Types.ObjectId(bkPast), brideName: 'Bride Two', status: 'submitted', overall: 5, submittedAt: at(past), createdAt: at(past), updatedAt: at(past) });
await CrmBookingCare.collection.insertOne({ bookingId: new mongoose.Types.ObjectId(bkPast), photos: [], createdAt: new Date(), updatedAt: new Date() });
await CrmRegisterRow.collection.insertOne({ register: 'photos', refId: bkPast, day: past, cells: { received: false, pendingReason: 'Editor on leave' }, createdAt: new Date(), updatedAt: new Date() });
await MarketingShoot.collection.insertOne({ title: 'Portfolio shoot', shootType: 'Full Shoot', status: 'planned', shootDate: d2, startTime: '09:00', endTime: '13:00', location: 'Studio', crew: [{ employeeId: kavya._id, name: 'Kavya', role: 'Artist' }], createdAt: new Date(), updatedAt: new Date() });
await MarketingShoot.collection.insertOne({ title: 'Brand reel', shootType: 'Reel', status: 'planned', shootDate: d2, crew: [{ employeeId: tara._id, name: 'Tara' }], createdAt: new Date(), updatedAt: new Date() });
await MarketingShoot.collection.insertOne({ title: 'Dropped', shootType: 'Reel', status: 'cancelled', shootDate: d2, crew: [], createdAt: new Date(), updatedAt: new Date() });
const leaveApproved = await LeaveRequest.collection.insertOne({ employeeId: hana._id, employeeName: 'Hana', leaveTypeName: 'Casual', reason: 'Wedding at home', fromDate: at(d2), toDate: at(d2), days: 1, status: 'approved', createdAt: at(past), updatedAt: at(past) });
// office staff and a driver on leave the same day — never on the calendar (only artists' leave shows, 2026-12-14). Lubna is filed as
// office staff with no artistRole set (it defaults to 'artist'), as the Timebox leave webhook used to make them.
const lubna = await Employee.create({ name: 'Lubna (accounts)', category: 'administrative', status: 'active' });
const sameer = await Employee.create({ name: 'Sameer (office)', artistRole: 'staff', category: 'operations', status: 'active' });
const dev = await Employee.create({ name: 'Dev (driver)', artistRole: 'driver', status: 'active' });
// Hidha and Fida: office staff whose records say artist / operations (what the boot staff sync leaves of a record whose artistRole was never
// set) — their logins (accounts; HR, linked by email only) say they are office staff. Meera: an artist login on an artist record — shown.
const hidha = await Employee.create({ name: 'Hidha (accounts)', artistRole: 'artist', category: 'operations', status: 'active' });
const fida = await Employee.create({ name: 'Fida (HR)', email: 'fida@e2e.test', artistRole: 'artist', category: 'operations', status: 'active' });
const meera = await Employee.create({ name: 'Meera', artistRole: 'artist', category: 'operations', status: 'active' });
await User.create({ name: 'Hidha', email: 'hidha@e2e.test', password: 'secret123', role: 'accounts', employeeId: hidha._id });
await User.create({ name: 'Fida', email: 'fida@e2e.test', password: 'secret123', role: 'hr' });
await User.create({ name: 'Meera', email: 'meera@e2e.test', password: 'secret123', role: 'artist', employeeId: meera._id });
for (const e of [lubna, sameer, dev, hidha, fida]) {
  await LeaveRequest.collection.insertOne({ employeeId: e._id, employeeName: e.name, leaveTypeName: 'Casual', reason: 'Personal', fromDate: at(d2), toDate: at(d2), days: 1, status: 'approved', createdAt: at(past), updatedAt: at(past) });
}
await LeaveRequest.collection.insertOne({ employeeId: meera._id, employeeName: 'Meera', leaveTypeName: 'Casual', reason: 'Family', fromDate: at(addDays(today, 5)), toDate: at(addDays(today, 5)), days: 1, status: 'approved', createdAt: at(past), updatedAt: at(past) });
const leavePending = await LeaveRequest.collection.insertOne({ employeeId: kavya._id, employeeName: 'Kavya', leaveTypeName: 'Casual', reason: 'Travel', fromDate: at(d1), toDate: at(d2), days: 2, status: 'pending', createdAt: at(past), updatedAt: at(past) });
await Customer.collection.insertMany([
  { name: 'Bride One', email: 'one@e2e.test', phone: '9895100001', status: 'active', createdAt: new Date(), updatedAt: new Date() },
  { name: 'Bride Two', email: 'two@e2e.test', phone: '9895100002', status: 'active', createdAt: new Date(), updatedAt: new Date() },
  { name: 'No Booking', email: 'none@e2e.test', phone: '9895100099', status: 'active', createdAt: new Date(), updatedAt: new Date() },
]);

console.log('Bride record, front view, leave clashes, calendar');

// ── 1. the bride record ────────────────────────────────────────────────────────────────────────────────────────────────────────────
await check('bride record: her team from the allocation and the trial, outsource marked; review + photos not due yet', async () => {
  const r = await api('GET', `/bride-record/${bk}`, crm.token);
  ok(r, 'get');
  const n = (list) => list.map((p) => p.name);
  assert.deepEqual(n(r.body.team.trial), ['Tara']); // her trial, by phone
  assert.deepEqual(n(r.body.team.makeup), ['Kavya']);
  assert.deepEqual(n(r.body.team.hair), ['Hana']);
  assert.deepEqual(n(r.body.team.draping), ['Rani']);
  assert.equal(r.body.team.draping[0].outsource, true);
  assert.equal(r.body.team.makeup[0].outsource, false);
  assert.equal(r.body.review.state, 'none');
  assert.equal(r.body.photos.state, 'not_due');
  assert.equal(r.body.canEdit, true);
  assert.deepEqual(r.body.choices.map((p) => p.name), ['Kavya', 'Hana', 'Rani']);
});

await check('bride record: a past work shows the review given and the photos pending with the reason', async () => {
  const r = await api('GET', `/bride-record/${bkPast}`, crm.token);
  ok(r, 'get');
  assert.equal(r.body.review.state, 'given');
  assert.equal(r.body.review.stars, 5);
  assert.equal(r.body.photos.state, 'pending');
  assert.match(r.body.photos.label, /Editor on leave/);
});

await check('bride record: the CRM types Instagram, the links and who does hair; bad input refused; edits update at once', async () => {
  const bad = await api('PUT', `/bride-record/${bk}`, crm.token, { outfitLink: 'not a link' });
  assert.equal(bad.status, 400);
  const outsider = await api('PUT', `/bride-record/${bk}`, crm.token, { parts: { hair: [String(tara._id)] } });
  assert.equal(outsider.status, 400); // not on the booking
  const r = await api('PUT', `/bride-record/${bk}`, crm.token, { instagramId: '@bride.one', outfitLink: 'https://drive.google.com/outfit', ornamentsLink: 'https://drive.google.com/gold', parts: { hair: [String(rani._id)] } });
  ok(r, 'put');
  assert.equal(r.body.instagramId, 'bride.one');
  assert.equal(r.body.outfitLink, 'https://drive.google.com/outfit');
  assert.deepEqual(r.body.team.hair.map((p) => p.name), ['Rani']);
  assert.deepEqual(r.body.team.draping.map((p) => p.name), ['Rani']); // draping was not set: still guessed
  assert.deepEqual(r.body.team.others.map((p) => p.name), ['Hana']); // hair is the CRM's now: Hana's part is not known
});

await check('bride record: who may edit — an artist and fleet read it only; a bad id is 404', async () => {
  const r = await api('PUT', `/bride-record/${bk}`, artist.token, { instagramId: 'x' });
  assert.equal(r.status, 403);
  const f = await api('GET', `/bride-record/${bk}`, fleet.token);
  ok(f, 'fleet reads');
  assert.equal(f.body.canEdit, false);
  assert.equal((await api('GET', `/bride-record/${'f'.repeat(24)}`, crm.token)).status, 404);
  assert.equal((await api('GET', '/bride-record/nope', crm.token)).status, 404);
});

await check('bride record: handing a part back to the allocation (null), and allocation changes show at once', async () => {
  ok(await api('PUT', `/bride-record/${bk}`, crm.token, { parts: { hair: null } }), 'reset');
  await Booking.collection.updateOne({ _id: new mongoose.Types.ObjectId(bk) }, { $pull: { assignedStaff: { employeeId: hana._id } } });
  const r = await api('GET', `/bride-record/${bk}`, crm.token);
  assert.deepEqual(r.body.team.hair, []); // Hana was taken off the work
  assert.deepEqual(r.body.team.draping.map((p) => p.name), ['Rani']);
  await Booking.collection.updateOne({ _id: new mongoose.Types.ObjectId(bk) }, { $push: { assignedStaff: { employeeId: hana._id, artistName: 'Hana', roleType: 'assistant', role: 'Assistant' } } });
});

// ── 2. front view: the client list ─────────────────────────────────────────────────────────────────────────────────────────────────
await check('client list: each row carries her team line from her next work (paged, and the event-sorted pass)', async () => {
  for (const q of ['?page=1&limit=20', '?page=1&limit=20&sort=event_soonest']) {
    const r = await api('GET', `/customers${q}`, crm.token);
    ok(r, q);
    const one = r.body.items.find((c) => c.name === 'Bride One');
    assert.match(one.teamLine, /^Trial Tara · Makeup Kavya · Hair Hana · Draping Rani \(outsource\)$/, `${q}: ${one.teamLine}`);
    assert.equal(one.teamBookingId, bk);
    const two = r.body.items.find((c) => c.name === 'Bride Two');
    assert.equal(two.teamLine, 'Makeup Tara');
    const none = r.body.items.find((c) => c.name === 'No Booking');
    assert.equal(none.teamLine, undefined);
  }
});

// ── 5. the calendar's other types ──────────────────────────────────────────────────────────────────────────────────────────────────
const from = today;
const to = addDays(today, 10);
await check('calendar marks: shoots (not cancelled), approved leave only, and each work team', async () => {
  const r = await api('GET', `/calendar-marks?from=${from}&to=${to}`, crm.token);
  ok(r, 'marks');
  assert.deepEqual(r.body.shoots.map((s) => s.title).sort(), ['Brand reel', 'Portfolio shoot']);
  const shoot = r.body.shoots.find((s) => s.title === 'Portfolio shoot');
  assert.equal(shoot.time, '09:00 – 13:00');
  assert.equal(shoot.crew[0].employeeId, String(kavya._id));
  assert.deepEqual(r.body.leave.map((l) => l.name), ['Hana', 'Meera']); // the pending leave never shows, nor office staff's or the driver's
  assert.equal(r.body.leave[0].from, d2);
  assert.equal(r.body.leave[0].reason, ''); // the CRM sees who and when, not why
  assert.deepEqual(r.body.teams[bk].makeup.map((p) => p.name), ['Kavya']);
  assert.equal(r.body.teams[bkPast], undefined); // not in the dates
});

await check('calendar marks: HR sees why; an artist sees only her own shoots, leave and works', async () => {
  const h = await api('GET', `/calendar-marks?from=${from}&to=${to}`, hr.token);
  assert.deepEqual(h.body.leave.map((l) => l.name), ['Hana', 'Meera']); // HR too: the calendar shows artists' leave only
  assert.equal(h.body.leave[0].reason, 'Wedding at home');
  assert.equal(h.body.leave[0].leaveType, 'Casual');
  const k = await api('GET', `/calendar-marks?from=${from}&to=${to}`, artist.token);
  ok(k, 'artist');
  assert.deepEqual(k.body.shoots.map((s) => s.title), ['Portfolio shoot']);
  assert.deepEqual(k.body.leave, []); // Hana's leave is not hers
  assert.deepEqual(Object.keys(k.body.teams), [bk]);
  const t = await api('GET', `/calendar-marks?from=${from}&to=${to}`, other.token);
  assert.deepEqual(t.body.shoots.map((s) => s.title), ['Brand reel']);
  assert.deepEqual(Object.keys(t.body.teams), []);
});

await check('calendar marks: bad dates refused', async () => {
  assert.equal((await api('GET', `/calendar-marks?from=${to}&to=${from}`, crm.token)).status, 400);
  assert.equal((await api('GET', `/calendar-marks?from=2026-01-01&to=2026-06-01`, crm.token)).status, 400);
  assert.equal((await api('GET', '/calendar-marks', crm.token)).status, 400);
});

// ── 3. leave clashes ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
await check('leave clashes: HR is shown the work, trial and shoot on the leave days; cancelled ones and other people are left out', async () => {
  const r = await api('GET', `/calendar-marks/leave-clashes/${leavePending.insertedId}`, hr.token);
  ok(r, 'clashes');
  assert.equal(r.body.name, 'Kavya');
  assert.deepEqual(r.body.works.map((w) => [w.day, w.client]), [[d1, 'Bride One']]); // B-3 is cancelled
  assert.deepEqual(r.body.trials.map((t) => [t.day, t.client, t.time]), [[d2, 'Bride Three', '10:00']]);
  assert.equal(r.body.trials[0].trialId, String(trialOnLeave.insertedId));
  assert.deepEqual(r.body.shoots.map((s) => [s.day, s.title]), [[d2, 'Portfolio shoot']]);
  const none = await api('GET', `/calendar-marks/leave-clashes/${leaveApproved.insertedId}`, hr.token);
  assert.deepEqual([none.body.works.length, none.body.trials.length, none.body.shoots.length], [0, 0, 0]); // Hana is on no work on d2
  assert.equal((await api('GET', `/calendar-marks/leave-clashes/${leavePending.insertedId}`, artist.token)).status, 403);
  assert.equal((await api('GET', `/calendar-marks/leave-clashes/${'f'.repeat(24)}`, hr.token)).status, 404);
});

// ── 5. export ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
await check('calendar export: all types as PDF and Excel, one type, one artist; an artist gets only her own', async () => {
  const pdf = await download(`/calendar-marks/export?from=${from}&to=${to}&types=all&format=pdf`, crm.token);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.type, 'application/pdf');
  assert.match(pdf.name, new RegExp(`Calendar_All_${from}_to_${to}\\.pdf`));
  assert.equal(pdf.bytes.subarray(0, 4).toString(), '%PDF');
  const { default: XLSX } = await import('xlsx');
  const x = await download(`/calendar-marks/export?from=${from}&to=${to}&types=all&format=xlsx`, crm.token);
  assert.equal(x.status, 200);
  const wb = XLSX.read(x.bytes);
  assert.deepEqual(wb.SheetNames, ['All', 'Works', 'Trials', 'Shoots', 'Leave']);
  const rows = (s) => XLSX.utils.sheet_to_json(wb.Sheets[s], { header: 1 }).slice(6);
  assert.deepEqual(rows('Works').map((r) => r[2]), ['Bride One (B-1)']);
  assert.match(rows('Works')[0][4], /Trial Tara · Makeup Kavya/);
  assert.deepEqual(rows('Leave').map((r) => r[2]), ['Hana', 'Meera']); // artists' leave only
  assert.deepEqual(rows('Shoots').map((r) => r[2]).sort(), ['Brand reel', 'Portfolio shoot']);
  assert.equal(rows('All').length, 1 + 1 + 2 + 2); // work + trial + 2 shoots + 2 leave
  const leaveOnly = await download(`/calendar-marks/export?from=${from}&to=${to}&types=leave&format=xlsx`, crm.token);
  assert.match(leaveOnly.name, /Calendar_Leave_/);
  assert.deepEqual(XLSX.read(leaveOnly.bytes).SheetNames, ['Leave']);
  const tara1 = await download(`/calendar-marks/export?from=${from}&to=${to}&types=all&artist=${tara._id}&format=xlsx`, crm.token);
  const tw = XLSX.read(tara1.bytes);
  assert.equal(XLSX.utils.sheet_to_json(tw.Sheets.Works, { header: 1 }).slice(6).length, 0);
  assert.deepEqual(XLSX.utils.sheet_to_json(tw.Sheets.Shoots, { header: 1 }).slice(6).map((r) => r[2]), ['Brand reel']);
  assert.equal(XLSX.utils.sheet_to_json(tw.Sheets.Works, { header: 1 })[2][1], 'Tara');
  const assoc = XLSX.read((await download(`/calendar-marks/export?from=${from}&to=${to}&types=works&artist=associates&format=xlsx`, crm.token)).bytes);
  assert.equal(XLSX.utils.sheet_to_json(assoc.Sheets.Works, { header: 1 }).slice(6).length, 1); // Rani is on B-1
  const mine = XLSX.read((await download(`/calendar-marks/export?from=${from}&to=${to}&types=all&artist=all&format=xlsx`, other.token)).bytes);
  assert.equal(XLSX.utils.sheet_to_json(mine.Sheets.Works, { header: 1 }).slice(6).length, 0); // Tara has no work in these dates
  assert.deepEqual(XLSX.utils.sheet_to_json(mine.Sheets.Shoots, { header: 1 }).slice(6).map((r) => r[2]), ['Brand reel']);
  assert.deepEqual(XLSX.utils.sheet_to_json(mine.Sheets.Leave, { header: 1 }).slice(6), []);
  assert.equal((await download(`/calendar-marks/export?from=${from}&to=${to}&format=doc`, crm.token)).status, 400);
  const adm = await download(`/calendar-marks/export?from=${from}&to=${to}&types=leave&format=xlsx`, admin.token);
  assert.equal(XLSX.utils.sheet_to_json(XLSX.read(adm.bytes).Sheets.Leave, { header: 1 })[6][3], 'Casual — Wedding at home'); // management sees why
});

// ── 6. the export dialog's preview: how many rows each type would have (2026-12-24) ────────────────────────────────────────────────
await check('export count: the same rows as the file, per type; one artist; an artist counts only her own; bad dates refused', async () => {
  const all = await api('GET', `/calendar-marks/export/count?from=${from}&to=${to}&types=all`, crm.token);
  assert.equal(all.status, 200);
  assert.deepEqual(all.body.counts, { works: 1, trials: 1, shoots: 2, leave: 2 });
  assert.equal(all.body.total, 6);
  const leave = await api('GET', `/calendar-marks/export/count?from=${from}&to=${to}&types=leave`, crm.token);
  assert.deepEqual(leave.body.counts, { leave: 2 });
  const tara1 = await api('GET', `/calendar-marks/export/count?from=${from}&to=${to}&types=all&artist=${tara._id}`, crm.token);
  assert.equal(tara1.body.counts.works, 0);
  assert.equal(tara1.body.counts.shoots, 1);
  const mine = await api('GET', `/calendar-marks/export/count?from=${from}&to=${to}&types=all&artist=all`, other.token);
  assert.deepEqual([mine.body.counts.works, mine.body.counts.shoots, mine.body.counts.leave], [0, 1, 0]);
  assert.equal((await api('GET', `/calendar-marks/export/count?from=${to}&to=${from}`, crm.token)).status, 400);
});

server.close();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
