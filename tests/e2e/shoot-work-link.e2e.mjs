// E2E — ONE SHOOT, RUN FROM MARKETING (2026-12-17), on the LOCAL throwaway MongoDB only (127.0.0.1:27099); every outbound key blanked and
// checked before anything runs.
//   • A Marketing shoot is made in the Shoot Planner: its Makeup part makes its makeup booking (₹0, "SH-0042 · Title", the packages'
//     district price as the value given, the shoot's day, place and makeup time) for the Artist Head to staff. Add Booking cannot make
//     one, and no work becomes one.
//   • The shoot leads: moved, re-timed, re-placed or its packages changed → the booking follows (its artists kept); Manage Booking keeps
//     those, the type and cancelling locked (artists, vehicle, notes are its own). The booking's artists are the shoot's makeup crew.
//   • Makeup off / shoot cancelled / shoot deleted → the booking is cancelled (artists freed); cancelled elsewhere → Makeup is off;
//     the booking completed → production ticked; on the calendar once — as the SHOOT, carrying its makeup (time, packages, artists, its
//     booking for the Artist Head), not as a work of its own; its cost on the shoot and in Shoot Reports.
//   • An influencer collaboration (a booking sales make) links to a plan only when one is picked or made, and the plan follows it.
//   node tests/e2e/shoot-work-link.e2e.mjs
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
process.env.MARKETING_TEAM_FROM_HR = 'off';
const SECRET_KEYS = ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'META_APP_SECRET', 'META_SYSTEM_TOKEN', 'META_ACCESS_TOKEN', 'DROPBOX_ACCESS_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'ARTIST_ALLOCATION', 'ARTIST_ASSIGNMENT_GUARD', 'ARTIST_AUTO_ALLOCATE', 'PORTFOLIO_AUTOMATION'];
for (const k of SECRET_KEYS) process.env[k] = '';
const assertNoSecrets = (where) => {
  for (const k of SECRET_KEYS) assert.equal(process.env[k], '', `SAFETY (${where}): ${k} was loaded from somewhere — stopping before any call`);
};
await mongoose.connect('mongodb://127.0.0.1:27099/shoot_work_link_e2e');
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
const MarketingShoot = await imp('models/MarketingShoot.js');
const Notification = await imp('models/Notification.js');
const ArtistPayout = await imp('models/ArtistPayout.js');
const MarketingCelebrity = await imp('models/MarketingCelebrity.js');
const Region = await imp('models/Region.js');
const District = await imp('models/District.js');
const ServicePackage = await imp('models/Package.js');
const Role = await imp('models/Role.js');
const { MarketingTeamMember, MarketingRole, MarketingMemberRole } = await mod('models/MarketingEod.js');
const { ensureDefaultRoles } = await mod('controllers/roleController.js');
const { sanitizeErrorResponses, errorHandler } = await mod('middleware/errorMiddleware.js');
const { addDays, istDayKey } = await mod('utils/istDate.js');
const { invalidateSalesRules } = await mod('utils/salesRules.js');
const { calendarMarksRoutes } = await mod('routes/brideCalendarRoutes.js');
await mod('utils/asyncErrors.js');
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
assertNoSecrets('models');

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/bookings', await imp('routes/bookingRoutes.js'));
app.use('/api/marketing/portfolio', await imp('routes/marketingPortfolioRoutes.js'));
app.use('/api/calendar-marks', calendarMarksRoutes);
app.use(errorHandler);
assertNoSecrets('routes');
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;
const api = async (method, path, who, body) => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(who ? { authorization: `Bearer ${who.token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
};

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✔ ${name}`); } catch (e) { failures.push(name); console.log(`  ✖ ${name}\n      ${String(e.stack ?? e.message).split('\n').slice(0, 10).join('\n      ')}`); }
};

