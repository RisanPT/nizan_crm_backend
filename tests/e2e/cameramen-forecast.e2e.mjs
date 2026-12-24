// End-to-end check of (1) the CAMERAMAN on an artist's food bill — the list, saving, the team limit when saving, the meal hint,
// the Food tab checks and By work — and (2) the Finance Head FORECAST (money expected in and out over days still to come).
// Against a THROWAWAY local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything else, and drops its
// database first):
//
//   mkdir -p /tmp/cam-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/cam-e2e --fork --logpath /tmp/cam-e2e/log
//   node tests/e2e/cameramen-forecast.e2e.mjs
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
await mongoose.connect('mongodb://127.0.0.1:27099/cameramen_forecast_e2e');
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
const MarketingShoot = await imp('models/MarketingShoot.js');
const Purchase = await imp('models/Purchase.js');
const Subscription = await imp('models/Subscription.js');
const TaxFiling = await imp('models/TaxFiling.js');
const Salary = await imp('models/Salary.js');
const { MarketingRole, MarketingTeamMember, MarketingMemberRole } = await import(new URL('models/MarketingEod.js', root));
const { todayIst, addDays } = await import(new URL('utils/istDate.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/expenses', await imp('routes/expenseRoutes.js'));
app.use('/api/finance-head', await imp('routes/financeHeadRoutes.js'));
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

// ── people, the Marketing team, a work ─────────────────────────────────
const emp = (name) => Employee.create({ name, type: 'in-house', artistRole: 'artist', phone: '9895000001', category: 'creative', department: 'Creative', role: 'Makeup Artist' });
const asha = await emp('Asha');
const beena = await emp('Beena');
const mkUser = async (key, role, employeeId) => {
  const user = await User.create({ name: key, email: `${key}@e2e.test`, password: 'secret123', role, employeeId });
  return { user, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const ashaU = await mkUser('asha', 'artist', asha._id);
const accounts = await mkUser('accounts', 'accounts');
const fh = await mkUser('fh', 'finance_head');

const month = todayIst().slice(0, 7);
const roleOf = async (name) => MarketingRole.create({ name });
const [videoRole, editHead] = [await roleOf('Videographer and Photographer'), await roleOf('Video Editing Head')];
const member = async (name, role, extra = {}) => {
  const m = await MarketingTeamMember.create({ name, shortName: name, ...extra });
  await MarketingMemberRole.create({ memberId: m._id, roleId: role._id, fromMonth: '2026-01' });
  return m;
};
const shahada = await member('Shahada', videoRole);
const ashique = await member('Ashique', editHead);
await member('Gone Guy', videoRole, { isActive: false });

const ist = (day, hhmm) => new Date(`${day}T${hhmm}:00+05:30`);
const DAY = '2026-12-20';
const w1 = await Booking.create({
  bookingNumber: 'W1', customerName: 'Bride W1', service: 'Bridal', bookingDate: ist(DAY, '00:00'), selectedDates: [DAY],
  serviceStart: ist(DAY, '09:00'), serviceEnd: ist(DAY, '19:00'), totalPrice: 50000, status: 'confirmed', address: 'Venue',
  assignedStaff: [{ employeeId: asha._id, artistName: 'Asha', roleType: 'lead' }, { employeeId: beena._id, artistName: 'Beena', roleType: 'assistant' }],
});
for (const [meal, amountPerHead] of [['breakfast', 150], ['lunch', 250], ['snacks', 100], ['dinner', 280]]) await FoodAllowance.create({ meal, amountPerHead });
const RANGE = 'from=2026-12-01&to=2026-12-31';

// ── 1. the cameraman ───────────────────────────────────────────────────
await check('cameramen list: active Marketing videographers / photographers only', async () => {
  const r = await api('GET', '/expenses/cameramen', ashaU.token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.map((c) => c.name), ['Shahada']);
  assert.equal(r.body[0].memberId, String(shahada._id));
  assert.equal(r.body[0].role, 'Videographer and Photographer');
});

// Proof he went (audit 2026-12-24): a cameraman counts as a head only when a Marketing shoot that day lists him in its crew (or once
// Accounts approves the bill). No shoot yet: he is named, not counted.
await check('no shoot lists him that day: named on the form, not counted (shown as not counted)', async () => {
  const q = `at=${encodeURIComponent(ist(DAY, '13:30').toISOString())}&meal=lunch&employeeId=${asha._id}&bookingId=${w1._id}&cameramen=${shahada._id}`;
  const r = await api('GET', `/expenses/meal-preview?${q}`, accounts.token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.team.heads, 2);
  assert.deepEqual(r.body.team.uncountedCameramen, ['Shahada']);
});
// the day's shoot, with him in the crew — from here on he counts
await MarketingShoot.create({ title: 'Bride W1 content', shootDate: DAY, bookingId: w1._id, crew: [{ memberId: shahada._id, name: 'Shahada', role: 'Videographer' }] });

let lunchId;
await check('a lunch with the cameraman: he is a head — 3 × ₹250 = ₹750, so ₹700 is within (₹500 without him)', async () => {
  const r = await api('POST', '/expenses', accounts.token, {
    employeeId: String(asha._id), bookingId: String(w1._id), category: 'food', meals: ['lunch'], amount: 700,
    date: ist(DAY, '13:30').toISOString(), cameramen: [String(shahada._id)],
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  lunchId = r.body._id;
  assert.deepEqual(r.body.cameramen.map((c) => [c.name, c.onShoot]), [['Shahada', true]]);
  assert.equal(r.body.limitCheck.heads, 3);
  assert.equal(r.body.limitCheck.limit, 750);
  assert.equal(r.body.limitCheck.status, 'within');
});

await check('only someone from the list can be named; a bill that is not food names nobody', async () => {
  const bad = await api('POST', '/expenses', accounts.token, {
    employeeId: String(asha._id), category: 'food', meals: ['dinner'], amount: 100, date: ist(DAY, '20:00').toISOString(), cameramen: [String(ashique._id)],
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.message, 'Choose the cameraman from the list.');
  const fuel = await api('POST', '/expenses', accounts.token, {
    employeeId: String(asha._id), category: 'fuel', amount: 100, date: ist(DAY, '20:00').toISOString(), cameramen: [String(shahada._id)],
  });
  assert.equal(fuel.status, 201, JSON.stringify(fuel.body));
  assert.deepEqual(fuel.body.cameramen, []);
});

await check('the meal hint counts a cameraman picked on the form (?cameramen=)', async () => {
  const q = `at=${encodeURIComponent(ist(DAY, '20:00').toISOString())}&meal=dinner&employeeId=${asha._id}&bookingId=${w1._id}`;
  const without = await api('GET', `/expenses/meal-preview?${q}`, accounts.token);
  assert.equal(without.status, 200, JSON.stringify(without.body));
  assert.equal(without.body.team.heads, 2);
  const withHim = await api('GET', `/expenses/meal-preview?${q}&cameramen=${shahada._id}`, accounts.token);
  assert.equal(withHim.body.team.heads, 3);
  assert.equal(withHim.body.team.limit, 840);
  assert.deepEqual(withHim.body.team.uncountedCameramen, []);
  // the lunch already names him: the lunch pool's limit counts him without asking
  const lunchQ = `at=${encodeURIComponent(ist(DAY, '14:00').toISOString())}&meal=lunch&employeeId=${beena._id}&bookingId=${w1._id}`;
  assert.equal((await api('GET', `/expenses/meal-preview?${lunchQ}`, accounts.token)).body.team.heads, 3);
});

await check('the Food tab checks: he joins the team (3 heads), with his own day share', async () => {
  const r = await api('GET', `/expenses/food-check?${RANGE}`, accounts.token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const team = r.body.teamDays.find((t) => t.dayKey === DAY);
  assert.equal(team.heads, 3);
  assert.deepEqual([...team.people].sort(), ['Asha', 'Beena', 'Shahada']);
  assert.equal(team.limit, 3 * 780);
  const him = r.body.personDays.find((p) => p.name === 'Shahada');
  assert.ok(him, 'his own day');
  assert.equal(him.share, Math.round((700 / 3) * 100) / 100);
  const list = await api('GET', `/expenses?page=1&limit=50&${RANGE}&withFoodCheck=1`, accounts.token);
  const bill = list.body.items.find((i) => String(i._id) === String(lunchId));
  assert.equal(bill.foodCheck.meal.heads, 3);
  assert.deepEqual(bill.cameramen.map((c) => c.name), ['Shahada']);
});

await check('By work: the work stays the bill\'s cost; he is a head beside the artists', async () => {
  const r = await api('GET', `/expenses/work-costs?${RANGE}`, accounts.token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const row = r.body.items.find((i) => i.bookingId === String(w1._id));
  assert.equal(row.food, 700, 'the whole bill is the work\'s');
  assert.equal(row.heads, 3);
  assert.ok(row.people.some((p) => p.name === 'Shahada' && p.roleType === 'cameraman'));
});

await check('editing the bill without him takes him off; the limit is the artists\' again', async () => {
  const r = await api('PUT', `/expenses/${lunchId}`, accounts.token, { cameramen: [] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.cameramen, []);
  assert.equal(r.body.limitCheck.heads, 2);
  assert.equal(r.body.limitCheck.status, 'over');
  const kept = await api('PUT', `/expenses/${lunchId}`, accounts.token, { cameramen: [String(shahada._id)] });
  const notSent = await api('PUT', `/expenses/${lunchId}`, accounts.token, { amount: 650 });
  assert.deepEqual(kept.body.cameramen.map((c) => c.name), ['Shahada']);
  assert.deepEqual(notSent.body.cameramen.map((c) => c.name), ['Shahada'], 'an edit that does not mention him keeps him');
});

// ── 2. the forecast ────────────────────────────────────────────────────
const today = todayIst();
const at = (n) => ist(addDays(today, n), '10:00');
const to = addDays(today, 40);
await Booking.create({ bookingNumber: 'F1', customerName: 'Future Bride', service: 'Bridal', bookingDate: at(-30), selectedDates: [addDays(today, 5)], serviceStart: at(5), serviceEnd: at(5), totalPrice: 50000, discountAmount: 0, advanceAmount: 7500, collectedAmount: 10000, status: 'confirmed', address: 'V' });
await Booking.create({ bookingNumber: 'F2', customerName: 'Cancelled Bride', service: 'Bridal', bookingDate: at(-30), selectedDates: [addDays(today, 6)], serviceStart: at(6), serviceEnd: at(6), totalPrice: 90000, status: 'cancelled', address: 'V' });
await Booking.create({ bookingNumber: 'F3', customerName: 'Far Bride', service: 'Bridal', bookingDate: at(-30), selectedDates: [addDays(today, 80)], serviceStart: at(80), serviceEnd: at(80), totalPrice: 70000, status: 'confirmed', address: 'V' });
await Purchase.create({ supplier: 'Kryolan', invoiceNo: 'K-1', dueDate: at(3), total: 10000, gstAmount: 1800, amountPaid: 2000 });
await Purchase.create({ supplier: 'Late Co', invoiceNo: 'L-1', dueDate: at(-5), total: 4000 });
await Purchase.create({ supplier: 'Her own', dueDate: at(3), total: 999, owner: asha._id });
await Subscription.create({ name: 'Zoho', department: 'IT', cost: 1200, billingCycle: 'yearly', renewalDate: at(2) });
await Subscription.create({ name: 'Old tool', department: 'IT', cost: 5000, billingCycle: 'monthly', renewalDate: at(2), status: 'cancelled' });
await TaxFiling.create({ type: 'gstr3b', periodMonth: 12, periodYear: 2099, status: 'pending', dueDate: at(10), amount: 25000 });
const [py, pm] = (() => {
  const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return [d.getUTCFullYear(), d.getUTCMonth() + 1];
})();
for (const e of [asha, beena]) {
  await Salary.create({ employeeId: e._id, employeeName: e.name, month: pm, year: py, netAmount: 30000, status: 'paid', paymentDate: ist(`${today.slice(0, 7)}-05`, '11:00') });
}
// salaries: ₹60,000 on each 5th from tomorrow to the last day — except this month's, already paid on the 5th
const fifths = [];
for (let d = addDays(today, 1); d <= to; d = addDays(d, 1)) if (d.endsWith('-05') && !d.startsWith(today.slice(0, 7))) fifths.push(d);

await check('forecast: works owed, bills, renewals, tax and salaries in the days ahead; net and the balance expected', async () => {
  const r = await api('GET', `/finance-head/forecast?from=${today}&to=${to}`, fh.token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.from, addDays(today, 1), 'from tomorrow');
  assert.equal(r.body.in.works.total, 32500);
  assert.deepEqual(r.body.in.works.top.map((w) => w.name), ['Future Bride']);
  assert.equal(r.body.out.bills.total, 9800);
  assert.deepEqual([r.body.out.bills.overdue.total, r.body.out.bills.overdue.count], [4000, 1]);
  assert.deepEqual(r.body.out.bills.overdue.top.map((b) => b.name), ['Late Co']);
  assert.equal(r.body.out.subscriptions.total, 1200);
  assert.equal(r.body.out.tax.total, 25000);
  assert.equal(r.body.out.salaries.basis.payDay, 5);
  assert.equal(r.body.out.salaries.basis.total, 60000);
  assert.deepEqual(r.body.out.salaries.months.map((m) => m.day), fifths);
  const out = 9800 + 1200 + 25000 + 60000 * fifths.length;
  assert.equal(r.body.out.total, out);
  assert.equal(r.body.net, 32500 - out);
  assert.equal(r.body.balance.expected, r.body.balance.today + 32500 - out);
});

await check('forecast: days that started later still set the balance from tomorrow on', async () => {
  const from = addDays(today, 4);
  const r = await api('GET', `/finance-head/forecast?from=${from}&to=${to}`, fh.token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.from, from);
  assert.equal(r.body.out.bills.total, 0, 'the bill due on day 3 is before these days');
  assert.equal(r.body.out.bills.overdue.count, 2, 'it is owed before them, with the late one');
  assert.equal(r.body.balance.out, r.body.out.total + 9800 + 1200, 'what goes out before the days still moves the balance');
});

await check('forecast: days already over are refused; only the finance team may read it', async () => {
  const past = await api('GET', `/finance-head/forecast?from=${addDays(today, -10)}&to=${today}`, fh.token);
  assert.equal(past.status, 400);
  assert.equal(past.body.message, 'Choose days after today to see a forecast.');
  const far = await api('GET', `/finance-head/forecast?from=${today}&to=${addDays(today, 400)}`, fh.token);
  assert.equal(far.status, 400);
  assert.equal((await api('GET', `/finance-head/forecast?from=${today}&to=${to}`, ashaU.token)).status, 403);
});

await check('forecast report (rows=all): every row in each list; the dashboard still gets the biggest 8', async () => {
  for (let i = 0; i < 9; i += 1) {
    await Booking.create({ bookingNumber: `R${i}`, customerName: `Report Bride ${i}`, service: 'Bridal', bookingDate: at(-30), selectedDates: [addDays(today, 7)], serviceStart: at(7), serviceEnd: at(7), totalPrice: 1000 + i, status: 'confirmed', address: 'V' });
  }
  const short = await api('GET', `/finance-head/forecast?from=${today}&to=${to}`, fh.token);
  const all = await api('GET', `/finance-head/forecast?from=${today}&to=${to}&rows=all`, fh.token);
  assert.equal(all.status, 200, JSON.stringify(all.body));
  assert.equal(short.body.in.works.count, 10);
  assert.equal(short.body.in.works.top.length, 8);
  assert.equal(all.body.in.works.top.length, 10);
  assert.equal(all.body.in.works.total, short.body.in.works.total);
  assert.equal(all.body.net, short.body.net, 'the same money either way');
  const bride = all.body.in.works.top.find((w) => w.ref === 'F1');
  assert.equal(bride.details.service, 'Bridal');
  assert.equal(bride.details.billed, 50000);
  assert.equal(bride.details.collected, 10000);
  assert.equal(short.body.in.works.top[0].details, undefined, 'the dashboard gets no bride details');
  assert.equal((await api('GET', `/finance-head/forecast?from=${today}&to=${to}&rows=all`, ashaU.token)).status, 403);
});

noOutside();
console.log(`\n${pass} passed, ${failures.length} failed`);
await mongoose.connection.dropDatabase();
await mongoose.disconnect();
server.close();
process.exit(failures.length === 0 ? 0 : 1);
