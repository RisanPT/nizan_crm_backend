// End-to-end check of FOOD BY SCHEDULE (the Artist Food screen, /api/schedule-food): the CRM's assigned people and work times →
// meals, the team of the day (who is on that day's packages), trial-only staff, rules Finance changes, and requests outside the rules.
// Against a THROWAWAY local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything else, drops its database first):
//
//   node tests/e2e/schedule-food.e2e.mjs
//
// Not part of `node --test tests/*.test.js` (those are pure; this one needs a database).
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
// nothing leaves this machine: every outbound service's key is blanked, and checked again after the code under test has loaded
const OUTBOUND = ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN'];
for (const k of OUTBOUND) process.env[k] = '';
await mongoose.connect('mongodb://127.0.0.1:27099/schedule_food_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const Employee = await imp('models/Employee.js');
const Booking = await imp('models/Booking.js');
const Trial = await imp('models/Trial.js');
const FoodAllowance = await imp('models/FoodAllowance.js');
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/schedule-food', await imp('routes/scheduleFoodRoutes.js'));
app.use(errorHandler);
for (const k of OUTBOUND) assert.equal(process.env[k] ?? '', '', `SAFETY: ${k} was loaded from a .env`);
assert.equal(mongoose.connection.port, 27099, 'SAFETY: the connection moved');
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api/schedule-food`;

const api = async (method, path, token, body) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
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
    console.log(`  ✖ ${name}\n      ${String(e.message).split('\n').slice(0, 8).join('\n      ')}`);
  }
};

// ── people ──────────────────────────────────────────────────────────────────
const emp = (name, extra = {}) => Employee.create({ name, type: 'in-house', artistRole: 'artist', phone: '9895000001', category: 'creative', department: 'Creative', role: 'Makeup Artist', ...extra });
const asha = await emp('Asha', { skills: ['makeup'] });
const beena = await emp('Beena', { skills: ['hair'] });
const chitra = await emp('Chitra', { skills: ['makeup'] });
const devi = await emp('Devi', { skills: ['makeup'] });
const driver = await emp('Ravi Driver', { artistRole: 'driver' });
const mkUser = async (key, role, employeeId) => {
  const user = await User.create({ name: key, email: `${key}@e2e.test`, password: 'secret123', role, employeeId });
  return { user, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const accounts = await mkUser('accounts', 'accounts');
const artist = await mkUser('asha', 'artist', asha._id);
const ceo = await mkUser('ceo', 'ceo');
const Role = await imp('models/Role.js');
await Role.create({ key: 'ops_reader', label: 'Ops reader', permissions: ['payables.dashboard'] });
const manager = await mkUser('opsman', 'ops_reader');
const noPerm = await mkUser('helper', 'ops_helper');

await FoodAllowance.create([
  { meal: 'breakfast', amountPerHead: 250 },
  { meal: 'lunch', amountPerHead: 250 },
  { meal: 'snacks', amountPerHead: 100 },
  { meal: 'dinner', amountPerHead: 280 },
]);

// ── works ───────────────────────────────────────────────────────────────────
const ist = (day, hhmm) => new Date(`${day}T${hhmm}:00+05:30`);
const staff = (e, roleType = 'assistant', role = '') => ({ employeeId: e._id, artistName: e.name, roleType, role });
let n = 0;
const work = (day, from, to, extra = {}) => {
  n += 1;
  return Booking.create({ bookingNumber: `SF-${n}`, customerName: `Bride ${n}`, phone: `98950000${String(10 + n)}`, service: 'Bridal', bookingDate: ist(day, '00:00'), serviceStart: ist(day, from), serviceEnd: ist(day, to), selectedDates: [day], totalPrice: 50000, status: 'confirmed', address: 'Venue', ...extra });
};
// 27 Dec: Asha + Beena from 04:00 (breakfast), a driver too; Chitra did the bride's trial only
const early = await work('2026-12-27', '04:00', '08:00', {
  assignedStaff: [staff(asha, 'lead', 'Makeup'), staff(beena, 'assistant', 'Hair'), staff(driver, 'driver')],
  venueGeo: { pincode: '682030', area: 'Kakkanad', district: 'Ernakulam', districtName: 'Ernakulam' },
  mapUrl: 'https://maps.app.goo.gl/early',
});
await Trial.create({ clientName: 'Bride 1', phone: early.phone, trialDate: '2026-12-20', bookingId: early._id, status: 'completed', assignedStaff: [staff(chitra, 'lead', 'Trial')] });
// 27 Dec: Asha again 10:00–14:00 (lunch; her breakfast is already paid)
await work('2026-12-27', '10:00', '14:00', { assignedStaff: [staff(asha, 'lead', 'Makeup')] });
// 28 Dec: no time fixed; postponed; cancelled; nobody assigned
await work('2026-12-28', '09:00', '12:00', { bookingItems: [{ service: 'Bridal', selectedDates: ['2026-12-28'], timeNotFixed: true, assignedStaff: [staff(devi, 'lead')] }] });
await work('2026-12-28', '15:00', '21:00', { status: 'postponed', assignedStaff: [staff(beena, 'lead')] });
await work('2026-12-28', '15:00', '21:00', { status: 'cancelled', assignedStaff: [staff(chitra, 'lead')] });
const unstaffed = await work('2026-12-28', '17:00', '20:30');
// 29–30 Dec: one booking, two packages, each day its own team (the team of the day)
await work('2026-12-29', '16:00', '20:00', {
  selectedDates: ['2026-12-29', '2026-12-30'],
  pincode: '673001',
  bookingItems: [
    { service: 'Engagement', selectedDates: ['2026-12-29'], startTime: '16:00', endTime: '20:00', assignedStaff: [staff(asha, 'lead', 'Makeup')] },
    { service: 'Wedding', selectedDates: ['2026-12-30'], startTime: '05:00', endTime: '12:30', mapUrl: 'https://maps.app.goo.gl/wedding', assignedStaff: [staff(devi, 'lead', 'Makeup')] },
  ],
});
// next month (outside 27–31 Dec): planned ahead
await work('2027-01-04', '05:00', '09:00', { assignedStaff: [staff(asha, 'lead', 'Makeup'), staff(beena, 'assistant', 'Hair')], venueGeo: { area: 'Aluva', districtName: 'Ernakulam' } });

const FROM = '2026-12-27';
const TO = '2026-12-31';
const load = async () => {
  const r = await api('GET', `/?from=${FROM}&to=${TO}`, accounts.token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const jobOf = (d, person, bookingNumber) => d.jobs.find((j) => j.person === person && (!bookingNumber || j.bookingNumber === bookingNumber));

console.log('Food by schedule');
await check('Work Profit\'s rule: Accounts, leadership (read only) and the Accounts dashboard permission; not artists', async () => {
  assert.equal((await api('GET', `/?from=${FROM}&to=${TO}`, artist.token)).status, 403);
  assert.equal((await api('GET', `/?from=${FROM}&to=${TO}`, ceo.token)).status, 200);
  assert.equal((await api('PUT', '/rules', ceo.token, { travelMinutes: 5 })).status, 403, 'leadership reads only');
  assert.equal((await api('GET', `/?from=${FROM}&to=${TO}`, manager.token)).status, 200, 'given payables.dashboard');
  assert.equal((await api('GET', `/?from=${FROM}&to=${TO}`, noPerm.token)).status, 403, 'a role without it');
  assert.equal((await api('GET', `/?from=${FROM}&to=${TO}`)).status, 401);
  assert.equal((await api('GET', '/rules', artist.token)).status, 403);
});

await check('bad ranges are refused', async () => {
  assert.equal((await api('GET', '/?from=2026-12-31&to=2026-12-01', accounts.token)).status, 400);
  assert.equal((await api('GET', '/?from=2026-10-01&to=2026-12-31', accounts.token)).status, 400);
  assert.equal((await api('GET', '/?from=x&to=2026-12-31', accounts.token)).status, 400);
});

await check('the early work pays breakfast to its two artists, never the driver', async () => {
  const d = await load();
  assert.equal(jobOf(d, 'Asha', 'SF-1').meals.breakfast, 250);
  assert.equal(jobOf(d, 'Beena', 'SF-1').meals.breakfast, 250);
  assert.equal(d.jobs.some((j) => j.person === 'Ravi Driver'), false);
});

await check('the trial artist is listed on the work but not paid', async () => {
  const d = await load();
  const c = jobOf(d, 'Chitra', 'SF-1');
  assert.equal(c.trialOnly, true);
  assert.equal(c.noteText, 'Trial artist only: not paid');
  assert.equal(c.total, 0);
  assert.match(d.works.find((w) => w.bookingNumber === 'SF-1').staffLine, /Trial Chitra/);
});

await check('each meal once a day: her second work pays lunch, not breakfast again', async () => {
  const d = await load();
  const second = jobOf(d, 'Asha', 'SF-2');
  assert.deepEqual(second.meals, { breakfast: 0, lunch: 250, snacks: 0, dinner: 0 });
});

await check('no time fixed, postponed: listed, not paid; cancelled: not listed', async () => {
  const d = await load();
  assert.equal(jobOf(d, 'Devi', 'SF-3').noteText, 'Time missing: not paid');
  assert.equal(jobOf(d, 'Beena', 'SF-4').noteText, 'Postponed: not paid');
  assert.equal(d.works.some((w) => w.bookingNumber === 'SF-5'), false);
});

await check('a work nobody is assigned to shows as Not assigned', async () => {
  const d = await load();
  const w = d.works.find((x) => x.bookingId === String(unstaffed._id));
  assert.equal(w.staffing, 'not_assigned');
  assert.equal(w.people, 0);
  assert.equal(d.works.find((x) => x.bookingNumber === 'SF-1').staffing, 'assigned');
});

await check('the team of the day: day 1 Asha (snack + dinner), day 2 Devi (breakfast)', async () => {
  const d = await load();
  const day29 = d.jobs.filter((j) => j.bookingNumber === 'SF-7' && j.day === '2026-12-29');
  const day30 = d.jobs.filter((j) => j.bookingNumber === 'SF-7' && j.day === '2026-12-30');
  assert.deepEqual(day29.map((j) => j.person), ['Asha']);
  assert.deepEqual(day30.map((j) => j.person), ['Devi']);
  assert.deepEqual(day29[0].meals, { breakfast: 0, lunch: 0, snacks: 100, dinner: 280 });
  assert.deepEqual(day30[0].meals, { breakfast: 250, lunch: 0, snacks: 0, dinner: 0 });
});

await check('each work and job carries its place and map link (the day\'s package link first)', async () => {
  const d = await load();
  const w = d.works.find((x) => x.bookingNumber === early.bookingNumber);
  assert.deepEqual({ place: w.place, mapUrl: w.mapUrl }, { place: 'Kakkanad, Ernakulam', mapUrl: 'https://maps.app.goo.gl/early' });
  assert.equal(jobOf(d, 'Beena', early.bookingNumber).place, 'Kakkanad, Ernakulam');
  const wedding = d.works.find((x) => x.bookingNumber === 'SF-7' && x.day === '2026-12-30');
  assert.deepEqual({ place: wedding.place, mapUrl: wedding.mapUrl }, { place: 'PIN 673001', mapUrl: 'https://maps.app.goo.gl/wedding' });
  assert.equal(d.works.find((x) => x.bookingNumber === 'SF-7' && x.day === '2026-12-29').mapUrl, '', 'the other day has no link');
});

await check('the food plan: each meal with its time (after the work), place, people and cost', async () => {
  const d = await load();
  const row = (no, meal, day) => d.plan.find((r) => r.bookingNumber === no && r.meal === meal && (!day || r.day === day));
  const b = row(early.bookingNumber, 'breakfast');
  assert.deepEqual(
    { day: b.day, time: b.time, people: [...b.people].sort(), heads: b.heads, amount: b.amount, place: b.place, mapUrl: b.mapUrl, work: `${b.start}–${b.end}` },
    { day: '2026-12-27', time: '08:00', people: ['Asha', 'Beena'], heads: 2, amount: 500, place: 'Kakkanad, Ernakulam', mapUrl: 'https://maps.app.goo.gl/early', work: '04:00–08:00' },
  );
  assert.equal(row('SF-2', 'lunch').time, '14:00');
  assert.equal(row('SF-7', 'snacks', '2026-12-29').time, '16:00', 'started in the snack hours, back after them');
  assert.equal(row('SF-7', 'dinner', '2026-12-29').time, '20:00');
  assert.deepEqual(row('SF-7', 'breakfast', '2026-12-30').people, ['Devi']);
  assert.equal(d.plan.some((r) => r.people.includes('Chitra') || r.people.includes('Ravi Driver')), false, 'no trial-only artist, no driver');
  assert.equal(d.plan.reduce((s, r) => s + r.amount, 0), d.totals.total - d.totals.requests);
});

await check('next month can be planned: its assigned works, their food, time and place', async () => {
  const r = await api('GET', '/?from=2027-01-01&to=2027-01-31', accounts.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.plan.length, 1);
  assert.deepEqual(
    { day: r.body.plan[0].day, meal: r.body.plan[0].meal, time: r.body.plan[0].time, heads: r.body.plan[0].heads, place: r.body.plan[0].place },
    { day: '2027-01-04', meal: 'breakfast', time: '09:00', heads: 2, place: 'Aluva, Ernakulam' },
  );
  assert.equal(r.body.totals.total, 500);
});

await check('the forecast: works from today on with no team count 2 people; it is in no one\'s total and goes when the team is assigned', async () => {
  const { todayIst, addDays } = await import(new URL('utils/istDate.js', root));
  const today = todayIst();
  const [d1, d2, last] = [addDays(today, 40), addDays(today, 41), addDays(today, 42)];
  const open1 = await work(d1, '05:00', '13:30'); // breakfast + lunch: 2 × ₹500
  await work(d1, '16:00', '21:00', { assignedStaff: [staff(asha, 'lead', 'Makeup')] }); // snack + dinner: ₹380 due
  await work(d2, '09:00', '12:00', { bookingItems: [{ service: 'Bridal', selectedDates: [d2], timeNotFixed: true }] }); // no time
  await work(d2, '05:00', '13:30', { status: 'postponed' });
  const read = async () => (await api('GET', `/?from=${d1}&to=${last}`, accounts.token)).body;
  let r = await read();
  const w = r.works.find((x) => x.bookingNumber === open1.bookingNumber);
  assert.deepEqual([w.staffing, w.foodCost, w.forecast.people, w.forecast.total], ['not_assigned', 0, 2, 1000]);
  assert.equal(r.works.filter((x) => x.forecast).length, 3, 'the assigned work has none');
  assert.equal(r.works.find((x) => x.day === d2 && x.status !== 'postponed').forecast.noteText, 'Time missing: food not known');
  assert.deepEqual([r.totals.total, r.totals.forecast.total, r.totals.forecast.works, r.totals.forecast.noTime, r.totals.forecast.people], [380, 1000, 1, 1, 2]);
  assert.deepEqual(r.people.map((p) => p.person), ['Asha'], 'nobody made up in By person');
  assert.equal(r.days.find((x) => x.day === d1).total, 380);
  assert.deepEqual(r.days.find((x) => x.day === d1).forecast, { heads: { breakfast: 2, lunch: 2, snacks: 0, dinner: 0 }, food: 1000 });
  assert.deepEqual(r.days.find((x) => x.day === last).forecast, { heads: { breakfast: 0, lunch: 0, snacks: 0, dinner: 0 }, food: 0 });
  assert.deepEqual(r.planForecast.map((x) => [x.meal, x.heads, x.amount]), [['breakfast', 2, 500], ['lunch', 2, 500]]);
  assert.equal(r.plan.every((x) => x.people.length > 0), true, 'the plan an older app reads has assigned people only');
  // the CRM puts the team on it: her food is due, the forecast is gone
  await Booking.updateOne({ _id: open1._id }, { $set: { assignedStaff: [staff(beena, 'lead', 'Hair')] } });
  r = await read();
  assert.deepEqual([r.totals.total, r.totals.forecast.total], [380 + 500, 0]);
  // a day already over: no forecast
  const past = addDays(today, -40);
  await work(past, '05:00', '13:30');
  const p = (await api('GET', `/?from=${past}&to=${past}`, accounts.token)).body;
  assert.equal(p.works[0].forecast, null);
  assert.equal(p.totals.forecast.total, 0);
});

await check('per person, per day and totals add up; quiet days are rows of zeros', async () => {
  const d = await load();
  const asha2 = d.people.find((p) => p.person === 'Asha');
  assert.equal(asha2.total, 250 + 250 + 100 + 280);
  assert.equal(d.totals.total, 250 * 2 + 250 + 380 + 250);
  assert.deepEqual(d.days.map((x) => x.day), ['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31']);
  assert.equal(d.days.find((x) => x.day === '2026-12-31').total, 0);
  assert.equal(d.days.find((x) => x.day === '2026-12-27').heads.breakfast, 2);
  assert.deepEqual(d.rates, { breakfast: 250, lunch: 250, snacks: 100, dinner: 280 });
});

await check('Finance changes the travel time: back later → more meals', async () => {
  const bad = await api('PUT', '/rules', accounts.token, { lunchCutoff: '1 PM' });
  assert.equal(bad.status, 400);
  assert.equal((await api('PUT', '/rules', artist.token, { travelMinutes: 30 })).status, 403);
  const ok = await api('PUT', '/rules', accounts.token, { travelMinutes: 30 });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.rules.travelMinutes, 30);
  assert.equal(ok.body.updatedByName, 'accounts');
  const d = await load();
  // SF-1 ends 08:00 → back 08:30 (no change); SF-7 day 2 ends 12:30 → back 13:00 → lunch for Devi
  assert.equal(jobOf(d, 'Devi', 'SF-7').back, '13:00');
  assert.deepEqual(d.jobs.find((j) => j.person === 'Devi' && j.day === '2026-12-30').meals, { breakfast: 250, lunch: 250, snacks: 0, dinner: 0 });
  assert.equal((await api('PUT', '/rules', accounts.token, { travelMinutes: 0 })).status, 200);
});

await check('a request outside the rules counts only once approved', async () => {
  const noReason = await api('POST', '/requests', accounts.token, { employeeId: String(beena._id), day: '2026-12-28', meal: 'dinner' });
  assert.equal(noReason.status, 400);
  const made = await api('POST', '/requests', accounts.token, { employeeId: String(beena._id), day: '2026-12-28', meal: 'dinner', reason: 'Client delayed; back at 22:00' });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(made.body.amount, 280, 'the dinner rate by default');
  assert.equal(made.body.person, 'Beena');
  let d = await load();
  assert.equal(d.totals.requestsWaiting, 1);
  assert.equal(d.people.find((p) => p.person === 'Beena').requests, 0, 'waiting: not counted');
  const ok = await api('PUT', `/requests/${made.body.id}`, accounts.token, { status: 'approved', note: 'Checked with the team' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.decidedByName, 'accounts');
  d = await load();
  assert.equal(d.people.find((p) => p.person === 'Beena').requests, 280);
  assert.equal(d.days.find((x) => x.day === '2026-12-28').requests, 280);
  assert.equal((await api('DELETE', `/requests/${made.body.id}`, accounts.token)).status, 409, 'a decided request is not deleted');
  assert.equal((await api('PUT', `/requests/${made.body.id}`, accounts.token, { status: 'pending' })).status, 200);
  assert.equal((await api('DELETE', `/requests/${made.body.id}`, accounts.token)).status, 200);
  assert.equal((await api('POST', '/requests', artist.token, { person: 'X', day: '2026-12-28', meal: 'lunch', reason: 'r' })).status, 403);
  const other = await api('POST', '/requests', accounts.token, { person: 'Outside helper', day: '2026-12-28', meal: 'other', reason: 'Tea for the crew' });
  assert.equal(other.status, 400, '"other" needs an amount');
});

// ── the split-up: who leads, why, and an amount changed by hand ─────────────────────────────────────────────────────────────────
const SPLIT = '2026-11-20';
const split = await work(SPLIT, '04:30', '08:30', { assignedStaff: [staff(asha, 'lead', 'Makeup'), staff(beena, 'assistant', 'Hair'), staff(chitra, 'assistant', 'Hair')] });
const splitDay = async (token = accounts.token) => (await api('GET', `?from=${SPLIT}&to=${SPLIT}`, token)).body;
const id = (e) => String(e._id);
const amountBody = (over = {}) => ({ bookingId: id(split), day: SPLIT, meal: 'breakfast', personKeys: [id(beena)], amount: 100, reason: 'the client gave food', ...over });

await check('the lead of the work, and the amount of the rules for each meal', async () => {
  const r = await splitDay();
  assert.deepEqual(r.jobs.map((j) => [j.person, j.lead, j.ruleAmounts]), [['Asha', true, { breakfast: 250 }], ['Beena', false, { breakfast: 250 }], ['Chitra', false, { breakfast: 250 }]]);
  assert.deepEqual([r.works[0].foodCost, r.works[0].check, r.totals.total], [750, [], 750]);
});

await check('Accounts types another amount with a reason: the work, the person and the totals follow; who and when is kept', async () => {
  const put = await api('PUT', '/amount', accounts.token, amountBody());
  assert.deepEqual([put.status, put.body.changed], [200, 1]);
  const r = await splitDay();
  const j = r.jobs.find((x) => x.person === 'Beena');
  assert.deepEqual([j.total, j.ruleAmounts.breakfast, j.changed.breakfast.reason, j.changed.breakfast.byName], [100, 250, 'the client gave food', 'accounts']);
  assert.deepEqual([r.works[0].foodCost, r.totals.breakfast, r.people.find((p) => p.person === 'Beena').total, r.plan[0].amount], [600, 600, 100, 600]);
  assert.equal(await mongoose.connection.collection('foodamountchanges').countDocuments(), 1);
});

await check('the same for several people at once; then back to the rules, with the log kept', async () => {
  const keys = [id(asha), id(beena), id(chitra)];
  assert.equal((await api('PUT', '/amount', accounts.token, amountBody({ personKeys: keys, amount: 150, reason: 'light food' }))).body.changed, 3);
  assert.equal((await splitDay()).works[0].foodCost, 450);
  assert.equal((await api('PUT', '/amount', accounts.token, amountBody({ personKeys: keys, amount: null, reason: '' }))).body.changed, 3);
  const r = await splitDay();
  assert.deepEqual([r.works[0].foodCost, r.jobs.map((j) => Object.keys(j.changed).length)], [750, [0, 0, 0]]);
  assert.deepEqual(r.jobs.find((j) => j.person === 'Beena').changeLog.map((h) => h.amount), [null, 150, 100]);
});

await check('refused: no reason, a wrong amount, the same amount, a meal not given there, a stranger, another day', async () => {
  const no = async (over, status = 400) => assert.equal((await api('PUT', '/amount', accounts.token, amountBody(over))).status, status, JSON.stringify(over));
  await no({ reason: '  ' });
  for (const amount of [-1, 100001, 'abc', undefined, '100']) await no({ amount });
  await no({ amount: 250 });
  await no({ amount: null });
  await no({ meal: 'other' });
  await no({ meal: 'dinner' }, 409);
  await no({ personKeys: [id(devi)] }, 409);
  await no({ personKeys: [] });
  await no({ personKeys: [{ $gt: '' }] }, 409);
  await no({ bookingId: 'x' });
  await no({ day: '2026-11-21' }, 409);
  assert.equal((await splitDay()).works[0].foodCost, 750);
});

await check('who may change it: Accounts and the Accounts dashboard permission; the CEO reads only, artists and others nothing', async () => {
  assert.equal((await api('PUT', '/amount', manager.token, amountBody({ amount: 90 }))).status, 200);
  for (const who of [ceo, artist, noPerm]) assert.equal((await api('PUT', '/amount', who.token, amountBody({ amount: 10 }))).status, 403);
  assert.equal((await api('PUT', '/amount', null, amountBody())).status, 401);
  const r = await splitDay(ceo.token);
  assert.equal(r.jobs.find((j) => j.person === 'Beena').changed.breakfast.amount, 90);
});

await check('the work moves to 7 am: the typed amount is not used and the work is marked; it can be taken off', async () => {
  await Booking.updateOne({ _id: split._id }, { $set: { serviceStart: ist(SPLIT, '07:00'), serviceEnd: ist(SPLIT, '11:00') } });
  let r = await splitDay();
  assert.deepEqual([r.works[0].foodCost, r.works[0].check, r.jobs.find((j) => j.person === 'Beena').unusedChanges], [0, ['change_unused'], ['breakfast']]);
  assert.equal((await api('PUT', '/amount', accounts.token, amountBody({ amount: null, reason: '' }))).status, 200);
  r = await splitDay();
  assert.deepEqual(r.works[0].check, []);
});

server.close();
await mongoose.connection.dropDatabase();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
