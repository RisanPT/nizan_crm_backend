// End-to-end check of the TEMPORARY ARTIST LOGIN (utils/temporaryArtist.js): who may give it, what it shows (her own works, no prices),
// what it is refused (everything else), Start Trip → Finish Work with the server completing the booking, renewing and ending it.
// Against a THROWAWAY local MongoDB (a mongod on 127.0.0.1:27099; refuses anything else, and drops its database first). No mail,
// WhatsApp, Dropbox or map service is called: their keys are blanked.
//
//   node tests/e2e/temporary-artist-login.e2e.mjs
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
const BLANK = ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'META_APP_SECRET', 'META_SYSTEM_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'DROPBOX_ACCESS_TOKEN'];
for (const k of BLANK) process.env[k] = '';
process.env.ORS_BASE_URL = 'https://ors.e2e.invalid';
Object.assign(process.env, { HQ_LAT: '11.25', HQ_LNG: '75.83', HQ_LABEL: 'HiLITE Business Park, Kozhikode' });
await mongoose.connect('mongodb://127.0.0.1:27099/temporary_artist_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const Employee = await imp('models/Employee.js');
const Booking = await imp('models/Booking.js');
const WorkVisit = await imp('models/WorkVisit.js');
const Review = await imp('models/Review.js');
const AuditLog = await imp('models/AuditLog.js');
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
const { todayIst, addDays } = await import(new URL('utils/istDate.js', root));
await import(new URL('utils/asyncErrors.js', root));
for (const k of BLANK) assert.equal(process.env[k], '', `SAFETY: ${k} must stay blank`);
await ensureDefaultRoles();

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
const MOUNTS = {
  '/api/auth': 'authRoutes', '/api/bookings': 'bookingRoutes', '/api/work-visits': 'workVisitRoutes', '/api/leads': 'leadRoutes', '/api/customers': 'customerRoutes',
  '/api/employees': 'employeeRoutes', '/api/collections': 'collectionRoutes', '/api/expenses': 'expenseRoutes', '/api/fuel-expenses': 'fuelExpenseRoutes',
  '/api/notifications': 'notificationRoutes', '/api/trials': 'trialRoutes', '/api/packages': 'packageRoutes', '/api/fleet': 'fleetRoutes',
};
for (const [path, file] of Object.entries(MOUNTS)) app.use(path, await imp(`routes/${file}.js`));
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;
const api = async (method, path, token, body) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* a page */ }
  return { status: res.status, body: json, text };
};
const signIn = (id, password) => api('POST', '/auth/login', null, { email: id, password });

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try {
    await fn();
    pass += 1;
    console.log(`  ✔ ${name}`);
  } catch (e) {
    failures.push(name);
    console.log(`  ✖ ${name}\n      ${String(e.message).split('\n').slice(0, 9).join('\n      ')}`);
  }
};

