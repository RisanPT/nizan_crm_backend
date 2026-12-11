// End-to-end check of EMERGENCY LEAVE and LEAVE COVER (/api/leave/emergency, /api/leave-cover, and the leave approve / cancel hooks):
// an artist reports she can't come tomorrow → approved at once, blocked for new works, each of her works opens a cover case; the Artist
// Head / CRM see the list, the stand-ins ranked, and swap her for someone (only her line on that package changes — a booking from before
// per-package staff included); a clash asks "assign anyway?"; a planned leave opens cases when HR approves it and closes them when it is
// cancelled; a case closes itself when the artist is changed on the booking; with the allocation on, the slot rows follow.
// Against a THROWAWAY local MongoDB (127.0.0.1:27099; refuses anything else, drops its database first):
//   node tests/e2e/leave-cover.e2e.mjs
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
// NOTHING leaves this machine: every outbound key is blanked (the code loads the real .env, which never overrides a set variable)
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'META_APP_SECRET', 'META_SYSTEM_TOKEN', 'DROPBOX_ACCESS_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'ARTIST_ALLOCATION', 'ARTIST_ASSIGNMENT_GUARD', 'LEAVE_WEBHOOK_API_KEY']) {
  process.env[k] = '';
}
await mongoose.connect('mongodb://127.0.0.1:27099/leave_cover_e2e');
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
const Region = await imp('models/Region.js');
const District = await imp('models/District.js');
const Pincode = await imp('models/Pincode.js');
const GeoCache = await imp('models/GeoCache.js');
const Department = await imp('models/Department.js');
const LeaveRequest = await imp('models/LeaveRequest.js');
const CoverCase = await imp('models/CoverCase.js');
const Notification = await imp('models/Notification.js');
const ArtistAllocation = await imp('models/ArtistAllocation.js');
const LeaveType = await imp('models/LeaveType.js');
const Vehicle = await imp('models/Vehicle.js');
const { ensureDefaultRoles } = await mod('controllers/roleController.js');
const { sanitizeErrorResponses, errorHandler } = await mod('middleware/errorMiddleware.js');
const { _resetTeamCache } = await mod('services/artistTeams.js');
const { addDays, istDayKey } = await mod('utils/istDate.js');
await mod('utils/asyncErrors.js');
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
assert.equal(process.env.ORS_API_KEY, '', 'SAFETY: nothing re-loaded the real .env over the blanked keys');

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/bookings', await imp('routes/bookingRoutes.js'));
app.use('/api/allocation', await imp('routes/allocationRoutes.js'));
app.use('/api/artist-teams', await imp('routes/artistTeamRoutes.js'));
app.use('/api/leave', await imp('routes/leaveRoutes.js'));
app.use('/api/leave-cover', await imp('routes/leaveCoverRoutes.js'));
app.use('/api/performance', await imp('routes/performanceRoutes.js'));
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;
const api = async (method, path, who, body, headers = {}) => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(who ? { authorization: `Bearer ${who.token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = {};
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, body: json, text };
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── the world ────────────────────────────────────────────────────────────────
const region = await Region.create({ name: 'Kerala North' });
const kkd = await District.create({ name: 'Calicut', region: region._id });
const PIN = { calicut: '673001', feroke: '673631' };
await Pincode.create([{ code: PIN.calicut, district: kkd._id }, { code: PIN.feroke, district: kkd._id }]);
await GeoCache.create([
  { key: `pin:${PIN.calicut}`, status: 'ok', lat: 11.2588, lng: 75.7804 },
  { key: `pin:${PIN.feroke}`, status: 'ok', lat: 11.1786, lng: 75.8418 },
]);
await Department.create({ key: 'operations', name: 'Operations', weeklyOffs: [] }); // artists work every day (no weekly off makes a day count 0)

let n = 0;
const login = async (name, role, extra = {}) => {
  n += 1;
  const user = await User.create({ name, email: `c${n}@e2e.test`, password: 'secret123', role, ...extra });
  return { id: String(user._id), name, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const NAMES = ['Nihala', 'Irfana', 'Sandra', 'Fidha', 'Anagha', 'Nedha'];
const leads = [];
const assistants = [];
for (const [i, name] of NAMES.entries()) {
  leads.push(await Employee.create({ name, phone: `91000000${i}0`, artistRole: 'artist', status: 'active', type: 'in-house', specialization: 'Bridal' }));
  assistants.push(await Employee.create({ name: `${name}'s assistant`, phone: `91000000${i}1`, artistRole: 'assistant', status: 'active', type: 'in-house' }));
}
const loner = await Employee.create({ name: 'Zainaba', artistRole: 'artist', status: 'active', type: 'in-house' }); // in no team
const freelancer = await Employee.create({ name: 'Freelancer', artistRole: 'artist', status: 'active', isAssociate: true, type: 'outsource' });
const clerk = await Employee.create({ name: 'Office Clerk', artistRole: 'staff', status: 'active' });
const admin = await login('Admin', 'admin');
const hr = await login('Hasna', 'hr');
const crmHead = await login('Riya', 'crm_manager');
const crm = await login('Sana', 'crm');
const artistHead = await login('Shabna', 'artist_head');
const sales = await login('Sam', 'sales');
const ceo = await login('Chief', 'ceo');
const nihala = await login('Nihala', 'artist', { employeeId: leads[0]._id });
const fidha = await login('Fidha', 'artist', { employeeId: leads[3]._id });
const clerkUser = await login('Office Clerk', 'employee', { employeeId: clerk._id });

const TODAY = istDayKey(new Date());
const D1 = addDays(TODAY, 1); // tomorrow — the emergency
const D2 = addDays(TODAY, 2);
const D4 = addDays(TODAY, 4);
const at = (day, hhmm) => new Date(`${day}T${hhmm}:00+05:30`);
let seq = 0;
const makeBooking = (o = {}) => {
  seq += 1;
  const day = o.day ?? D1;
  return Booking.create({
    bookingNumber: o.number ?? `BK-${5000 + seq}`,
    customerName: o.client ?? `Client ${seq}`,
    phone: `98100000${String(seq).padStart(2, '0')}`,
    email: `cl${seq}@e2e.test`,
    service: 'Bridal Makeup',
    totalPrice: 20000,
    status: o.status ?? 'confirmed',
    origin: 'staff',
    bookingDate: at(day, '00:00'),
    selectedDates: o.dates ?? [day],
    serviceStart: at(day, o.start ?? '09:00'),
    serviceEnd: at(day, o.end ?? '11:00'),
    pincode: o.pin ?? PIN.calicut,
    districtId: kkd._id,
    assignedStaff: o.staff ?? [],
    bookingItems: o.items,
  });
};
const person = (i, roleType = 'lead', list = leads) => ({ employeeId: list[i]._id, artistName: list[i].name, roleType });
const item = (o = {}) => ({ service: o.service ?? 'Bridal Makeup', selectedDates: o.dates ?? [D1], startTime: o.start ?? '09:00', endTime: o.end ?? '11:00', assignedStaff: o.staff ?? [] });

// the teams (Artist Management) — the allocation itself stays OFF: cover works without it
for (const [i] of NAMES.entries()) {
  const r = await api('POST', '/artist-teams', crmHead, { leadEmployeeId: String(leads[i]._id), assistantEmployeeIds: [String(assistants[i]._id)] });
  assert.equal(r.status, 201, r.text);
}
_resetTeamCache?.();

// Nihala's works: tomorrow morning as main artist, tomorrow evening as Irfana's assistant, a two-package booking kept the old way
// (staff on the booking), and one the day after (outside the leave). Sandra is busy tomorrow 9:30.
const bMorning = await makeBooking({ number: 'BK-M', client: 'Asha', items: [item({ staff: [person(0), person(0, 'assistant', assistants)] })] });
const bEvening = await makeBooking({ number: 'BK-E', client: 'Bincy', start: '16:00', end: '18:00', items: [item({ start: '16:00', end: '18:00', staff: [person(1), person(0, 'assistant')] })] });
const bLegacy = await makeBooking({ number: 'BK-L', client: 'Celin', dates: [D1, D2], staff: [person(0), person(5, 'assistant', assistants)], items: [{ service: 'Wedding', selectedDates: [D1], startTime: '12:00', endTime: '14:00' }, { service: 'Reception', selectedDates: [D2], startTime: '17:00', endTime: '19:00' }] });
const bLater = await makeBooking({ number: 'BK-LATER', day: D2, items: [item({ dates: [D2], staff: [person(0)] })] });
await makeBooking({ number: 'BK-S', start: '09:30', end: '10:30', items: [item({ start: '09:30', end: '10:30', staff: [person(2)] })] });
await makeBooking({ number: 'BK-X', status: 'cancelled', items: [item({ staff: [person(0)] })] });

console.log('\n— reporting an emergency leave —');
await check('only artists report one; a salesperson cannot report for her; the days are today or tomorrow', async () => {
  const office = await api('POST', '/leave/emergency/preview', clerkUser, { fromDate: D1 });
  assert.equal(office.status, 400);
  assert.match(office.body.message, /for artists/);
  assert.equal((await api('POST', '/leave/emergency/preview', sales, { employeeId: String(leads[0]._id), fromDate: D1 })).status, 403);
  const later = await api('POST', '/leave/emergency/preview', nihala, { fromDate: addDays(TODAY, 2) });
  assert.equal(later.status, 400);
  assert.match(later.body.message, /today or tomorrow/);
  const assoc = await api('POST', '/leave/emergency/preview', artistHead, { employeeId: String(freelancer._id), fromDate: D1 });
  assert.match(assoc.body.message, /associate/);
});
await check('the preview lists the works it takes her off: main artist, assistant, the old-style booking — not the day after, not a cancelled one', async () => {
  const r = await api('POST', '/leave/emergency/preview', nihala, { fromDate: D1, toDate: D1 });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.works.map((w) => [w.bookingNumber, w.label, w.role]), [['BK-M', 'Bridal Makeup', 'lead'], ['BK-L', 'Wedding', 'lead'], ['BK-E', 'Bridal Makeup', 'assistant']]);
  assert.equal(await LeaveRequest.countDocuments(), 0, 'nothing saved');
});
let cases;
await check('she reports it: approved at once (no approval chain), three cover cases, the Artist Head and HR told', async () => {
  assert.equal((await api('POST', '/leave/emergency', nihala, { fromDate: D1, reason: '' })).status, 400, 'a reason is needed');
  const r = await api('POST', '/leave/emergency', nihala, { fromDate: D1, toDate: D1, reason: 'Fever since last night' });
  assert.equal(r.status, 201, r.text);
  assert.match(r.body.message, /3 work\(s\) passed/);
  const lr = await LeaveRequest.findById(r.body.leave._id).lean();
  assert.deepEqual([lr.status, lr.emergency, lr.approvalId, lr.reportedByName, lr.days], ['approved', true, null, 'Nihala', 1]);
  cases = await CoverCase.find({}).sort({ bookingNumber: 1 }).lean();
  assert.deepEqual(cases.map((c) => [c.bookingNumber, c.role, c.status, c.firstDay, c.otherDays.length]), [['BK-E', 'assistant', 'open', D1, 0], ['BK-L', 'lead', 'open', D1, 0], ['BK-M', 'lead', 'open', D1, 0]]);
  const headNote = await Notification.findOne({ recipient: artistHead.id, type: 'cover_needed' }).lean();
  assert.match(headNote.title, /^Emergency leave — Nihala: 3 works need another artist$/);
  assert.ok(await Notification.findOne({ recipient: hr.id, type: 'emergency_leave' }).lean(), 'HR hears of it (the pay)');
  assert.ok(await Notification.findOne({ recipient: crm.id, type: 'cover_needed' }).lean(), 'CRM too');
});
await check('she is blocked for new works at once (Artist Management shows her team on leave); reporting again is an overlap', async () => {
  const t = await api('GET', `/artist-teams?day=${D1}`, crmHead);
  assert.equal(t.body.teams.find((x) => x.name === 'Team Nihala').load.status, 'on_leave');
  const again = await api('POST', '/leave/emergency', artistHead, { employeeId: String(leads[0]._id), fromDate: D1, reason: 'Fever' });
  assert.equal(again.status, 409);
  assert.match(again.body.message, /Nihala already has a approved leave|already has an? approved leave/);
});

