// End-to-end check of WHO MAY PUT A BILL UNDER A WORK, and EACH MEAL ONCE (the user, 2026-12-24; utils/workBillRule.js):
//   "the morning work was finished, then that day the other team can't add the expense under the work into breakfast".
// Against a THROWAWAY local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything else, and drops its
// database first):
//
//   mkdir -p /tmp/exp-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/exp-e2e --fork --logpath /tmp/exp-e2e/log
//   node tests/e2e/work-bill-rule.e2e.mjs
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
// NOTHING leaves this machine: every outbound key is blanked (the code loads the real .env, which never overrides a set variable)
for (const k of [
  'NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY',
  'CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'DROPBOX_ACCESS_TOKEN', 'DROPBOX_REFRESH_TOKEN', 'DROPBOX_APP_KEY',
  'DROPBOX_APP_SECRET', 'FIREBASE_SERVICE_ACCOUNT', 'GOOGLE_APPLICATION_CREDENTIALS', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL',
]) {
  process.env[k] = '';
}
await mongoose.connect('mongodb://127.0.0.1:27099/work_bill_rule_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const Employee = await imp('models/Employee.js');
const Expense = await imp('models/Expense.js');
const Booking = await imp('models/Booking.js');
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/expenses', await imp('routes/expenseRoutes.js'));
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;
const noOutside = () => {
  for (const k of ['CLOUDINARY_API_SECRET', 'NODEMAILER_PASS', 'DROPBOX_REFRESH_TOKEN']) assert.equal(process.env[k], '', `SAFETY: ${k} must stay blank`);
  assert.equal(process.env.JWT_SECRET, 'e2e-secret', 'SAFETY: the live .env was loaded over the test settings');
};
noOutside();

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

// ── one day, two works: the MORNING work by Asha + Beena, the EVENING work by Chitra ──
const emp = (name) => Employee.create({ name, type: 'in-house', artistRole: 'artist', phone: '9895000001', category: 'creative', department: 'Creative', role: 'Makeup Artist' });
const [asha, beena, chitra] = [await emp('Asha'), await emp('Beena'), await emp('Chitra')];
const mkUser = async (key, role, employeeId) => {
  const user = await User.create({ name: key, email: `${key}@e2e.test`, password: 'secret123', role, employeeId });
  return { user, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const [ashaU, beenaU, chitraU] = [await mkUser('asha', 'artist', asha._id), await mkUser('beena', 'artist', beena._id), await mkUser('chitra', 'artist', chitra._id)];
const accounts = await mkUser('accounts', 'accounts');
// a day a few days back: an artist logs bills of the last 7 days only (utils/expenseRules.js)
const { todayIst, addDays } = await import(new URL('utils/istDate.js', root));
const DAY = addDays(todayIst(), -3);
const DAY_LABEL = new Date(`${DAY}T12:00:00+05:30`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
const ist = (hhmm, day = DAY) => new Date(`${day}T${hhmm}:00+05:30`);
const work = (num, from, to, staff) => Booking.create({
  bookingNumber: num, customerName: `Bride ${num}`, service: 'Bridal', bookingDate: ist('00:00'), selectedDates: [DAY],
  serviceStart: ist(from), serviceEnd: ist(to), totalPrice: 50000, status: 'confirmed', address: 'Venue',
  assignedStaff: staff.map(([e, roleType]) => ({ employeeId: e._id, artistName: e.name, roleType })),
});
const morning = await work('AM-1', '07:00', '11:00', [[asha, 'lead'], [beena, 'assistant']]);
const evening = await work('PM-1', '16:00', '21:00', [[chitra, 'lead']]);
// each bill its own photo: one photo can't be on two bills (2026-12-24)
let billNo = 0;
const newBill = () => `https://res.cloudinary.com/e2e/image/upload/bill-${++billNo}.jpg`;
const food = (token, body) => api('POST', '/expenses', token, { category: 'food', workType: 'bridal', receiptImage: newBill(), ...body });

await check('the other team cannot put its breakfast under the morning work (the user\'s example)', async () => {
  const r = await food(chitraU.token, { bookingId: String(morning._id), meals: ['breakfast'], amount: 300, date: ist('08:30').toISOString() });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.code, 'not_on_team');
  assert.equal(r.body.message, `Chitra wasn't on this work's team on ${DAY_LABEL}. Put the bill under her own work.`);
  assert.equal(await Expense.countDocuments({ employeeId: chitra._id }), 0);
});

await check('nor can Accounts file it for her there — nor any other bill (travel) under a work she was not on', async () => {
  const r = await api('POST', '/expenses', accounts.token, { employeeId: String(chitra._id), bookingId: String(morning._id), category: 'food', meals: ['breakfast'], amount: 300, date: ist('08:30').toISOString() });
  assert.equal(r.body.code, 'not_on_team');
  const travel = await api('POST', '/expenses', chitraU.token, { bookingId: String(morning._id), category: 'travel', amount: 200, date: ist('06:00').toISOString(), receiptImage: newBill() });
  assert.equal(travel.status, 400);
  assert.equal(travel.body.code, 'not_on_team');
  const own = await food(chitraU.token, { bookingId: String(evening._id), meals: ['dinner'], amount: 400, date: ist('20:00').toISOString() });
  assert.equal(own.status, 201, 'under her own work: fine');
});

let ashaBreakfast;
await check('the morning team bills breakfast once; a second breakfast under the work is refused, naming the first', async () => {
  const first = await food(ashaU.token, { bookingId: String(morning._id), meals: ['breakfast'], amount: 600, date: ist('07:30').toISOString() });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  ashaBreakfast = first.body._id;
  const second = await food(beenaU.token, { bookingId: String(morning._id), meals: ['breakfast'], amount: 250, date: ist('07:45').toISOString() });
  assert.equal(second.status, 400);
  assert.equal(second.body.code, 'meal_billed');
  assert.equal(second.body.message, `Breakfast for this work on ${DAY_LABEL} is already billed (₹600 by Asha). Add to that bill instead.`);
  const lunch = await food(beenaU.token, { bookingId: String(morning._id), meals: ['lunch'], amount: 500, date: ist('12:30').toISOString() });
  assert.equal(lunch.status, 201, 'another meal is fine');
});

await check('leaving the work on automatic does not get round it: the time puts it under the morning work, already billed', async () => {
  const r = await food(beenaU.token, { meals: ['breakfast'], amount: 250, date: ist('07:45').toISOString() });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.code, 'meal_billed');
  const combined = await food(beenaU.token, { meals: ['breakfast', 'snacks'], amount: 350, date: ist('08:00').toISOString() });
  assert.equal(combined.body.code, 'meal_billed', 'any one meal of a combined bill already billed');
});

await check('a rejected breakfast no longer counts: the meal can be billed again', async () => {
  assert.equal((await api('PUT', `/expenses/${ashaBreakfast}/verify`, accounts.token, { status: 'rejected' })).status, 200);
  const r = await food(beenaU.token, { bookingId: String(morning._id), meals: ['breakfast'], amount: 250, date: ist('07:45').toISOString() });
  assert.equal(r.status, 201, JSON.stringify(r.body));
});

await check('editing: moving a bill onto a meal already billed is refused; changing only the notes or amount of a bill is not', async () => {
  const lunch = await Expense.findOne({ employeeId: beena._id, meals: 'lunch' });
  const onto = await api('PUT', `/expenses/${lunch._id}`, beenaU.token, { meals: ['breakfast'] });
  assert.equal(onto.status, 400);
  assert.equal(onto.body.code, 'meal_billed');
  assert.equal(onto.body.message.startsWith(`Breakfast for this work on ${DAY_LABEL}`), true);
  // an older duplicate (from before the rule) can still be edited for its notes / amount
  const old = await Expense.create({ employeeId: asha._id, bookingId: morning._id, category: 'food', meals: ['lunch'], meal: 'lunch', amount: 90, date: ist('12:40'), receiptImage: newBill() });
  const notes = await api('PUT', `/expenses/${old._id}`, ashaU.token, { notes: 'tea too', amount: 95, bookingId: String(morning._id), meals: ['lunch'], date: ist('12:40').toISOString() });
  assert.equal(notes.status, 200, JSON.stringify(notes.body));
  const chitraDinner = await Expense.findOne({ employeeId: chitra._id });
  const move = await api('PUT', `/expenses/${chitraDinner._id}`, chitraU.token, { bookingId: String(morning._id) });
  assert.equal(move.body.code, 'not_on_team', 'nor moved under a work she was not on');
});

noOutside();
console.log(`\n${pass} passed, ${failures.length} failed`);
await mongoose.connection.dropDatabase();
await mongoose.disconnect();
server.close();
process.exit(failures.length === 0 ? 0 : 1);