const mkUser = async (key, role, extra = {}) => {
  const user = await User.create({ name: key, email: `${key}@e2e.test`, password: 'secret123', role, ...extra });
  return { user, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const mkArtist = (name, phone, extra = {}) => Employee.create({ name, phone, type: 'outsource', artistRole: 'artist', category: 'operations', department: 'Operations', role: 'MUA Artist', status: 'active', ...extra });
const today = todayIst();
const at = (day, hm) => new Date(`${day}T${hm}:00+05:30`);
let n = 0;
const staff = (e, roleType = 'lead') => ({ employeeId: e._id, artistName: e.name, roleType, phone: e.phone, works: ['Makeup'] });
const mkBooking = (customerName, team, { day = today, items = null, ...extra } = {}) =>
  Booking.create({
    bookingNumber: `27TMP${String(++n).padStart(4, '0')}`, customerName, phone: `98950000${String(10 + n)}`, email: `${customerName.toLowerCase()}@client.test`, service: 'Bridal', status: 'confirmed',
    address: 'Beach Road', selectedDates: [day], bookingDate: at(day, '09:00'), serviceStart: at(day, '09:00'), serviceEnd: at(day, '12:00'),
    totalPrice: 45678, advanceAmount: 12345, internalRemarks: 'office only', mapUrl: 'https://maps.test/x',
    assignedStaff: team, bookingItems: items ?? [{ service: 'Bridal', selectedDates: [day], startTime: '09:00', endTime: '12:00', totalPrice: 45678, advanceAmount: 12345, status: 'confirmed', assignedStaff: team }],
    ...extra,
  });

const admin = await mkUser('boss', 'admin');
const manager = await mkUser('manager', 'manager');
const hr = await mkUser('hr', 'hr');
const crm = await mkUser('crm', 'crm');
const crmHead = await mkUser('crmhead', 'crm_manager');
const sales = await mkUser('sales', 'sales');
const fleet = await mkUser('fleet', 'fleet_manager');

const mina = await mkArtist('Mina', '98950 77777');
const other = await mkArtist('Other Artist', '9895066666', { type: 'in-house' });
const permanent = await mkUser('other', 'artist', { employeeId: other._id });

const hers = await mkBooking('Asha', [staff(mina)]);
const later = await mkBooking('Bina', [staff(mina)], { day: addDays(today, 3) });
const notHers = await mkBooking('Celine', [staff(other)]);
const twoWorks = await mkBooking('Diya', [staff(mina), staff(other)], {
  items: [
    { service: 'Bridal', selectedDates: [today], startTime: '14:00', endTime: '16:00', totalPrice: 20000, status: 'confirmed', assignedStaff: [staff(mina)] },
    { service: 'Reception', selectedDates: [addDays(today, 1)], startTime: '17:00', endTime: '19:00', totalPrice: 25678, status: 'confirmed', assignedStaff: [staff(other)] },
  ],
  selectedDates: [today, addDays(today, 1)],
});

const give = (who, body = {}) => api('POST', '/auth/users/artist-login', who.token, { employeeId: String(mina._id), password: 'mina-pass-1', expiresOn: addDays(today, 10), ...body });
const loginUrl = `/auth/users/artist-login/${mina._id}`;

// ── giving it ────────────────────────────────────────────────────────────────

await check('only admin, manager, HR and CRM may give or see one', async () => {
  for (const who of [sales, fleet, permanent]) {
    assert.equal((await give(who)).status, 403);
    assert.equal((await api('GET', loginUrl, who.token)).status, 403);
    assert.equal((await api('PUT', loginUrl, who.token, { active: false })).status, 403);
  }
  assert.equal((await api('GET', loginUrl)).status, 401);
  assert.equal(await User.countDocuments({ employeeId: mina._id }), 0);
  for (const who of [admin, manager, hr, crm, crmHead]) {
    const r = await api('GET', loginUrl, who.token);
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.state, r.body.login, r.body.block], ['none', null, '']);
  }
});

await check('an end date is always needed: a login without one would be a full artist login', async () => {
  for (const expiresOn of [undefined, null, '']) assert.equal((await give(hr, { expiresOn })).status, 400);
  assert.equal((await give(hr, { expiresOn: addDays(today, -1) })).status, 400);
  assert.equal((await give(hr, { expiresOn: addDays(today, 400) })).status, 400);
  assert.equal((await give(hr, { password: '123' })).status, 400);
  assert.equal((await give(hr, { loginId: 'hello' })).status, 400);
  assert.equal(await User.countDocuments({ employeeId: mina._id }), 0);
});

await check('not for a driver, someone Inactive, or an artist with a normal login', async () => {
  const driver = await mkArtist('Driver', '9895055555', { artistRole: 'driver' });
  const gone = await mkArtist('Gone', '9895044444', { status: 'inactive' });
  assert.match((await give(hr, { employeeId: String(driver._id) })).body.message, /only for an artist/);
  assert.match((await give(hr, { employeeId: String(gone._id) })).body.message, /Inactive/);
  const perm = await give(hr, { employeeId: String(other._id) });
  assert.equal(perm.status, 409);
  assert.match(perm.body.message, /normal login/);
  assert.equal((await User.findById(permanent.user._id)).accessExpiresAt, null);
  assert.equal((await api('GET', `/auth/users/artist-login/${other._id}`, hr.token)).body.state, 'permanent');
  assert.equal((await api('PUT', `/auth/users/artist-login/${other._id}`, hr.token, { active: false })).status, 409, 'and it cannot be ended here');
});

await check('nobody else’s login is taken over', async () => {
  const drv = await User.create({ name: 'Drv', email: '9895077777@driver.nizan', password: 'driver-pass', role: 'driver' });
  assert.equal((await give(hr)).status, 409, 'her number belongs to a driver’s login');
  assert.equal((await give(hr, { loginId: 'boss@e2e.test' })).status, 409);
  await drv.deleteOne();
});