console.log('\n— the cover list —');
await check('the Artist Head, CRM and the CEO see it (urgent: tomorrow); a salesperson does not', async () => {
  const r = await api('GET', '/leave-cover', artistHead);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.counts, r.body.canAssign, r.body.cases.map((c) => c.bookingNumber)], [{ open: 3, urgent: 3 }, true, ['BK-M', 'BK-L', 'BK-E']]);
  assert.equal(r.body.cases[0].urgent, true);
  assert.equal((await api('GET', '/leave-cover', sales)).status, 403);
  const c = await api('GET', '/leave-cover', ceo);
  assert.deepEqual([c.status, c.body.canAssign], [200, false]);
  assert.deepEqual((await api('GET', '/leave-cover/summary', crm)).body, { open: 3, urgent: 3, firstDay: D1 });
});
const caseOf = (num) => cases.find((c) => c.bookingNumber === num);
await check('a main artist\'s work: the teams ranked (hers left out, Sandra clashing) and every other artist (associates last)', async () => {
  const r = await api('GET', `/leave-cover/${caseOf('BK-M')._id}/candidates`, crm);
  assert.equal(r.status, 200, r.text);
  assert.ok(!r.body.teams.some((t) => t.name === 'Nihala'));
  const sandra = r.body.teams.find((t) => t.name === 'Sandra');
  assert.deepEqual([sandra.tier, sandra.reason], ['blocked', 'Already on #BK-S 9:30 AM–10:30 AM']);
  assert.ok(r.body.teams.find((t) => t.recommended && t.tier !== 'blocked'));
  assert.deepEqual(r.body.people.map((p) => [p.name, p.status]), [['Zainaba', 'free'], ['Freelancer', 'free']], 'team leads are in the teams list; assistants can\'t lead');
  assert.deepEqual(r.body.work.staff.map((s) => [s.name, s.roleType]), [['Nihala', 'lead'], ["Nihala's assistant", 'assistant']]);
});
await check('a clash asks "assign anyway?"; the CEO cannot assign; a stand-in who is not an artist cannot lead', async () => {
  const id = caseOf('BK-M')._id;
  const clash = await api('POST', `/leave-cover/${id}/assign`, crm, { employeeId: String(leads[2]._id) });
  assert.deepEqual([clash.status, clash.body.code], [409, 'ARTIST_CONFLICT']);
  assert.match(clash.body.problems[0], /Sandra: Already on #BK-S/);
  assert.equal((await api('POST', `/leave-cover/${id}/assign`, ceo, { employeeId: String(leads[3]._id) })).status, 403);
  const asst = await api('POST', `/leave-cover/${id}/assign`, crm, { employeeId: String(assistants[3]._id) });
  assert.match(asst.body.message, /not an artist/);
});
await check('CRM puts Fidha on it: only Nihala\'s line changes (her assistant stays), the case is covered, Fidha and Nihala are told', async () => {
  const r = await api('POST', `/leave-cover/${caseOf('BK-M')._id}/assign`, crm, { employeeId: String(leads[3]._id) });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.case.status, r.body.case.coverName, r.body.case.decidedByName], ['covered', 'Fidha', 'Sana']);
  const b = await Booking.findById(bMorning._id).lean();
  assert.deepEqual(b.bookingItems[0].assignedStaff.map((s) => [s.artistName, s.roleType]), [['Fidha', 'lead'], ["Nihala's assistant", 'assistant']]);
  assert.deepEqual(b.assignedStaff.map((s) => s.artistName), ['Fidha', "Nihala's assistant"]);
  const toFidha = await Notification.findOne({ recipient: fidha.id, type: 'artist_assigned' }).lean();
  assert.match(toFidha.body, /#BK-M Asha .* covering for Nihala \(on leave\)/);
  assert.ok(await Notification.findOne({ recipient: nihala.id, type: 'artist_unassigned', title: 'Your work is covered' }).lean());
  assert.equal((await api('POST', `/leave-cover/${caseOf('BK-M')._id}/assign`, crm, { employeeId: String(loner._id) })).body.code, 'COVER_CLOSED', 'covered once');
});
await check('an assistant\'s work: artists and assistants offered; Anagha\'s assistant takes Nihala\'s place, Irfana stays main artist', async () => {
  const id = caseOf('BK-E')._id;
  const c = await api('GET', `/leave-cover/${id}/candidates`, artistHead);
  assert.deepEqual(c.body.teams, []);
  assert.ok(c.body.people.some((p) => p.name === "Anagha's assistant" && p.status === 'free'));
  assert.ok(!c.body.people.some((p) => p.name === 'Irfana'), 'already on the work');
  const r = await api('POST', `/leave-cover/${id}/assign`, artistHead, { employeeId: String(assistants[4]._id) });
  assert.equal(r.status, 200, r.text);
  const b = await Booking.findById(bEvening._id).lean();
  assert.deepEqual(b.bookingItems[0].assignedStaff.map((s) => [s.artistName, s.roleType]), [['Irfana', 'lead'], ["Anagha's assistant", 'assistant']]);
});
await check('a booking kept the old way (team on the booking): the covered package gets Zainaba, the other package keeps Nihala', async () => {
  const r = await api('POST', `/leave-cover/${caseOf('BK-L')._id}/assign`, crm, { employeeId: String(loner._id) });
  assert.equal(r.status, 200, r.text);
  const b = await Booking.findById(bLegacy._id).lean();
  assert.deepEqual(b.bookingItems.map((i) => i.assignedStaff.map((s) => `${s.artistName}/${s.roleType}`)), [['Zainaba/lead', "Nedha's assistant/assistant"], ['Nihala/lead', "Nedha's assistant/assistant"]]);
  assert.deepEqual(b.assignedStaff.map((s) => s.artistName), ['Zainaba', "Nedha's assistant", 'Nihala']);
  const later = await Booking.findById(bLater._id).lean();
  assert.equal(later.bookingItems[0].assignedStaff[0].artistName, 'Nihala', 'the work after her leave is untouched');
});
await check('the list is empty now; the done list shows the three covered; Nihala\'s My Works banner counts them', async () => {
  const open = await api('GET', '/leave-cover', crm);
  assert.deepEqual(open.body.counts, { open: 0, urgent: 0 });
  const done = await api('GET', '/leave-cover?status=done', crm);
  assert.deepEqual(done.body.cases.map((c) => c.outcome).sort(), ['covered', 'covered', 'covered']);
  const mine = await api('GET', '/leave-cover/mine', nihala);
  assert.deepEqual(mine.body.leaves.map((l) => [l.fromDay, l.open, l.covered]), [[D1, 0, 3]]);
});

