// End-to-end check of the FOOD LIMIT CHECKS (Accounts → Artist Expenses → Food): meal by team, full day per person,
// team per day — the panel endpoint and the list's ?foodLimit= / ?withFoodCheck=.
// Against a THROWAWAY local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything else, and drops
// its database first):
//
//   mkdir -p /tmp/food-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/food-e2e --fork --logpath /tmp/food-e2e/log
//   node tests/e2e/food-limits.e2e.mjs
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
await mongoose.connect('mongodb://127.0.0.1:27099/food_limits_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const Employee = await imp('models/Employee.js');
const Booking = await imp('models/Booking.js');
const Expense = await imp('models/Expense.js');
const FoodAllowance = await imp('models/FoodAllowance.js');
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/expenses', await imp('routes/expenseRoutes.js'));
app.use('/api/food-allowances', await imp('routes/foodAllowanceRoutes.js'));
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

// ── people, works, allowances ──────────────────────────────────────────
const emp = (name) => Employee.create({ name, type: 'in-house', artistRole: 'artist', phone: '9895000001', category: 'creative', department: 'Creative', role: 'Makeup Artist' });
const asha = await emp('Asha');
const beena = await emp('Beena');
const mkUser = async (key, role, employeeId) => {
  const user = await User.create({ name: key, email: `${key}@e2e.test`, password: 'secret123', role, employeeId });
  return { user, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const ashaU = await mkUser('asha', 'artist', asha._id);
const accounts = await mkUser('accounts', 'accounts');

const ist = (day, hhmm) => new Date(`${day}T${hhmm}:00+05:30`);
const staff = (e, roleType) => ({ employeeId: e._id, artistName: e.name, roleType });
const work = (num, day, from, to, assignedStaff) =>
  Booking.create({ bookingNumber: num, customerName: `Bride ${num}`, service: 'Bridal', bookingDate: ist(day, '00:00'), selectedDates: [day], serviceStart: ist(day, from), serviceEnd: ist(day, to), totalPrice: 50000, status: 'confirmed', address: 'Venue', assignedStaff });
// 20 Dec: Asha (lead) + Beena on one work; 21 Dec: Asha alone; 22 Dec: no work for Beena
const w1 = await work('W1', '2026-12-20', '09:00', '19:00', [staff(asha, 'lead'), staff(beena, 'assistant')]);
const w2 = await work('W2', '2026-12-21', '15:00', '21:00', [staff(asha, 'lead')]);
for (const [meal, amountPerHead] of [['breakfast', 150], ['lunch', 250], ['snacks', 100], ['dinner', 280]]) await FoodAllowance.create({ meal, amountPerHead });

const bill = (e, b, day, hhmm, amount, meals, extra = {}) =>
  Expense.create({ employeeId: e._id, bookingId: b?._id ?? null, category: 'food', workType: 'bridal', amount, date: ist(day, hhmm), meals, status: 'pending', ...extra });
const lunch = await bill(asha, w1, '2026-12-20', '13:30', 570, ['lunch']); // 2 × 250 = 500 → over 70 (35 a head)
const dinner = await bill(beena, w1, '2026-12-20', '20:00', 600, ['dinner']); // 2 × 280 = 560 → over 40
const breakfast = await bill(asha, w1, '2026-12-20', '08:00', 200, ['breakfast'], { status: 'verified' }); // 300 → within
const late = await bill(asha, w2, '2026-12-21', '21:30', 900, ['dinner']); // 280 → over 620; her day 900 > 780
const loose = await bill(beena, null, '2026-12-22', '13:00', 300, ['lunch']); // no work: hers alone, 300 ≤ 780
const rejected = await bill(asha, w1, '2026-12-20', '16:30', 5000, ['snacks'], { status: 'rejected' });
// model-shoot food IS checked (2026-12-24): under no work, it counts in her own day — Beena's 20 Dec = 685 (team share) + 400 = 1,085 > 780
const shoot = await bill(beena, null, '2026-12-20', '12:00', 400, ['lunch'], { workType: 'model_shoot' });
const RANGE = 'from=2026-12-01&to=2026-12-31';
const idsOf = (items) => items.map((i) => String(i._id)).sort();
const sorted = (...docs) => docs.map((d) => String(d._id)).sort();

// ── the panel ──────────────────────────────────────────────────────────
await check('food-check: the day limit is the meals added up (₹780) when no full-day figure is set', async () => {
  const r = await api('GET', `/expenses/food-check?${RANGE}`, accounts.token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.dayLimit, { amount: 780, source: 'meals' });
  assert.equal(r.body.from, '2026-12-01');
  assert.equal(r.body.truncated, false);
});

await check('food-check totals: rejected food left out, model-shoot food in; three meal pools over', async () => {
  const r = await api('GET', `/expenses/food-check?${RANGE}`, accounts.token);
  const t = r.body.totals;
  assert.equal(t.entries, 6);
  assert.equal(t.food, 570 + 600 + 200 + 900 + 300 + 400);
  assert.equal(t.mealOver.count, 3);
  assert.equal(t.mealOver.amount, 70 + 40 + 620);
  assert.equal(t.entriesOver, 4, 'the lunch, the dinner, the late dinner and the model-shoot lunch (her day)');
  assert.equal(t.notPlaced, 0, 'the loose lunch is judged on her own day');
});

await check('food-check: team per day — 20 Dec within (1,370 of 2 × 780), 21 Dec over by 120', async () => {
  const r = await api('GET', `/expenses/food-check?${RANGE}`, accounts.token);
  const byDay = Object.fromEntries(r.body.teamDays.map((t) => [t.dayKey, t]));
  assert.equal(byDay['2026-12-20'].heads, 2);
  assert.equal(byDay['2026-12-20'].food, 1370);
  assert.equal(byDay['2026-12-20'].limit, 1560);
  assert.equal(byDay['2026-12-20'].status, 'within');
  assert.equal(byDay['2026-12-20'].lead, 'Asha');
  assert.deepEqual(byDay['2026-12-20'].people.sort(), ['Asha', 'Beena']);
  assert.equal(byDay['2026-12-21'].over, 120);
  assert.equal(r.body.teamDays[0].dayKey, '2026-12-21', 'the most over first');
  assert.equal(r.body.totals.teamDays.over, 1);
});

await check('food-check: full day per person — her share of the team food, plus food under no work', async () => {
  const r = await api('GET', `/expenses/food-check?${RANGE}`, accounts.token);
  const p = Object.fromEntries(r.body.personDays.map((d) => [`${d.name}|${d.dayKey}`, d]));
  assert.equal(p['Asha|2026-12-20'].share, 685);
  assert.equal(p['Beena|2026-12-20'].share, 685 + 400, 'her team share + her model-shoot lunch');
  assert.equal(p['Beena|2026-12-20'].over, 305);
  assert.equal(p['Asha|2026-12-21'].share, 900);
  assert.equal(p['Asha|2026-12-21'].over, 120);
  assert.equal(p['Beena|2026-12-22'].share, 300);
  assert.equal(p['Beena|2026-12-22'].status, 'within');
  assert.equal(r.body.totals.personDays.over, 2);
});

await check('food-check ?employeeId= narrows to her bills, her days and the teams she was on', async () => {
  const r = await api('GET', `/expenses/food-check?${RANGE}&employeeId=${beena._id}`, accounts.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.totals.entries, 3);
  assert.equal(r.body.totals.food, 1300);
  assert.deepEqual(r.body.teamDays.map((t) => t.dayKey), ['2026-12-20']);
  assert.deepEqual(r.body.personDays.map((d) => d.dayKey).sort(), ['2026-12-20', '2026-12-22']);
});

await check('food-check is for those who approve: an artist gets 403; bad dates 400', async () => {
  assert.equal((await api('GET', `/expenses/food-check?${RANGE}`, ashaU.token)).status, 403);
  assert.equal((await api('GET', '/expenses/food-check?from=2026-13-01', accounts.token)).status, 400);
});

// ── the list ───────────────────────────────────────────────────────────
await check('list ?withFoodCheck=1: each food bill carries its check', async () => {
  const r = await api('GET', `/expenses?page=1&limit=50&${RANGE}&category=food&withFoodCheck=1&withWorks=1`, accounts.token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const by = Object.fromEntries(r.body.items.map((i) => [String(i._id), i.foodCheck]));
  assert.equal(by[String(lunch._id)].status, 'over');
  assert.deepEqual(by[String(lunch._id)].flags, ['meal']);
  assert.equal(by[String(lunch._id)].meal.overPerHead, 35);
  assert.equal(by[String(lunch._id)].meal.allowed, 500);
  assert.equal(by[String(lunch._id)].teamDay.status, 'within');
  assert.equal(by[String(lunch._id)].personDay.share, 685);
  assert.deepEqual(by[String(late._id)].flags, ['meal', 'team_day', 'person_day']);
  assert.equal(by[String(breakfast._id)].status, 'within');
  assert.equal(by[String(rejected._id)].status, 'not_checked');
  assert.equal(by[String(rejected._id)].reason, 'rejected');
  assert.equal(by[String(shoot._id)].status, 'over');
  assert.deepEqual(by[String(shoot._id)].flags, ['person_day']);
  assert.ok(r.body.items.every((i) => i.allocation !== undefined || i.category !== 'food'), 'withWorks still attaches the placement');
});

await check('list ?foodLimit=over: only the bills over a limit — paging and totals follow', async () => {
  const r = await api('GET', `/expenses?page=1&limit=2&${RANGE}&category=food&foodLimit=over&summary=1`, accounts.token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.totalItems, 4);
  assert.equal(r.body.totalPages, 2);
  assert.equal(r.body.items.length, 2);
  const all = await api('GET', `/expenses?page=1&limit=20&${RANGE}&foodLimit=over`, accounts.token);
  assert.deepEqual(idsOf(all.body.items), sorted(lunch, dinner, late, shoot));
  assert.equal(r.body.summary.shown.count, 4);
  assert.equal(r.body.summary.shown.amount, 570 + 600 + 900 + 400);
});

await check('list ?foodLimit=within / unchecked', async () => {
  const within = await api('GET', `/expenses?page=1&limit=20&${RANGE}&foodLimit=within`, accounts.token);
  assert.deepEqual(idsOf(within.body.items), sorted(breakfast, loose));
  const unchecked = await api('GET', `/expenses?page=1&limit=20&${RANGE}&foodLimit=unchecked`, accounts.token);
  assert.deepEqual(idsOf(unchecked.body.items), sorted(rejected));
  // with a status filter on top
  const pendingOver = await api('GET', `/expenses?page=1&limit=20&${RANGE}&foodLimit=over&status=pending`, accounts.token);
  assert.equal(pendingOver.body.totalItems, 4);
  const verifiedOver = await api('GET', `/expenses?page=1&limit=20&${RANGE}&foodLimit=over&status=verified`, accounts.token);
  assert.equal(verifiedOver.body.totalItems, 0);
});

await check('list: a bad ?foodLimit= is 400; an artist\'s ?foodLimit= is ignored (her own bills, no checks)', async () => {
  assert.equal((await api('GET', `/expenses?page=1&${RANGE}&foodLimit=maybe`, accounts.token)).status, 400);
  const r = await api('GET', `/expenses?page=1&limit=20&${RANGE}&foodLimit=over&withFoodCheck=1`, ashaU.token);
  assert.equal(r.status, 200);
  assert.deepEqual(idsOf(r.body.items), sorted(lunch, breakfast, late, rejected));
  assert.ok(r.body.items.every((i) => i.foodCheck === undefined));
});

await check('list export=1 honours ?foodLimit=', async () => {
  const r = await api('GET', `/expenses?export=1&${RANGE}&foodLimit=over&withFoodCheck=1`, accounts.token);
  assert.equal(r.status, 200);
  assert.deepEqual(idsOf(r.body.items), sorted(lunch, dinner, late, shoot));
  assert.ok(r.body.items.every((i) => i.foodCheck?.status === 'over'));
});

// ── a full-day figure set by Accounts ──────────────────────────────────
await check('Accounts sets a full-day limit (₹700): it replaces the meals added up', async () => {
  const add = await api('POST', '/food-allowances', accounts.token, { meal: 'full_day', amountPerHead: 700 });
  assert.equal(add.status, 201, JSON.stringify(add.body));
  const again = await api('POST', '/food-allowances', accounts.token, { meal: 'full_day', amountPerHead: 650 });
  assert.equal(again.status, 409, 'one active full-day figure for the same dates');
  const list = await api('GET', '/food-allowances', accounts.token);
  const meals = (list.body.items ?? list.body).map((x) => x.meal);
  assert.equal(meals[meals.length - 1], 'full_day', 'listed after the meals');
  const r = await api('GET', `/expenses/food-check?${RANGE}`, accounts.token);
  assert.deepEqual(r.body.dayLimit, { amount: 700, source: 'set' });
  const day20 = r.body.teamDays.find((t) => t.dayKey === '2026-12-20');
  assert.equal(day20.limit, 1400);
  assert.equal(day20.status, 'within');
  const asha21 = r.body.personDays.find((d) => d.name === 'Asha' && d.dayKey === '2026-12-21');
  assert.equal(asha21.over, 200);
});

await check('an over-the-day team: the bills of that day are flagged even when their meal is within', async () => {
  await FoodAllowance.updateOne({ meal: 'full_day' }, { amountPerHead: 600 }); // 2 × 600 = 1,200 < 1,370
  const r = await api('GET', `/expenses?page=1&limit=50&${RANGE}&withFoodCheck=1`, accounts.token);
  const b = r.body.items.find((i) => String(i._id) === String(breakfast._id)).foodCheck;
  assert.equal(b.meal.status, 'within');
  assert.equal(b.teamDay.status, 'over');
  assert.equal(b.teamDay.over, 170);
  assert.deepEqual(b.flags, ['team_day', 'person_day']);
  assert.equal(b.status, 'over');
});

noOutside();
console.log(`\n${pass} passed, ${failures.length} failed`);
await mongoose.connection.dropDatabase();
await mongoose.disconnect();
server.close();
process.exit(failures.length === 0 ? 0 : 1);