let token = '';
await check('HR gives it: she signs in with the number on her staff record', async () => {
  const before = (await Employee.findById(mina._id)).toObject();
  const r = await give(hr);
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.login.loginId, '9895077777');
  assert.ok(!r.text.includes('mina-pass-1'), 'the password is never sent back');
  const s = await signIn('98950 77777', 'mina-pass-1');
  assert.equal(s.status, 200, s.text);
  assert.equal(s.body.user.role, 'artist');
  assert.ok(s.body.user.accessExpiresAt, 'the app is told it is a temporary login');
  token = s.body.token;
  const me = await api('GET', '/auth/me', token);
  assert.equal(me.status, 200);
  assert.ok(me.body.user.accessExpiresAt);
  const after = (await Employee.findById(mina._id)).toObject();
  assert.deepEqual({ ...after, updatedAt: 0 }, { ...before, updatedAt: 0 }, 'her staff record is unchanged');
  assert.equal((await AuditLog.countDocuments({ entity: 'User', employeeId: mina._id })), 1, 'who gave it is on record');
});

// ── what she sees ────────────────────────────────────────────────────────────

const works = (view = 'upcoming') => api('GET', `/bookings/my-works?view=${view}`, token);

await check('My Works: her own works only, with the client’s phone and the map, without a single price', async () => {
  const r = await works();
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.items.map((i) => i.booking.customerName), ['Asha', 'Diya', 'Bina']);
  assert.equal(r.body.items[0].booking.phone, hers.phone);
  assert.equal(r.body.items[0].booking.mapUrl, 'https://maps.test/x');
  assert.deepEqual(r.body.items[1].booking.assignedStaff.map((s) => s.artistName), ['Mina']);
  assert.equal(r.body.items[1].booking.service, 'Bridal');
  for (const secret of ['45678', '12345', '20000', '25678', 'office only', '@client.test', 'Celine', 'Reception', 'Other Artist', 'bookingValue', 'totalPrice', 'advance']) {
    assert.ok(!r.text.includes(secret), `"${secret}" must not reach her`);
  }
});

await check('an associate on her work: the name and part, not the phone number or the fee', async () => {
  const Associate = mongoose.models.Associate;
  const AssociateWork = mongoose.models.AssociateWork;
  const safa = await Associate.create({ name: 'Safa Assoc', phone: '9000022222' });
  await AssociateWork.create({ _id: `${hers._id}_${safa._id}`, bookingId: hers._id, associateId: safa._id, associateName: 'Safa Assoc', parts: ['Hair'], fee: 7654 });
  const r = await works();
  assert.deepEqual(r.body.items[0].associates, [{ name: 'Safa Assoc', phone: '', parts: ['Hair'] }]);
  for (const secret of ['9000022222', '7654']) assert.ok(!r.text.includes(secret), `"${secret}" must not reach her`);
});

await check('asking for another artist’s works gives her own', async () => {
  const r = await api('GET', `/bookings/my-works?view=upcoming&employeeId=${other._id}`, token);
  assert.ok(!r.text.includes('Celine'));
  const hints = await api('GET', `/bookings/next-work?ids=${notHers._id}&employeeId=${other._id}`, token);
  assert.equal(hints.status, 200);
  assert.deepEqual(hints.body.dayHints, {});
});

// (GET /packages is the public price list: it answers anyone without a login, as the website does.)
await check('everything else is refused by the server', async () => {
  const no = [
    ['GET', '/bookings'], ['GET', '/bookings/paged'], ['GET', `/bookings/${hers._id}`], ['GET', `/bookings/${notHers._id}`], ['PUT', `/bookings/${hers._id}`, { totalPrice: 1 }],
    ['PUT', `/bookings/${notHers._id}`, { customerName: 'x' }], ['DELETE', `/bookings/${hers._id}`], ['POST', '/bookings', {}], ['GET', '/leads'], ['GET', '/customers'],
    ['GET', '/auth/users'], ['PUT', loginUrl, { expiresOn: addDays(today, 100) }], ['GET', '/employees'], ['GET', `/employees/${mina._id}`], ['GET', '/collections'],
    ['GET', '/expenses'], ['POST', '/expenses', { amount: 5 }], ['POST', '/fuel-expenses', { amount: 5 }], ['GET', '/notifications'], ['GET', '/trials'], ['POST', '/packages', {}],
    ['GET', '/work-visits/report'], ['GET', '/fleet/driver/jobs'], ['GET', '/fleet/manager/day-sheet'],
  ];
  for (const [m, p, b] of no) {
    const r = await api(m, p, token, b);
    assert.equal(r.status, 403, `${m} ${p} → ${r.status}`);
    assert.equal(r.body.code, 'TEMP_ARTIST_ONLY_OWN_WORKS', `${m} ${p}`);
  }
  assert.equal((await Booking.findById(hers._id)).totalPrice, 45678);
});