await Role.updateOne({ key: 'marketing_staff' }, { $setOnInsert: { key: 'marketing_staff', label: 'Marketing staff', permissions: ['marketing'] } }, { upsert: true });
const cdRole = await MarketingRole.create({ name: 'Creative Director' });
let n = 0;
const login = async (name, role, { extra = {}, cd = false } = {}) => {
  n += 1;
  const emp = await Employee.create({ name, department: 'Marketing' });
  const user = await User.create({ name, email: `u${n}@e2e.test`, password: 'secret123', role, employeeId: emp._id, ...extra });
  if (cd) {
    const m = await MarketingTeamMember.create({ userId: user._id, name, shortName: name, activeFrom: new Date('2026-01-01') });
    await MarketingMemberRole.create({ memberId: m._id, roleId: cdRole._id, fromMonth: '2026-01' });
  }
  return { id: String(user._id), name, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const admin = await login('Admin', 'admin');
const sales = await login('Safana', 'sales');
const boss = await login('Boss', 'marketing_admin');
const cd = await login('Celine', 'marketing_staff', { extra: { creativeDirector: true }, cd: true });
const head = await login('Hema', 'artist_head');
const risan = await Employee.create({ name: 'Risan', artistRole: 'artist', type: 'in-house', status: 'active' });
const anu = await Employee.create({ name: 'Anu', artistRole: 'assistant', type: 'in-house', status: 'active' });
invalidateSalesRules();

const TODAY = istDayKey(new Date());
const D = addDays(TODAY, 12);
const D2 = addDays(TODAY, 14);
const D3 = addDays(TODAY, 15);
let phone = 9897500000;
const work = (o = {}) => {
  const day = o.day ?? D;
  return {
    customerName: o.client ?? 'Studio shoot',
    phone: String(++phone),
    email: `c${phone}@client.test`,
    service: 'Airbrush',
    address: 'Studio 4, MG Road',
    totalPrice: 18000,
    bookingDate: day,
    selectedDates: [day],
    bookingItems: [{ service: 'Airbrush', selectedDates: [day], startTime: '10:00', endTime: '12:00', totalPrice: 18000 }],
    workType: 'marketing_shoot',
    ...(o.extra ?? {}),
  };
};
const shootOf = (id) => MarketingShoot.findById(id).lean();
const notes = (type, who) => Notification.find({ type, recipient: who.id }).sort({ createdAt: 1 }).lean();
const marksOn = async (day) => (await api('GET', `/calendar-marks?from=${day}&to=${day}`, admin)).body;

console.log('One Marketing shoot, run from the Shoot Planner — its makeup booking made and kept by it');
const kerala = await Region.create({ name: 'Kerala' });
const ekm = await District.create({ name: 'Ernakulam', region: kerala._id });
const airbrush = await ServicePackage.create({ name: 'Airbrush', price: 20000, districtPrices: [{ district: ekm._id, price: 18000 }] });
const hd = await ServicePackage.create({ name: 'HD Makeup', price: 12000 });
const shoot = (o = {}) => ({ title: 'Saree editorial', shootDate: D, startTime: '11:00', endTime: '17:00', brand: 'main', location: 'Studio 4, MG Road', ...o });
const makeup = (o = {}) => ({ needed: true, packageIds: [String(airbrush._id)], districtId: String(ekm._id), pincode: '682016', startTime: '09:00', ...o });
const ist = (d) => new Date(new Date(d).getTime() + 5.5 * 3600e3).toISOString().slice(11, 16);
const manage = async (b, patch, who = admin) => {
  const full = (await api('GET', `/bookings/${b}`, who)).body;
  return api('PUT', `/bookings/${b}`, who, { ...full, ...patch });
};

let s1;
let b1;
await check('New shoot with Makeup: the server books it — a ₹0 Marketing-shoot work "SH-#### · title", the district price as the value given, the shoot’s day, place and makeup time; the Artist Head and sales leads told', async () => {
  const r = await api('POST', '/marketing/portfolio/shoots', boss, shoot({ makeup: makeup() }));
  assert.equal(r.status, 201, r.text);
  s1 = await shootOf(r.body.id);
  assert.match(s1.code, /^SH-\d{4}$/);
  assert.ok(s1.bookingId, 'the shoot names its makeup booking');
  b1 = await Booking.findById(s1.bookingId).lean();
  assert.deepEqual([b1.workType, b1.totalPrice, b1.advanceAmount, b1.valueGiven, b1.status], ['marketing_shoot', 0, 0, 18000, 'confirmed']);
  assert.equal(b1.customerName, `${s1.code} · Saree editorial`);
  assert.equal(String(b1.shootId), String(s1._id));
  assert.deepEqual([b1.selectedDates, b1.address, b1.pincode, b1.district, b1.region, String(b1.districtId)], [[D], 'Studio 4, MG Road', '682016', 'Ernakulam', 'Kerala', String(ekm._id)]);
  assert.deepEqual([ist(b1.serviceStart), ist(b1.serviceEnd)], ['09:00', '11:00'], 'its makeup time (two hours when no end is given)');
  assert.deepEqual(b1.bookingItems.map((i) => [i.service, String(i.packageId), i.startTime, i.endTime, i.totalPrice, i.selectedDates.join()]), [['Airbrush', String(airbrush._id), '09:00', '11:00', 0, D]]);
  assert.equal(b1.phone, '', 'no client phone');
  assert.match(b1.bookingNumber, /\S/);
  // the Artist Head (and the sales leads — admins have their copy)
  for (const who of [head, admin]) {
    const note = (await notes('shoot_work', who)).find((x) => x.title === 'A Marketing shoot needs makeup artists');
    assert.ok(note, `${who.name} is told`);
    assert.equal(note.link, `/booking/manage/${b1._id}`);
  }
  assert.ok(s1.autoLog.some((l) => /^Makeup booked — work /.test(l.text)));
  assert.equal((s1.talent ?? []).some((l) => l.kind === 'bride'), false, 'a marketing shoot has no bride');
});

await check('Add Booking cannot make a Marketing shoot, and Manage Booking cannot turn a work into one', async () => {
  const r = await api('POST', '/bookings', admin, work());
  assert.equal(r.status, 400, r.text);
  assert.match(r.body.message, /made in Marketing → Shoot Planner/);
  const c = await api('POST', '/bookings', sales, work({ client: 'Meera', extra: { workType: 'client' } }));
  assert.equal(c.status, 201, c.text);
  const u = await manage(c.body._id, { workType: 'marketing_shoot' });
  assert.equal(u.status, 400, u.text);
  assert.equal((await Booking.findById(c.body._id).lean()).workType, 'client');
});

await check('the calendar shows it once — as its SHOOT ("SH-… · title"), carrying its makeup (time, packages, its booking, artists needed); the artists given are on it, for their own calendar too; the export lists it as the shoot', async () => {
  const lone = await api('POST', '/marketing/portfolio/shoots', boss, { title: 'Product stills', shootDate: D, brand: 'main' });
  assert.equal(lone.status, 201, lone.text);
  let marks = await marksOn(D);
  const mine = marks.shoots.find((x) => x.id === String(s1._id));
  assert.ok(mine, 'the Marketing shoot is on the calendar as a shoot');
  assert.equal(mine.title, `${s1.code} · Saree editorial`);
  assert.deepEqual(mine.makeup, { bookingId: String(b1._id), bookingNumber: b1.bookingNumber, time: '09:00 – 11:00', service: 'Airbrush', needsArtists: true });
  assert.ok(marks.shoots.some((x) => /Product stills$/.test(x.title) && x.makeup === null), 'a shoot with no makeup keeps its mark');
  // the Artist Head gives the makeup its artists: they are on the shoot (and on an artist's own calendar), the makeup no longer needs any
  await Booking.updateOne({ _id: b1._id }, { $set: { 'bookingItems.0.assignedStaff': [{ employeeId: risan._id, artistName: 'Risan', roleType: 'lead' }] } });
  marks = await marksOn(D);
  const now = marks.shoots.find((x) => x.id === String(s1._id));
  assert.equal(now.makeup.needsArtists, false);
  assert.ok(now.crew.some((c) => c.employeeId === String(risan._id) && c.role === 'Makeup artist'));
  const risanLogin = await User.create({ name: 'Risan', email: 'risan@e2e.test', password: 'secret123', role: 'artist', employeeId: risan._id });
  const asRisan = { token: jwt.sign({ id: String(risanLogin._id) }, process.env.JWT_SECRET) };
  const hers = (await api('GET', `/calendar-marks?from=${D}&to=${D}`, asRisan)).body;
  assert.deepEqual(hers.shoots.map((x) => x.id), [String(s1._id)], 'on her own calendar — she is on its makeup');
  const { calendarRows } = await mod('services/calendarExport.js');
  const rows = await calendarRows({ from: D, to: D, types: ['works', 'shoots'], user: { role: 'admin' } });
  assert.equal(rows.works.some((r) => r[2].includes(b1.bookingNumber)), false, 'its makeup is not also a work');
  assert.ok(rows.shoots.some((r) => r[2] === `${s1.code} · Saree editorial` && r[4].includes('Risan')));
  const worksOnly = await calendarRows({ from: D, to: D, types: ['works'], user: { role: 'admin' } });
  assert.ok(worksOnly.works.some((r) => r[2].includes(b1.bookingNumber)), 'works alone still list it');
  await Booking.updateOne({ _id: b1._id }, { $set: { 'bookingItems.0.assignedStaff': [] } });
});

await check("one shoot, one Dropbox folder: its makeup booking's footage and edits go in the SHOOT's folder — the one it saved, if renamed since", async () => {
  const { workFolderOf } = await mod('services/shootDropbox.js');
  const { footageFolderPath, monthFolderName: mon, dayFolderName: dmy } = await mod('utils/workFootage.js');
  const { shootFolderPath } = await mod('utils/shootFolder.js');
  const shoot = await shootOf(s1._id);
  const work = await Booking.findById(b1._id).select('bookingNumber customerName service workType shootId').lean();
  const own = shootFolderPath('/Team N Works', shoot);
  assert.equal(own, `/Team N Works/Shoots/${D.slice(0, 7)}/${D} · ${s1.code} · Saree editorial`);
  assert.deepEqual(await workFolderOf(work, D), { path: own, name: own.split('/').pop(), title: own.split('/').pop(), artist: '', employeeId: null });
  assert.equal((await workFolderOf(work, D, { id: '64b000000000000000000001', name: 'Anagha' })).path, own, 'every artist of it: the same shoot folder');
  assert.equal(footageFolderPath('/Team N Works', work, D), own, 'worked out from the booking alone: the same folder');
  await MarketingShoot.updateOne({ _id: s1._id }, { $set: { 'dropbox.path': '/Team N Works/Shoots/x/Old name' } });
  assert.equal((await workFolderOf(work, D)).path, '/Team N Works/Shoots/x/Old name', 'the folder the shoot made, even after a rename');
  await MarketingShoot.updateOne({ _id: s1._id }, { $unset: { 'dropbox.path': 1 } });
  // a client work: Artist → Month → Bride (2026-12-28) — the lead's folder is its main one; each artist has her own
  const lead = { employeeId: '64b000000000000000000001', artistName: 'Anagha', roleType: 'lead' };
  const asst = { employeeId: '64b000000000000000000002', artistName: 'Bisna', roleType: 'assistant' };
  const client = { bookingNumber: 'BK-1', customerName: 'Amina', service: 'Bridal', workType: 'client', selectedDates: [D], assignedStaff: [asst, lead] };
  assert.equal((await workFolderOf(client, D)).path, `/Team N Works/Anagha/${mon(D)}/Amina ${dmy(D)}/Raw`, 'a client work keeps its own');
  assert.equal((await workFolderOf(client, D, { id: asst.employeeId, name: 'Bisna K' })).path, `/Team N Works/Bisna/${mon(D)}/Amina ${dmy(D)}/Raw`, 'her name as the booking has it');
});

await check('Manage Booking: an unchanged save, artists and notes are fine; the day, time, place, packages, type and cancelling are the shoot’s (409)', async () => {
  const same = await manage(b1._id, {});
  assert.equal(same.status, 200, `an unchanged save: ${same.text}`);
  const notes2 = await manage(b1._id, { staffInstructions: 'Bring the airbrush kit' });
  assert.equal(notes2.status, 200, notes2.text);
  const full = (await api('GET', `/bookings/${b1._id}`, admin)).body;
  const tries = [
    [{ bookingDate: D3, selectedDates: [D3], bookingItems: full.bookingItems.map((i) => ({ ...i, selectedDates: [D3] })) }, /its day is changed in Marketing → Shoot Planner/],
    [{ bookingItems: full.bookingItems.map((i) => ({ ...i, startTime: '08:00' })) }, /its time is changed/],
    [{ address: 'Somewhere else' }, /its place is changed/],
    [{ status: 'cancelled' }, /its cancelling is changed/],
    [{ workType: 'client' }, /its work type is changed/],
  ];
  for (const [patch, msg] of tries) {
    const r = await api('PUT', `/bookings/${b1._id}`, admin, { ...full, ...patch });
    assert.equal(r.status, 409, r.text);
    assert.match(r.body.message, msg);
  }
  const b = await Booking.findById(b1._id).lean();
  assert.deepEqual([b.selectedDates, b.status, b.workType, b.address, b.staffInstructions], [[D], 'confirmed', 'marketing_shoot', 'Studio 4, MG Road', 'Bring the airbrush kit']);
});

await check("the booking's artists (given on any screen) are the shoot's makeup crew; the shoot shows its Makeup and is not locked to the booking", async () => {
  await api('PUT', `/marketing/portfolio/shoots/${s1._id}`, boss, { crew: [{ name: 'Camera person', role: 'DOP' }] });
  await Booking.updateOne({ _id: b1._id }, { $set: { 'bookingItems.0.assignedStaff': [{ employeeId: risan._id, artistName: 'Risan', roleType: 'lead' }, { employeeId: anu._id, artistName: 'Anu', roleType: 'assistant' }] } });
  const r = await api('GET', `/marketing/portfolio/shoots/${s1._id}`, boss);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.crew.map((c) => [c.name, c.role, c.fromWork]), [
    ['Camera person', 'DOP', false],
    ['Risan', 'Makeup Artist', true],
    ['Anu', 'Makeup Assistant', true],
  ]);
  assert.deepEqual([r.body.booking.workType, r.body.booking.followsWork, r.body.booking.bookingNumber], ['marketing_shoot', false, b1.bookingNumber]);
  assert.deepEqual(r.body.makeup, {
    needed: true,
    packageIds: [String(airbrush._id)],
    packages: [{ id: String(airbrush._id), name: 'Airbrush' }],
    districtId: String(ekm._id),
    districtName: 'Ernakulam',
    pincode: '682016',
    startTime: '09:00',
    endTime: '',
    bookedStart: '09:00',
    bookedEnd: '11:00',
  });
  assert.equal(r.body.makeupNeeded, true);
});

await check('the shoot moved, re-timed and re-placed → the booking follows (its artists kept), the booking team told; the shoot is never locked to it', async () => {
  const r = await api('PUT', `/marketing/portfolio/shoots/${s1._id}`, boss, { shootDate: D3, location: 'Beach, Fort Kochi', makeup: makeup({ startTime: '07:30', endTime: '10:00' }) });
  assert.equal(r.status, 200, r.text);
  const b = await Booking.findById(b1._id).lean();
  assert.deepEqual([b.selectedDates, b.address, ist(b.serviceStart), ist(b.serviceEnd)], [[D3], 'Beach, Fort Kochi', '07:30', '10:00']);
  assert.deepEqual(b.bookingItems.map((i) => [i.selectedDates.join(), i.startTime, i.endTime, i.assignedStaff.map((x) => x.artistName).join()]), [[D3, '07:30', '10:00', 'Risan,Anu']]);
  const s = await shootOf(s1._id);
  assert.deepEqual([s.shootDate, s.location, s.rescheduleCount], [D3, 'Beach, Fort Kochi', 1]);
  assert.ok((await notes('shoot_work', head)).some((x) => x.title === "A Marketing shoot's makeup changed" && /moved to/.test(x.body)));
  // the crew sent back as the app does (no flag) keeps the booking's artists as the booking's
  const g = await api('GET', `/marketing/portfolio/shoots/${s1._id}`, boss);
  const back = await api('PUT', `/marketing/portfolio/shoots/${s1._id}`, boss, { crew: g.body.crew.map(({ name, role, employeeId, memberId }) => ({ name, role, employeeId, memberId })) });
  assert.equal(back.status, 200, back.text);
  assert.deepEqual((await shootOf(s1._id)).crew.map((c) => [c.name, !!c.fromWork]), [['Camera person', false], ['Risan', true], ['Anu', true]]);
  // the "covers work" field cannot take its own makeup booking away
  const keep = await api('PUT', `/marketing/portfolio/shoots/${s1._id}`, boss, { bookingId: null, title: 'Saree editorial II' });
  assert.equal(keep.status, 200, keep.text);
  assert.equal(String((await shootOf(s1._id)).bookingId), String(b1._id));
  assert.equal((await Booking.findById(b1._id).lean()).customerName, `${s1.code} · Saree editorial II`, 'renamed with the shoot');
});

await check('packages changed on the shoot → the booking’s packages and value follow; the package kept keeps its artists', async () => {
  const r = await api('PUT', `/marketing/portfolio/shoots/${s1._id}`, boss, { makeup: makeup({ startTime: '07:30', endTime: '10:00', packageIds: [String(airbrush._id), String(hd._id)] }) });
  assert.equal(r.status, 200, r.text);
  const b = await Booking.findById(b1._id).lean();
  assert.deepEqual(b.bookingItems.map((i) => [i.service, i.assignedStaff.length]), [['Airbrush', 2], ['HD Makeup', 0]]);
  assert.deepEqual([b.service, b.valueGiven, b.totalPrice], ['Airbrush + HD Makeup', 30000, 0]);
});

await check("the shoot shows its booking's cost (artists, freelancers — Work Profit) and value given; Shoot Reports count it once", async () => {
  await ArtistPayout.create({ employeeId: new mongoose.Types.ObjectId(), employeeName: 'Freelance MUA', bookingId: b1._id, amount: 3000, status: 'approved' });
  const r = await api('GET', `/marketing/portfolio/shoots/${s1._id}`, boss);
  assert.deepEqual(r.body.work, { bookingId: String(b1._id), bookingNumber: b1.bookingNumber, cost: 3000, valueGiven: 30000 });
  const rep = await api('GET', `/marketing/portfolio/reports?from=${D3}&to=${D3}`, boss);
  assert.equal(rep.status, 200, rep.text);
  assert.equal(rep.body.results.cost, 3000, 'the shoot has no cost of its own: its booking’s');
  // Revenue & ROI: the same — under Shoots, not a free work of its own (no count, no value given)
  const { marketingRevenue } = await mod('services/marketingRevenue.js');
  const roi = await marketingRevenue({ from: D3, to: D3, brand: 'all' });
  assert.deepEqual([roi.costs.shoots, roi.costs.freeWorks, roi.costs.freeWorksCount, roi.costs.valueGiven], [3000, 0, 0, 0]);
});

let s2;
let b2;
await check('Makeup turned off → its booking cancelled (artists freed), the booking team told; the shoot goes on; on again → a new booking', async () => {
  const made = await api('POST', '/marketing/portfolio/shoots', boss, shoot({ title: 'Jewellery promo', shootDate: D2, makeup: makeup({ packageIds: [String(hd._id)] }) }));
  assert.equal(made.status, 201, made.text);
  s2 = await shootOf(made.body.id);
  b2 = await Booking.findById(s2.bookingId).lean();
  assert.equal(b2.valueGiven, 12000, 'no district price: the base price');
  const off = await api('PUT', `/marketing/portfolio/shoots/${s2._id}`, boss, { makeup: { ...makeup(), needed: false } });
  assert.equal(off.status, 200, off.text);
  const b = await Booking.findById(b2._id).lean();
  assert.deepEqual([b.status, b.statusHistory.at(-1).status, b.statusHistory.at(-1).byName], ['cancelled', 'cancelled', 'Boss']);
  assert.ok(b.cancelledAt);
  assert.ok((await notes('shoot_work', head)).some((x) => x.title === "A Marketing shoot's makeup was cancelled" && /Makeup was turned off/.test(x.body)));
  const s = await shootOf(s2._id);
  assert.deepEqual([s.status, s.bookingId, s.makeup.needed], ['planned', null, false]);
  const on = await api('PUT', `/marketing/portfolio/shoots/${s2._id}`, boss, { makeup: makeup({ packageIds: [String(hd._id)] }) });
  assert.equal(on.status, 200, on.text);
  const again = await shootOf(s2._id);
  assert.ok(again.bookingId && String(again.bookingId) !== String(b2._id), 'a new makeup booking');
  b2 = await Booking.findById(again.bookingId).lean();
  assert.equal(b2.status, 'confirmed');
});

await check('the booking completed → the shoot’s production is ticked; a completed booking is left as it is', async () => {
  const r = await manage(b2._id, { status: 'completed' });
  assert.equal(r.status, 200, r.text);
  const s = await shootOf(s2._id);
  assert.ok(s.autoDone?.production, 'production done');
  assert.ok(s.autoLog.some((l) => /^Production done — its work .* was completed$/.test(l.text)));
  const moved = await api('PUT', `/marketing/portfolio/shoots/${s2._id}`, boss, { shootDate: addDays(D2, 1) });
  assert.equal(moved.status, 200, moved.text);
  assert.deepEqual((await Booking.findById(b2._id).lean()).selectedDates, [D2], 'a done work keeps its day');
});

await check("only a manager deletes a booking; a Marketing shoot's live makeup booking is not deleted at all — it is removed from its shoot", async () => {
  for (const who of [sales, head]) {
    const r = await api('DELETE', `/bookings/${b1._id}`, who);
    assert.equal(r.status, 403, r.text);
    assert.match(r.body.message, /Only a manager deletes a booking/);
  }
  const r = await api('DELETE', `/bookings/${b1._id}`, admin);
  assert.equal(r.status, 409, r.text);
  assert.match(r.body.message, /Marketing shoot's makeup — it is removed in Marketing → Shoot Planner/);
  assert.ok(await Booking.findById(b1._id).lean(), 'still there');
  const s = await shootOf(s1._id);
  assert.deepEqual([String(s.bookingId), s.makeup.needed], [String(b1._id), true], 'the shoot keeps its makeup');
  const crmHead = await login('Chandni', 'crm_manager');
  const old = await Booking.findOne({ workType: 'marketing_shoot', status: 'cancelled' }).lean();
  assert.ok(old, 'the makeup booking cancelled when Makeup was turned off');
  const gone = await api('DELETE', `/bookings/${old._id}`, crmHead);
  assert.equal(gone.status, 200, `cancelled, the CRM Head may tidy it away: ${gone.text}`);
});

await check('the shoot cancelled → its makeup booking cancelled and the booking team told; a shoot deleted → its makeup booking cancelled', async () => {
  const r = await api('PUT', `/marketing/portfolio/shoots/${s1._id}`, boss, { status: 'cancelled' });
  assert.equal(r.status, 200, r.text);
  assert.equal((await Booking.findById(b1._id).lean()).status, 'cancelled');
  assert.ok((await notes('shoot_work', head)).some((x) => x.title === "A Marketing shoot's makeup was cancelled" && /its shoot was cancelled/.test(x.body)));
  assert.equal((await shootOf(s1._id)).bookingId, null);
  const made = await api('POST', '/marketing/portfolio/shoots', boss, shoot({ title: 'Delete me', shootDate: D2, makeup: makeup() }));
  const sid = made.body.id;
  const bid = (await shootOf(sid)).bookingId;
  const del = await api('DELETE', `/marketing/portfolio/shoots/${sid}`, boss);
  assert.equal(del.status, 200, del.text);
  const b = await Booking.findById(bid).lean();
  assert.deepEqual([b.status, b.shootId], ['cancelled', null]);
});

await check('its booking cancelled outside the shoot → the shoot goes on with Makeup off, and Marketing is told', async () => {
  const made = await api('POST', '/marketing/portfolio/shoots', boss, shoot({ title: 'Lookbook', shootDate: D2, makeup: makeup() }));
  const sid = made.body.id;
  const bid = (await shootOf(sid)).bookingId;
  await Booking.updateOne({ _id: bid }, { $set: { status: 'cancelled' } });
  const g = await api('GET', `/marketing/portfolio/shoots/${sid}`, boss);
  assert.equal(g.status, 200, g.text);
  const s = await shootOf(sid);
  assert.deepEqual([s.status, s.bookingId, s.makeup.needed], ['planned', null, false]);
  assert.ok(s.autoLog.some((l) => /makeup booking .* was cancelled — Makeup is off/.test(l.text)));
  assert.ok((await notes('shoot_work', boss)).some((x) => x.title === "A Marketing shoot's makeup was cancelled"));
});

await check('a shoot covering another work (a bride’s) cannot book makeup of its own; bad packages and districts are refused', async () => {
  const c = await api('POST', '/bookings', sales, work({ client: 'Bride', extra: { workType: 'client' } }));
  const r = await api('POST', '/marketing/portfolio/shoots', boss, shoot({ bookingId: c.body._id, makeup: makeup() }));
  assert.equal(r.status, 400, r.text);
  assert.match(r.body.message, /that booking is its makeup/);
  const bad = await api('POST', '/marketing/portfolio/shoots', boss, shoot({ makeup: makeup({ packageIds: [String(new mongoose.Types.ObjectId())] }) }));
  assert.equal(bad.status, 400, bad.text);
  const none = await api('POST', '/marketing/portfolio/shoots', boss, shoot({ makeup: makeup({ packageIds: [] }) }));
  assert.equal(none.status, 400, none.text);
  assert.match(none.body.message, /Pick the makeup package/);
});

await check('an older marketing-shoot booking with no shoot (made before) gets one on its next save — with its makeup, so from then on the shoot leads', async () => {
  const old = await Booking.create({ customerName: 'Old studio shoot', service: 'Airbrush', bookingDate: new Date(), selectedDates: [D2], serviceStart: new Date(), serviceEnd: new Date(), totalPrice: 0, workType: 'marketing_shoot', valueGiven: 18000, status: 'confirmed', districtId: ekm._id, bookingItems: [{ packageId: airbrush._id, service: 'Airbrush', selectedDates: [D2], startTime: '10:00', endTime: '12:00', totalPrice: 0 }] });
  const r = await manage(old._id, {});
  assert.equal(r.status, 200, r.text);
  const b = await Booking.findById(old._id).lean();
  assert.ok(b.shootId, 'it has its shoot');
  const s = await shootOf(b.shootId);
  assert.deepEqual([s.makeup.needed, s.makeup.packageIds.map(String), String(s.makeup.districtId)], [true, [String(airbrush._id)], String(ekm._id)]);
  const locked = await manage(old._id, { address: 'Elsewhere' });
  assert.equal(locked.status, 409, locked.text);
});

console.log('\nAn influencer collaboration ↔ its shoot plan (only when one is picked or made)');
const riya = await MarketingCelebrity.create({ name: 'Riya Glam', instagram: '@riya.glam', kind: 'influencer' });
const collab = (o = {}) => work({ client: 'Riya', ...o, extra: { workType: 'influencer', influencerHandle: '@riya.glam', service: 'Party Makeup', ...(o.extra ?? {}) } });
const D4 = addDays(TODAY, 20);
const D5 = addDays(TODAY, 21);

await check('an influencer collaboration gets no plan of its own — "No shoot plan" is its default', async () => {
  const before = await MarketingShoot.countDocuments();
  for (const shootId of [undefined, 'none']) {
    const r = await api('POST', '/bookings', sales, collab({ day: D4, extra: shootId ? { shootId } : {} }));
    assert.equal(r.status, 201, r.text);
    assert.equal(r.body.shootId ?? null, null);
    assert.equal(String((await Booking.findById(r.body._id).lean()).talentId), String(riya._id), 'tied to the influencer');
  }
  assert.equal(await MarketingShoot.countDocuments(), before, 'no draft');
});

let ic;
let icPlan;
await check('"Make a new shoot plan" on it: an influencer-collab draft with the influencer on it (not a bride); Marketing told', async () => {
  const r = await api('POST', '/bookings', sales, collab({ day: D4, extra: { shootId: 'new' } }));
  assert.equal(r.status, 201, r.text);
  ic = r.body;
  assert.ok(ic.shootId);
  icPlan = await shootOf(ic.shootId);
  assert.deepEqual([icPlan.title, icPlan.category, icPlan.shootDate, String(icPlan.bookingId)], ['Riya · Airbrush', 'Influencer collab', D4, String(ic._id)]);
  assert.deepEqual((icPlan.talent ?? []).map((l) => [l.kind, l.name, String(l.talentId)]), [['influencer', 'Riya Glam', String(riya._id)]]);
  assert.ok((await notes('shoot_work', boss)).some((x) => x.title === 'An influencer collaboration was booked — finish its plan' && x.link.endsWith(String(icPlan._id))));
  const g = await api('GET', `/marketing/portfolio/shoots/${icPlan._id}`, boss);
  assert.deepEqual([g.body.booking.workType, g.body.booking.followsWork], ['influencer', true]);
  assert.equal(g.body.work.bookingNumber, ic.bookingNumber, 'its cost is shown on the plan');
  assert.deepEqual((await marksOn(D4)).shoots.map((x) => x.title), [], 'shown once, as the work');
});

await check('linked, it follows the work like a marketing shoot: day locked, moved with it, its artists on the crew', async () => {
  const locked = await api('PUT', `/marketing/portfolio/shoots/${icPlan._id}`, boss, { shootDate: D5 });
  assert.equal(locked.status, 409, locked.text);
  const full = (await api('GET', `/bookings/${ic._id}`, admin)).body;
  const r = await api('PUT', `/bookings/${ic._id}`, admin, {
    ...full,
    bookingDate: D5,
    selectedDates: [D5],
    bookingItems: full.bookingItems.map((i) => ({ ...i, selectedDates: [D5] })),
  });
  assert.equal(r.status, 200, r.text);
  assert.equal(String(r.body.shootId), String(icPlan._id), 'the plan it has stays when none is sent');
  const s = await shootOf(icPlan._id);
  assert.equal(s.shootDate, D5);
  assert.ok((await notes('shoot_work', boss)).some((x) => x.title === 'An influencer shoot moved'));
  // an artist given on the allocation screens
  await Booking.updateOne({ _id: ic._id }, { $set: { assignedStaff: [{ employeeId: risan._id, artistName: 'Risan', roleType: 'lead' }] } });
  const g = await api('GET', `/marketing/portfolio/shoots/${icPlan._id}`, boss);
  assert.ok(g.body.crew.some((c) => c.name === 'Risan' && c.fromWork), 'the work’s artist is crew');
});

await check('"No shoot plan" later: the plan lets go (kept, its day its own again, the work’s artists off its crew)', async () => {
  const full = (await api('GET', `/bookings/${ic._id}`, admin)).body;
  const r = await api('PUT', `/bookings/${ic._id}`, admin, { ...full, shootId: 'none' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.shootId, null);
  assert.equal((await Booking.findById(ic._id).lean()).shootId, null);
  const s = await shootOf(icPlan._id);
  assert.equal(s.bookingId, null);
  assert.equal(s.status, 'planned', 'the plan is kept');
  assert.equal(s.crew.some((c) => c.fromWork), false);
  assert.ok(s.autoLog.some((l) => /was set to no shoot plan/.test(l.text)));
  const free = await api('PUT', `/marketing/portfolio/shoots/${icPlan._id}`, boss, { shootDate: addDays(D5, 1) });
  assert.equal(free.status, 200, free.text);
});

await check('linked from the plan side (the Shoot Planner picker): the work points back; cancelling the plan cancels the collaboration', async () => {
  const r = await api('PUT', `/marketing/portfolio/shoots/${icPlan._id}`, boss, { bookingId: String(ic._id) });
  assert.equal(r.status, 200, r.text);
  assert.equal(String((await Booking.findById(ic._id).lean()).shootId), String(icPlan._id));
  assert.equal((await shootOf(icPlan._id)).shootDate, D5, 'back on the work’s day');
  const c = await api('PUT', `/marketing/portfolio/shoots/${icPlan._id}`, boss, { status: 'cancelled' });
  assert.equal(c.status, 200, c.text);
  assert.equal((await Booking.findById(ic._id).lean()).status, 'cancelled');
  assert.ok((await notes('shoot_work', sales)).some((x) => x.title === 'An influencer collaboration was cancelled'));
});

await check("a shoot that books its own makeup is not offered to an influencer collaboration; one following an influencer's work cannot turn Makeup on", async () => {
  const own = await api('POST', '/marketing/portfolio/shoots', boss, shoot({ title: 'Own makeup', shootDate: D4, makeup: makeup() }));
  assert.equal(own.status, 201, own.text);
  const opts = await api('GET', `/bookings/shoot-options?dates=${D4}`, sales);
  assert.equal(opts.body.options.some((o) => o.title === 'Own makeup'), false);
  const r = await api('POST', '/bookings', sales, collab({ day: D4, client: 'Riya again', extra: { shootId: 'new' } }));
  assert.equal(r.status, 201, r.text);
  const on = await api('PUT', `/marketing/portfolio/shoots/${r.body.shootId}`, boss, { makeup: makeup() });
  assert.equal(on.status, 400, on.text);
  assert.match(on.body.message, /that booking is its makeup/);
});

assertNoSecrets('end');
console.log(`\n${pass} passed, ${failures.length} failed`);
server.close();
await mongoose.disconnect();
process.exit(failures.length ? 1 : 0);