console.log('\n— planned leave —');
let planned;
let irfanaCase;
await check('a planned leave opens its cases when HR approves it (not before)', async () => {
  await makeBooking({ number: 'BK-P', day: D4, items: [item({ dates: [D4], staff: [person(1)] })] });
  const a = await api('POST', '/leave/apply', hr, { employeeId: String(leads[1]._id), fromDate: D4, toDate: D4, reason: 'Family function' });
  assert.equal(a.status, 201, a.text);
  planned = a.body;
  assert.equal(await CoverCase.countDocuments({ employeeId: leads[1]._id }), 0, 'pending: nothing yet');
  const d = await api('POST', `/leave/${planned._id}/decide`, admin, { status: 'approved' });
  assert.equal(d.status, 200, d.text);
  irfanaCase = await CoverCase.findOne({ employeeId: leads[1]._id }).lean();
  assert.deepEqual([irfanaCase.bookingNumber, irfanaCase.emergency, irfanaCase.status], ['BK-P', false, 'open']);
  const note = await Notification.findOne({ recipient: artistHead.id, type: 'cover_needed', title: /^Leave — Irfana/ }).lean();
  assert.ok(note);
});
await check('cancelling the leave closes its open cases', async () => {
  const c = await api('POST', `/leave/${planned._id}/cancel`, hr, { reason: 'Plans changed' });
  assert.equal(c.status, 200, c.text);
  const k = await CoverCase.findById(irfanaCase._id).lean();
  assert.deepEqual([k.status, k.outcome], ['closed', 'leave_cancelled']);
});
await check('a case closes by itself when someone changes the artist on the booking; "handled" needs a note', async () => {
  const bQ = await makeBooking({ number: 'BK-Q', day: D4, start: '15:00', end: '17:00', items: [item({ dates: [D4], start: '15:00', end: '17:00', staff: [person(2)] }), item({ service: 'Engagement', dates: [D4], start: '10:00', end: '11:00', staff: [person(2)] })] });
  const a = await api('POST', '/leave/apply', hr, { employeeId: String(leads[2]._id), fromDate: D4, toDate: D4, reason: 'Exam' });
  await api('POST', `/leave/${a.body._id}/decide`, admin, { status: 'approved' });
  const [first, second] = await CoverCase.find({ bookingId: bQ._id }).sort({ unitKey: 1 }).lean();
  // Manage Booking puts Nedha on the first package
  await Booking.updateOne({ _id: bQ._id }, { $set: { 'bookingItems.0.assignedStaff': [{ ...person(5), role: 'Lead Artist' }] } });
  const r = await api('GET', '/leave-cover', crm);
  assert.ok(!r.body.cases.some((c) => c.id === String(first._id)));
  const k = await CoverCase.findById(first._id).lean();
  assert.deepEqual([k.status, k.outcome, k.coverName], ['covered', 'changed_on_booking', 'Nedha']);
  assert.equal((await api('POST', `/leave-cover/${second._id}/close`, crm, { note: '' })).status, 400);
  const closed = await api('POST', `/leave-cover/${second._id}/close`, crm, { note: 'Client moved the engagement to next week' });
  assert.deepEqual([closed.status, closed.body.case.outcome], [200, 'handled']);
});