await check('a permanent artist and the office are not affected', async () => {
  const mine = await api('GET', '/bookings/my-works?view=upcoming', permanent.token);
  assert.equal(mine.status, 200);
  assert.ok(mine.text.includes('totalPrice'), 'as before');
  assert.equal((await api('GET', `/bookings/${hers._id}`, permanent.token)).status, 200, 'as before');
  assert.equal((await api('GET', `/bookings/${hers._id}`, crm.token)).status, 200);
  assert.equal((await api('GET', '/auth/me', permanent.token)).body.user.accessExpiresAt, null);
});

// ── the day of the work ──────────────────────────────────────────────────────

/** Start → (the code) → complete → review → the code; returns the last answer. */
const runVisit = async (booking, day = today) => {
  const start = await api('POST', '/work-visits/start', token, { bookingId: String(booking._id), day });
  assert.equal(start.status, 200, start.text);
  const visit = await WorkVisit.findOne({ booking: booking._id, day, leadId: mina._id }).select('+arrivalGate.otp');
  const arrival = await api('POST', `/work-visits/${visit._id}/arrival`, token, { otp: visit.arrivalGate.otp });
  assert.equal(arrival.status, 200, arrival.text);
  const done = await api('POST', `/work-visits/${visit._id}/complete`, token, { paymentMode: 'cash' });
  assert.equal(done.status, 200, done.text);
  const { reviewToken } = await WorkVisit.findById(visit._id).select('+reviewToken');
  const review = await api('POST', `/work-visits/review/${reviewToken}`, null, { artistRating: 5, makeupRating: 5 });
  assert.match(review.body.otp, /^\d{4}$/);
  return api('POST', `/work-visits/${visit._id}/close`, token, { otp: review.body.otp });
};

await check('she cannot touch a work she is not on', async () => {
  assert.equal((await api('GET', `/work-visits/booking/${notHers._id}?day=${today}`, token)).status, 403);
  assert.equal((await api('POST', '/work-visits/start', token, { bookingId: String(notHers._id), day: today })).status, 403);
  const theirs = await WorkVisit.create({ booking: notHers._id, day: today, leadId: other._id, leadName: 'Other Artist', customerName: 'Celine', bookingNumber: notHers.bookingNumber, tripStartedAt: new Date() });
  assert.equal((await api('POST', `/work-visits/${theirs._id}/bypass`, token, { stage: 'arrival', reason: 'trust' })).status, 403);
});

await check('Start Trip → Finish Work: the server completes the booking and the prices stay as they were', async () => {
  const before = (await Booking.findById(hers._id)).toObject();
  const closed = await runVisit(hers);
  assert.equal(closed.status, 200, closed.text);
  assert.match(closed.body.notice, /^Work closed\. Thank you!$/);
  const b = (await Booking.findById(hers._id)).toObject();
  assert.equal(b.status, 'completed');
  assert.equal(b.bookingItems[0].status, 'completed');
  assert.deepEqual([b.totalPrice, b.advanceAmount, b.bookingItems[0].totalPrice, b.customerName, b.phone, b.internalRemarks], [45678, 12345, 45678, 'Asha', before.phone, 'office only']);
  assert.deepEqual(b.selectedDates, before.selectedDates);
  assert.equal(b.statusHistory.at(-1).status, 'completed');
  assert.equal(String(b.statusHistory.at(-1).by), String((await User.findOne({ employeeId: mina._id }))._id), 'by her login');
  assert.equal(await Review.countDocuments({ booking: hers._id }), 1, 'the detailed review is ready to send, as after any completed work');
  const list = await works('completed');
  assert.ok(list.text.includes('Asha'));
  assert.ok(!list.text.includes('45678'));
  assert.ok(!(await works()).text.includes('Asha'), 'and it left Upcoming');
});

await check('a booking with another artist’s work on another day: only her own work is completed', async () => {
  assert.equal((await runVisit(twoWorks)).status, 200);
  const b = (await Booking.findById(twoWorks._id)).toObject();
  assert.deepEqual(b.bookingItems.map((i) => i.status), ['completed', 'confirmed']);
  assert.equal(b.status, 'confirmed');
  assert.deepEqual(b.bookingItems.map((i) => i.totalPrice), [20000, 25678]);
});

await check('finished with a bypass, or on a work without codes: completed too', async () => {
  const bypassed = await mkBooking('Esha', [staff(mina)]);
  await api('POST', '/work-visits/start', token, { bookingId: String(bypassed._id), day: today });
  const v = await WorkVisit.findOne({ booking: bypassed._id });
  await api('POST', `/work-visits/${v._id}/bypass`, token, { stage: 'arrival', reason: 'no_mobile' });
  await api('POST', `/work-visits/${v._id}/complete`, token, { paymentMode: 'upi' });
  const r = await api('POST', `/work-visits/${v._id}/bypass`, token, { stage: 'completion', reason: 'no_share' });
  assert.equal(r.status, 200, r.text);
  assert.equal((await Booking.findById(bypassed._id)).status, 'completed');

  const free = await mkBooking('Fida', [staff(mina)], { workType: 'complimentary', totalPrice: 0, advanceAmount: 0 });
  await api('POST', '/work-visits/start', token, { bookingId: String(free._id), day: today });
  const f = await WorkVisit.findOne({ booking: free._id });
  assert.equal((await api('POST', `/work-visits/${f._id}/complete`, token, { paymentMode: 'none' })).status, 200);
  assert.equal((await Booking.findById(free._id)).status, 'completed');
});

await check('a permanent artist closing a work: her own app saves the booking, as before', async () => {
  const b = await mkBooking('Gita', [staff(other)], { workType: 'complimentary', totalPrice: 0, advanceAmount: 0 });
  await api('POST', '/work-visits/start', permanent.token, { bookingId: String(b._id), day: today });
  const v = await WorkVisit.findOne({ booking: b._id });
  const r = await api('POST', `/work-visits/${v._id}/complete`, permanent.token, { paymentMode: 'none' });
  assert.equal(r.body.completeBooking, true);
  assert.equal((await Booking.findById(b._id)).status, 'confirmed');
});

// ── renewing and ending ──────────────────────────────────────────────────────

await check('its last day over: signed out at once, sign-in refused; renewed by CRM, it works again', async () => {
  await User.updateOne({ employeeId: mina._id }, { $set: { accessExpiresAt: new Date(Date.now() - 1000) } });
  const r = await works();
  assert.equal(r.status, 401);
  assert.equal(r.body.code, 'LOGIN_EXPIRED');
  assert.match(r.body.message, /Ask the office/);
  assert.equal((await signIn('9895077777', 'mina-pass-1')).status, 401);
  assert.equal((await api('GET', loginUrl, crm.token)).body.login.ended, true);
  assert.equal((await api('PUT', loginUrl, crm.token, { expiresOn: null })).status, 400, 'renewing never makes it permanent');
  const renewed = await api('PUT', loginUrl, crm.token, { expiresOn: addDays(today, 30) });
  assert.equal(renewed.status, 200, renewed.text);
  assert.equal(renewed.body.login.ended, false);
  assert.equal((await works()).status, 200);
});

await check('ended now: it stops; given again with a new number and password, the same account', async () => {
  assert.equal((await api('PUT', loginUrl, manager.token, { active: false })).body.login.ended, true);
  assert.equal((await works()).status, 401);
  assert.equal((await signIn('9895077777', 'mina-pass-1')).status, 401);
  const again = await give(admin, { loginId: '+91 98950 88888', password: 'mina-pass-2' });
  assert.equal(again.status, 200, again.text);
  assert.equal(await User.countDocuments({ employeeId: mina._id }), 1);
  assert.equal((await signIn('9895077777', 'mina-pass-1')).status, 401);
  assert.equal((await signIn('9895088888', 'mina-pass-2')).status, 200);
});

await check('made Inactive in HR: the login cannot be renewed', async () => {
  await api('PUT', loginUrl, hr.token, { active: false });
  await Employee.updateOne({ _id: mina._id }, { $set: { status: 'inactive' } });
  assert.equal((await api('PUT', loginUrl, hr.token, { active: true, expiresOn: addDays(today, 5) })).status, 400);
  assert.equal((await User.findOne({ employeeId: mina._id })).active, false);
});

await check('the Users screen still lists everyone, with the end date', async () => {
  const r = await api('GET', '/auth/users', admin.token);
  const u = r.body.find((x) => x.employeeId === String(mina._id));
  assert.equal(u.role, 'artist');
  assert.ok(u.accessExpiresAt);
});

void later;
console.log(`\n${pass} passed, ${failures.length} failed${failures.length ? `:\n  - ${failures.join('\n  - ')}` : ''}`);
server.close();
await mongoose.disconnect();
process.exit(failures.length ? 1 : 0);