console.log('\n— with the allocation on —');
await check('a new booking given to a team by the allocation: covering moves the slot to the new team', async () => {
  await sleep(1100);
  const on = await api('PUT', '/allocation/settings', admin, { mode: 'suggest' });
  assert.equal(on.body.mode, 'suggest', on.text);
  await sleep(1100);
  const bN = await makeBooking({ number: 'BK-N', day: D1, start: '17:00', end: '19:00', items: [item({ start: '17:00', end: '19:00' })] });
  const teams = (await api('GET', `/artist-teams?day=${D1}`, crm)).body.teams;
  const anagha = teams.find((t) => t.name === 'Team Anagha');
  const c = await api('POST', '/allocation/confirm', crm, { bookingId: String(bN._id), picks: [{ unitKey: 'i:0', teamId: anagha.id }] });
  assert.equal(c.status, 200, c.text);
  // Anagha calls in; the Artist Head reports it for her
  const e = await api('POST', '/leave/emergency', artistHead, { employeeId: String(leads[4]._id), fromDate: D1, reason: 'Accident on the way' });
  assert.equal(e.status, 201, e.text);
  const kase = await CoverCase.findOne({ bookingId: bN._id }).lean();
  assert.equal(kase.openedByName, 'Shabna');
  const nedha = teams.find((t) => t.name === 'Team Nedha');
  const r = await api('POST', `/leave-cover/${kase._id}/assign`, artistHead, { employeeId: String(leads[5]._id) });
  assert.equal(r.status, 200, r.text);
  const rows = await ArtistAllocation.find({ bookingId: bN._id, kind: 'allocation' }).lean();
  const live = rows.filter((x) => x.active);
  assert.deepEqual([live.length, String(live[0].teamId), live[0].source], [1, nedha.id, 'cover']);
  assert.equal(rows.find((x) => !x.active).releasedReason, 'lead_changed');
});

console.log('\n— Phase 2: fleet, telling the client —');
const cl = await LeaveType.create({ name: 'Casual Leave', code: 'CL', annualQuota: 2, paid: true, order: 1 });
// (joined years ago: a new joiner has accrued almost no Casual Leave yet)
const hibaEmp = await Employee.create({ name: 'Hiba', phone: '9100000077', artistRole: 'artist', status: 'active', type: 'in-house', dateOfJoining: new Date('2020-01-01') });
const hiba = await login('Hiba', 'artist', { employeeId: hibaEmp._id });
const fleetBoss = await login('Faisal', 'fleet_manager');
const rafeek = await Employee.create({ name: 'Rafeek', artistRole: 'driver', status: 'active' });
const innova = await Vehicle.create({ name: 'Innova', registrationNumber: 'KL 11 AB 1234' });
const D3 = addDays(TODAY, 3);
const bFleet = await makeBooking({ number: 'BK-F', client: 'Farsana', start: '07:00', end: '08:30', items: [item({ start: '07:00', end: '08:30', staff: [{ employeeId: hibaEmp._id, artistName: 'Hiba', roleType: 'lead' }, { employeeId: rafeek._id, artistName: 'Rafeek', roleType: 'driver' }] })] });
await Booking.updateOne({ _id: bFleet._id }, { $set: { vehicleId: innova._id } });
let fleetCase;
await check('Hiba (driver + vehicle on her work) reports 3 days: the case keeps the client phone and the trip; fleet is told', async () => {
  const r = await api('POST', '/leave/emergency', hiba, { fromDate: D1, toDate: D3, reason: 'Mother in hospital' });
  assert.equal(r.status, 201, r.text);
  const lr = await LeaveRequest.findById(r.body.leave._id).lean();
  assert.deepEqual([lr.days, lr.leaveTypeName, lr.payReview?.status], [3, 'Casual Leave', 'pending']);
  fleetCase = await CoverCase.findOne({ bookingId: bFleet._id }).lean();
  assert.deepEqual([fleetCase.clientPhone, fleetCase.fleet.involved, fleetCase.fleet.driverName, fleetCase.fleet.vehicle], [bFleet.phone, true, 'Rafeek', 'KL 11 AB 1234 · Innova']);
  const note = await Notification.findOne({ recipient: fleetBoss.id, type: 'fleet_recheck' }).lean();
  assert.match(note.title, /^Hiba is on leave — 1 trip may change$/);
});
await check('fleet list: the fleet manager sees it waiting; a salesperson cannot; "checked" needs the new artist first', async () => {
  const r = await api('GET', '/leave-cover/fleet', fleetBoss);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.counts, r.body.cases.map((c) => c.bookingNumber)], [{ toCheck: 0, waiting: 1 }, ['BK-F']]);
  assert.equal((await api('GET', '/leave-cover/fleet', sales)).status, 403);
  assert.equal((await api('POST', `/leave-cover/${fleetCase._id}/fleet-checked`, fleetBoss)).status, 400);
  assert.equal((await api('POST', `/leave-cover/${fleetCase._id}/client-told`, crm)).status, 400, 'nothing to tell the client yet');
});
await check('covered: fleet hears "pickup changed" and has it to re-check; CRM marks the client told; fleet marks it checked', async () => {
  const a = await api('POST', `/leave-cover/${fleetCase._id}/assign`, crm, { employeeId: String(freelancer._id) });
  assert.equal(a.status, 200, a.text);
  assert.ok(a.body.case.fleet.changedAt);
  const note = await Notification.findOne({ recipient: fleetBoss.id, type: 'fleet_recheck', title: /^Pickup changed: #BK-F Farsana/ }).lean();
  assert.match(note.body, /Freelancer replaces Hiba on .*\(Rafeek · KL 11 AB 1234 · Innova\)/);
  assert.deepEqual((await api('GET', '/leave-cover/fleet', fleetBoss)).body.counts, { toCheck: 1, waiting: 0 });
  assert.equal((await api('POST', `/leave-cover/${fleetCase._id}/client-told`, sales)).status, 403);
  const t = await api('POST', `/leave-cover/${fleetCase._id}/client-told`, crm);
  assert.deepEqual([t.status, t.body.case.clientToldByName, !!t.body.case.clientToldAt], [200, 'Sana', true]);
  assert.equal((await api('POST', `/leave-cover/${fleetCase._id}/fleet-checked`, crm)).status, 403, 'fleet only');
  const k = await api('POST', `/leave-cover/${fleetCase._id}/fleet-checked`, fleetBoss);
  assert.deepEqual([k.status, k.body.case.fleet.checkedByName], [200, 'Faisal']);
  assert.deepEqual((await api('GET', '/leave-cover/fleet', fleetBoss)).body, { cases: [], counts: { toCheck: 0, waiting: 0 } });
});

console.log('\n— Phase 2: HR pay review —');
const hibaLeave = () => LeaveRequest.findOne({ employeeId: hibaEmp._id, splitOf: null }).lean();
const sameYear = D1.slice(0, 4) === D3.slice(0, 4);
await check('HR sees the emergency leaves to review (with their works); CRM cannot', async () => {
  const r = await api('GET', '/leave/pay-reviews', hr);
  assert.equal(r.status, 200, r.text);
  const h = r.body.leaves.find((l) => l.employeeName === 'Hiba');
  assert.deepEqual([h.fromDay, h.toDay, h.days, h.works, h.covered, h.payReview.status], [D1, D3, 3, 1, 1, 'pending']);
  assert.equal(r.body.counts.pending, r.body.leaves.length);
  assert.ok(r.body.counts.pending >= 3, 'Nihala, Anagha, Hiba');
  assert.equal((await api('GET', '/leave/pay-reviews', crm)).status, 403);
});
await check('the options: Casual Leave pays 2 of her 3 days (her own days given back first); loss of pay needs an unpaid type', async () => {
  const id = (await hibaLeave())._id;
  const o = await api('GET', `/leave/${id}/pay-options`, hr);
  assert.equal(o.status, 200, o.text);
  assert.deepEqual(o.body.workingDays, [D1, D2, D3]);
  assert.equal(o.body.unpaidType, null);
  const c = o.body.types.find((t) => t.name === 'Casual Leave');
  if (sameYear) assert.deepEqual([c.available, c.paidDays, c.lopDays, c.unlimited], [2, 2, 1, false]);
  const lop = await api('POST', `/leave/${id}/pay-review`, hr, { mode: 'lop' });
  assert.equal(lop.status, 400);
  assert.match(lop.body.message, /no unpaid \(LWP\) leave type/);
});
const lwp = await LeaveType.create({ name: 'Loss of Pay', code: 'LWP', annualQuota: 0, paid: false, order: 2 });
await check('from her Casual Leave: split — 2 days paid stay on the leave, 1 day loss of pay is a second leave; she is told', async () => {
  if (!sameYear) return console.log('      (skipped: the leave crosses the year end)');
  const lr = await hibaLeave();
  const r = await api('POST', `/leave/${lr._id}/pay-review`, hr, { mode: 'balance', leaveTypeId: String(cl._id), note: 'Balance first' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.message, `Hiba's emergency leave (${Number(D1.slice(8))} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(D1.slice(5, 7)) - 1]} – ${Number(D3.slice(8))} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(D3.slice(5, 7)) - 1]}): 2 days Casual Leave, 1 day loss of pay (her Casual Leave balance covers 2 days).`);
  const p = await hibaLeave();
  assert.deepEqual([istDayKey(p.toDate), p.days, p.leaveTypeName, p.payReview.status, p.payReview.paidDays, p.payReview.lopDays, p.payReview.originalDays, istDayKey(p.payReview.originalToDate)], [D2, 2, 'Casual Leave', 'done', 2, 1, 3, D3]);
  const child = await LeaveRequest.findOne({ splitOf: p._id }).lean();
  assert.deepEqual([istDayKey(child.fromDate), istDayKey(child.toDate), child.days, child.leaveTypeName, child.status, child.emergency], [D3, D3, 1, 'Loss of Pay', 'approved', true]);
  assert.equal(String(p.payReview.splitLeaveId), String(child._id));
  assert.ok(await Notification.findOne({ recipient: hiba.id, type: 'leave_pay_reviewed' }).lean());
  // the cover side doesn't move: her My Works still shows the whole leave; the case is the same one
  const mine = await api('GET', '/leave-cover/mine', hiba);
  assert.deepEqual(mine.body.leaves.map((l) => [l.fromDay, l.toDay]), [[D1, D3]]);
  assert.equal(await CoverCase.countDocuments({ leaveId: p._id }), 1);
  // HR's list: no longer pending; the split part is never listed on its own
  const list = await api('GET', '/leave/pay-reviews', hr);
  assert.ok(!list.body.leaves.some((l) => l.employeeName === 'Hiba'));
  const done = await api('GET', '/leave/pay-reviews?status=done', hr);
  assert.deepEqual(done.body.leaves.filter((l) => l.employeeName === 'Hiba').map((l) => [l.toDay, l.days, l.payReview.paidDays, l.payReview.lopDays]), [[D3, 3, 2, 1]]);
});
await check('the payroll feed reads it as 2 paid + 1 unpaid day', async () => {
  if (!sameYear) return;
  const months = [...new Set([D1, D3].map((d) => d.slice(0, 7)))];
  let paid = 0;
  let unpaid = 0;
  for (const m of months) {
    const f = await api('GET', `/leave/payroll-feed?month=${Number(m.slice(5))}&year=${m.slice(0, 4)}`, hr);
    assert.equal(f.status, 200, f.text);
    const row = f.body.find((x) => String(x.employeeId) === String(hibaEmp._id));
    paid += row?.paidDays ?? 0;
    unpaid += row?.unpaidDays ?? 0;
  }
  assert.deepEqual([paid, unpaid], [2, 1]);
});
await check('the split part cannot be cancelled or reviewed on its own; an ordinary leave has no pay review', async () => {
  if (!sameYear) return;
  const child = await LeaveRequest.findOne({ splitOf: { $ne: null } }).lean();
  const c = await api('POST', `/leave/${child._id}/cancel`, hr, { reason: 'x' });
  assert.equal(c.status, 400);
  assert.match(c.body.message, /loss-of-pay part of an emergency leave/);
  assert.match((await api('GET', `/leave/${child._id}/pay-options`, hr)).body.message, /loss-of-pay part/);
  assert.match((await api('GET', `/leave/${planned._id}/pay-options`, hr)).body.message, /Only an emergency leave|cancelled/);
  assert.equal((await api('POST', `/leave/${(await hibaLeave())._id}/pay-review`, crm, { mode: 'lop' })).status, 403);
});
await check('reviewed again as all loss of pay: the split part goes, the whole leave is unpaid; and back again', async () => {
  const lr = await hibaLeave();
  const r = await api('POST', `/leave/${lr._id}/pay-review`, hr, { mode: 'lop', note: 'No balance to use' });
  assert.equal(r.status, 200, r.text);
  const p = await hibaLeave();
  assert.deepEqual([istDayKey(p.toDate), p.days, p.leaveTypeName, p.payReview.paidDays, p.payReview.lopDays, p.payReview.originalToDate, p.payReview.splitLeaveId], [D3, 3, 'Loss of Pay', 0, 3, null, null]);
  assert.equal(await LeaveRequest.countDocuments({ splitOf: p._id }), 0);
  const again = await api('POST', `/leave/${p._id}/pay-review`, hr, { mode: 'balance', leaveTypeId: String(cl._id) });
  assert.equal(again.status, 200, again.text);
  if (sameYear) assert.equal(await LeaveRequest.countDocuments({ splitOf: p._id }), 1);
  assert.equal((await api('POST', `/leave/${p._id}/pay-review`, hr, { mode: 'balance', leaveTypeId: String(lwp._id) })).status, 400, 'balance needs a paid type');
});

console.log('\n— Phase 2: the report and the evaluation hint —');
await check('the report per artist: leaves, days, loss of pay, works and how they went, client told', async () => {
  const r = await api('GET', `/leave-cover/report?from=${TODAY}&to=${D4}`, hr);
  assert.equal(r.status, 200, r.text);
  const h = r.body.artists.find((a) => a.name === 'Hiba');
  assert.deepEqual([h.leaves, h.days, h.works, h.covered, h.clientTold, h.payPending], [1, 3, 1, 1, 1, 0]);
  if (sameYear) assert.equal(h.lopDays, 1);
  const n = r.body.artists.find((a) => a.name === 'Nihala');
  assert.deepEqual([n.leaves, n.works, n.covered, n.payPending], [1, 3, 3, 1]);
  assert.ok(r.body.artists.find((a) => a.name === 'Anagha'));
  assert.ok(!r.body.artists.find((a) => a.name === 'Irfana'), 'a planned leave is not an emergency');
  assert.equal(r.body.totals.leaves, 3);
  assert.equal((await api('GET', `/leave-cover/report?from=${TODAY}&to=${D4}`, artistHead)).status, 200);
  assert.equal((await api('GET', `/leave-cover/report?from=${TODAY}&to=${D4}`, sales)).status, 403);
  assert.equal((await api('GET', `/leave-cover/report?from=${D4}&to=${TODAY}`, hr)).status, 400);
});
await check('the 5-Pillar hint: her emergency leaves that month for whoever evaluates her', async () => {
  const [y, m] = D1.split('-').map(Number);
  const r = await api('GET', `/performance/emergency-hint?employeeId=${hibaEmp._id}&month=${m}&year=${y}`, hr);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.leaves, r.body.days, r.body.works, r.body.covered], [1, 3, 1, 1]);
  const none = await api('GET', `/performance/emergency-hint?employeeId=${leads[2]._id}&month=${m}&year=${y}`, hr);
  assert.deepEqual([none.body.leaves, none.body.works], [0, 0]);
  assert.equal((await api('GET', `/performance/emergency-hint?employeeId=${hibaEmp._id}&month=${m}&year=${y}`, sales)).status, 403);
  assert.equal((await api('GET', `/performance/emergency-hint?employeeId=${hibaEmp._id}&month=13&year=${y}`, hr)).status, 400);
});
await check('cancelling the emergency leave cancels its loss-of-pay part too', async () => {
  const p = await hibaLeave();
  const c = await api('POST', `/leave/${p._id}/cancel`, hr, { reason: 'She came in after all' });
  assert.equal(c.status, 200, c.text);
  if (sameYear) assert.deepEqual((await LeaveRequest.find({ splitOf: p._id }).lean()).map((x) => x.status), ['cancelled']);
});

console.log(`\n${pass} passed, ${failures.length} failed`);
server.close();
await mongoose.disconnect();
if (failures.length) {
  console.log(failures.map((f) => `  ✖ ${f}`).join('\n'));
  process.exit(1);
}
