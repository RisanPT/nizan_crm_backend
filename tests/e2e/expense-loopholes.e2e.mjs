// End-to-end check of the artist-expense loopholes closed with the safest choices (the user, 2026-12-24 — utils/expenseRules.js):
// who may READ bills, the bill's DATE, one PHOTO per bill + possible duplicates, only admin / accounts / finance_head APPROVE, an approval
// that saw an old amount, an APPROVED bill changed only with a reason, the HISTORY, two saves at once, MODEL-SHOOT food checked, a
// CAMERAMAN counted only with proof, and a multi-day work's meal check by THAT DAY's team.
// Against a THROWAWAY local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything else, and drops its
// database first):
//
//   mkdir -p /tmp/exp-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/exp-e2e --fork --logpath /tmp/exp-e2e/log
//   node tests/e2e/expense-loopholes.e2e.mjs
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
await mongoose.connect('mongodb://127.0.0.1:27099/expense_loopholes_e2e');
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
const FoodAllowance = await imp('models/FoodAllowance.js');
const Role = await imp('models/Role.js');
const MarketingShoot = await imp('models/MarketingShoot.js');
const { MarketingRole, MarketingTeamMember, MarketingMemberRole } = await import(new URL('models/MarketingEod.js', root));
const { todayIst, addDays } = await import(new URL('utils/istDate.js', root));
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

// ── people ─────────────────────────────────────────────────────────────
const emp = (name) => Employee.create({ name, type: 'in-house', artistRole: 'artist', phone: '9895000001', category: 'creative', department: 'Creative', role: 'Makeup Artist' });
const asha = await emp('Asha');
const beena = await emp('Beena');
const mkUser = async (key, role, employeeId) => {
  const user = await User.create({ name: key, email: `${key}@e2e.test`, password: 'secret123', role, employeeId });
  return { user, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const ashaU = await mkUser('asha', 'artist', asha._id);
const beenaU = await mkUser('beena', 'artist', beena._id);
const accounts = await mkUser('Accounts One', 'accounts');
const manager = await mkUser('manager', 'manager');
const sales = await mkUser('sales', 'sales');
const ceo = await mkUser('ceo', 'ceo');
await Role.create({ key: 'ops_lead', label: 'Ops lead', permissions: ['payables.dashboard'] });
const opsLead = await mkUser('opslead', 'ops_lead');

let billNo = 0;
const newBill = () => `https://res.cloudinary.com/e2e/image/upload/loop-${++billNo}.jpg`;
const TODAY = todayIst();
const D = (n) => addDays(TODAY, n);
const ist = (day, hhmm) => new Date(`${day}T${hhmm}:00+05:30`).toISOString();
const add = (token, body) => api('POST', '/expenses', token, { category: 'travel', amount: 60, date: ist(D(-2), '10:00'), receiptImage: newBill(), ...body });
for (const [meal, amountPerHead] of [['breakfast', 150], ['lunch', 250], ['snacks', 100], ['dinner', 280]]) await FoodAllowance.create({ meal, amountPerHead });

// ── 1. who reads ───────────────────────────────────────────────────────
const ashaBill = (await add(ashaU.token, { amount: 61 })).body;
const beenaBill = (await add(beenaU.token, { amount: 62 })).body;
await check('reading: an artist sees only hers; sales is refused; Accounts, the CEO and a role given Payables see all', async () => {
  assert.equal(ashaBill._id && beenaBill._id ? true : false, true, JSON.stringify([ashaBill, beenaBill]));
  const mine = await api('GET', '/expenses', ashaU.token);
  assert.equal(mine.status, 200);
  assert.deepEqual(mine.body.map((e) => e._id), [ashaBill._id]);
  assert.equal((await api('GET', '/expenses', sales.token)).status, 403);
  assert.equal((await api('GET', '/expenses?page=1&limit=20', sales.token)).status, 403);
  assert.equal((await api('GET', '/expenses/cameramen', sales.token)).status, 403);
  for (const who of [accounts, ceo, opsLead, manager]) {
    const r = await api('GET', '/expenses?page=1&limit=50', who.token);
    assert.equal(r.status, 200, `${who.user.role}: ${JSON.stringify(r.body)}`);
    assert.ok(r.body.items.length >= 2, who.user.role);
  }
});

// ── 2. dates ───────────────────────────────────────────────────────────
await check("dates: never in the future; an artist the last 7 days; Accounts up to a year back", async () => {
  const future = await add(ashaU.token, { date: ist(D(1), '09:00') });
  assert.deepEqual([future.status, future.body.code], [400, 'bad_date']);
  const old = await add(ashaU.token, { date: ist(D(-8), '09:00') });
  assert.equal(old.status, 400);
  assert.match(old.body.message, /older than 7 days/);
  assert.equal((await add(ashaU.token, { date: ist(D(-7), '09:00') })).status, 201, '7 days back is fine');
  assert.equal((await add(accounts.token, { employeeId: String(asha._id), date: ist(D(-40), '09:00') })).status, 201, 'Accounts adds an older bill');
  assert.equal((await add(accounts.token, { employeeId: String(asha._id), date: ist(D(2), '09:00') })).status, 400);
  // an artist moving her bill out of the window is refused; editing only its notes is not
  assert.equal((await api('PUT', `/expenses/${ashaBill._id}`, ashaU.token, { date: ist(D(-9), '09:00') })).status, 400);
  assert.equal((await api('PUT', `/expenses/${ashaBill._id}`, ashaU.token, { notes: 'auto to venue' })).status, 200);
});

// ── 3. one photo per bill; possible duplicates ─────────────────────────
await check('one photo, one bill: the same photo on a second bill is refused (on a new bill and on an edit)', async () => {
  const photo = newBill();
  assert.equal((await add(ashaU.token, { amount: 70, receiptImage: photo })).status, 201);
  const again = await add(beenaU.token, { amount: 75, receiptImage: photo });
  assert.deepEqual([again.status, again.body.code], [400, 'same_photo']);
  const edit = await api('PUT', `/expenses/${beenaBill._id}`, beenaU.token, { receiptImage: photo });
  assert.deepEqual([edit.status, edit.body.code], [400, 'same_photo']);
});

await check('possible duplicate: same artist, day, kind and amount is saved but flagged, on the bill and in the list', async () => {
  const first = await add(beenaU.token, { amount: 333, date: ist(D(-3), '09:00') });
  const second = await add(beenaU.token, { amount: 333, date: ist(D(-3), '18:00') });
  assert.equal(second.status, 201);
  assert.deepEqual(second.body.duplicates.map((d) => [d.expenseId, d.reason]), [[first.body._id, 'same_amount_day']]);
  const list = await api('GET', `/expenses?page=1&limit=50&employeeId=${beena._id}`, accounts.token);
  const by = Object.fromEntries(list.body.items.map((i) => [i._id, i.duplicates?.length ?? 0]));
  assert.deepEqual([by[first.body._id], by[second.body._id], by[beenaBill._id]], [1, 1, 0]);
  // rejecting one clears the flag on the other
  await api('PUT', `/expenses/${second.body._id}/verify`, accounts.token, { status: 'rejected' });
  const after = await api('GET', `/expenses?page=1&limit=50&employeeId=${beena._id}`, accounts.token);
  assert.equal(after.body.items.find((i) => i._id === first.body._id).duplicates, undefined);
});

// ── 4. approving ───────────────────────────────────────────────────────
await check('only admin / accounts / finance_head approve: a manager is refused', async () => {
  const r = await api('PUT', `/expenses/${ashaBill._id}/verify`, manager.token, { status: 'verified', paymentMode: 'cash' });
  assert.equal(r.status, 403);
  assert.equal((await Expense.findById(ashaBill._id)).status, 'pending');
});

await check('an approval names the amount it saw: refused when the artist changed it since; the history keeps every step', async () => {
  const e = (await add(ashaU.token, { amount: 500 })).body;
  assert.equal((await api('PUT', `/expenses/${e._id}`, ashaU.token, { amount: 900 })).status, 200); // she edits while Accounts looks
  const stale = await api('PUT', `/expenses/${e._id}/verify`, accounts.token, { status: 'verified', expectedAmount: 500 });
  assert.deepEqual([stale.status, stale.body.code], [409, 'changed']);
  assert.match(stale.body.message, /now ₹900/);
  assert.equal((await Expense.findById(e._id)).status, 'pending');
  const ok = await api('PUT', `/expenses/${e._id}/verify`, accounts.token, { status: 'verified', expectedAmount: 900 });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const h = (await Expense.findById(e._id).lean()).history;
  assert.deepEqual(h.map((x) => x.action), ['created', 'edited', 'verified']);
  assert.deepEqual(h[1].changes.map((c) => [c.field, c.from, c.to]), [['amount', '500', '900']]);
  assert.equal(h[2].byName, 'Accounts One');
});

await check("an approved bill's money: only an approver, with a reason; its notes stay open to the finance team", async () => {
  const e = (await add(ashaU.token, { amount: 400 })).body;
  await api('PUT', `/expenses/${e._id}/verify`, accounts.token, { status: 'verified', expectedAmount: 400 });
  assert.equal((await api('PUT', `/expenses/${e._id}`, manager.token, { amount: 300, reason: 'bill says 300' })).status, 403);
  assert.equal((await api('PUT', `/expenses/${e._id}`, accounts.token, { amount: 300 })).status, 400);
  const ok = await api('PUT', `/expenses/${e._id}`, accounts.token, { amount: 300, reason: 'bill says 300' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual([ok.body.history.at(-1).note, ok.body.history.at(-1).changes[0]], ['bill says 300', { field: 'amount', from: '400', to: '300' }]);
  assert.equal((await api('PUT', `/expenses/${e._id}`, manager.token, { notes: 'checked' })).status, 200, 'notes are not money');
  assert.equal((await api('PUT', `/expenses/${e._id}`, ashaU.token, { notes: 'mine' })).status, 400, 'the artist: approved bills are locked');
});

await check('two saves of one bill at once: the second fails instead of overwriting the first', async () => {
  const e = (await add(ashaU.token, { amount: 120 })).body;
  const a = await Expense.findById(e._id);
  const b = await Expense.findById(e._id);
  a.amount = 150;
  await a.save();
  b.status = 'verified';
  await assert.rejects(b.save(), (err) => err.name === 'VersionError');
  assert.deepEqual([(await Expense.findById(e._id)).amount, (await Expense.findById(e._id)).status], [150, 'pending']);
});

// ── 5. model-shoot food ────────────────────────────────────────────────
await check('model-shoot food is checked: her own limit (1 × ₹250 lunch), and each meal once a day', async () => {
  const shootLunch = { category: 'food', workType: 'model_shoot', meals: ['lunch'], amount: 400, date: ist(D(-1), '13:00') };
  assert.equal((await add(ashaU.token, shootLunch)).body.code, 'over_limit', 'an artist: refused (2026-12-30)');
  const lunch = await add(accounts.token, { ...shootLunch, employeeId: String(asha._id) });
  assert.equal(lunch.status, 201, JSON.stringify(lunch.body));
  assert.deepEqual([lunch.body.limitCheck.heads, lunch.body.limitCheck.limit, lunch.body.limitCheck.status, lunch.body.limitCheck.over], [1, 250, 'over', 150]);
  const again = await add(ashaU.token, { category: 'food', workType: 'model_shoot', meals: ['lunch'], amount: 100, date: ist(D(-1), '15:00') });
  assert.deepEqual([again.status, again.body.code], [400, 'meal_billed']);
  assert.match(again.body.message, /on your model shoot/);
  assert.equal((await add(ashaU.token, { category: 'food', workType: 'model_shoot', meals: ['dinner'], amount: 200, date: ist(D(-1), '20:00') })).status, 201);
  assert.equal((await add(beenaU.token, { category: 'food', workType: 'model_shoot', meals: ['lunch'], amount: 200, date: ist(D(-1), '13:00') })).status, 201, 'another artist');
});

// ── 6. a multi-day work: that day's team ───────────────────────────────
const DAY1 = D(-5);
const DAY2 = D(-4);
const staffOf = (e, roleType) => ({ employeeId: e._id, artistName: e.name, roleType });
const twoDay = await Booking.create({
  bookingNumber: 'W-2DAY', customerName: 'Bride Two Day', service: 'Bridal', bookingDate: new Date(ist(DAY1, '00:00')), selectedDates: [DAY1, DAY2],
  serviceStart: new Date(ist(DAY1, '09:00')), serviceEnd: new Date(ist(DAY2, '19:00')), totalPrice: 80000, status: 'confirmed', address: 'Venue',
  bookingItems: [
    { service: 'Engagement', selectedDates: [DAY1], assignedStaff: [staffOf(asha, 'lead'), staffOf(beena, 'assistant')] },
    { service: 'Wedding', selectedDates: [DAY2], assignedStaff: [staffOf(asha, 'lead')] },
  ],
});
let day2Lunch;
await check("a multi-day work: the meal check counts THAT day's team and that day's bills", async () => {
  const d1 = await add(beenaU.token, { category: 'food', bookingId: String(twoDay._id), meals: ['lunch'], amount: 450, date: ist(DAY1, '13:00') });
  assert.equal(d1.status, 201, JSON.stringify(d1.body));
  assert.deepEqual([d1.body.limitCheck.heads, d1.body.limitCheck.limit, d1.body.limitCheck.status], [2, 500, 'within'], 'day 1: Asha + Beena');
  const day2 = { category: 'food', bookingId: String(twoDay._id), meals: ['lunch'], amount: 300, date: ist(DAY2, '13:00') };
  assert.match((await add(ashaU.token, day2)).body.message, /limit for lunch is ₹250, so ₹50 too much/, "an artist: refused against THAT day's team (2026-12-30)");
  const d2 = await add(accounts.token, { ...day2, employeeId: String(asha._id) });
  assert.equal(d2.status, 201, JSON.stringify(d2.body));
  day2Lunch = d2.body._id;
  // day 2 is Asha alone (1 × 250), and day 1's ₹450 is not added to it
  assert.deepEqual([d2.body.limitCheck.heads, d2.body.limitCheck.limit, d2.body.limitCheck.total, d2.body.limitCheck.over], [1, 250, 300, 50]);
  const preview = await api('GET', `/expenses/meal-preview?at=${encodeURIComponent(ist(DAY2, '13:00'))}&meals=lunch&bookingId=${twoDay._id}`, ashaU.token);
  assert.deepEqual([preview.body.team.heads, preview.body.team.alreadySpent], [1, 300]);
});

await check('By work: each day judged against its own team; the row lists everyone who was on a team that day', async () => {
  const r = await api('GET', `/expenses/work-costs?from=${DAY1}&to=${DAY2}`, accounts.token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const row = r.body.items.find((w) => w.bookingId === String(twoDay._id));
  assert.equal(row.heads, 2);
  const byDay = Object.fromEntries(row.allowance.meals.map((m) => [m.dayKey, m]));
  assert.deepEqual([byDay[DAY1].allowed, byDay[DAY1].status], [500, 'within']);
  assert.deepEqual([byDay[DAY2].allowed, byDay[DAY2].status, byDay[DAY2].over], [250, 'over', 50]);
  assert.equal(row.allowance.over, 50);
});

// ── 7. a cameraman, only with proof ────────────────────────────────────
const camRole = await MarketingRole.create({ name: 'Videographer' });
const cam = await MarketingTeamMember.create({ name: 'Shahada', shortName: 'Shahada' });
await MarketingMemberRole.create({ memberId: cam._id, roleId: camRole._id, fromMonth: '2026-01' });
await check('a cameraman no shoot lists that day: named, not a head, until Accounts approves the bill', async () => {
  const dinner = { category: 'food', bookingId: String(twoDay._id), meals: ['dinner'], amount: 500, date: ist(DAY2, '20:00'), cameramen: [String(cam._id)] };
  // over her own ₹280: without him refused; with him it reaches Accounts, who decide if he went — up to his share, never more (2026-12-30)
  assert.equal((await add(ashaU.token, { ...dinner, cameramen: [] })).body.code, 'over_limit');
  assert.match((await add(ashaU.token, { ...dinner, amount: 561 })).body.message, /limit for dinner is ₹560, so ₹1 too much/);
  const r = await add(ashaU.token, dinner);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.cameramen.map((c) => [c.name, c.onShoot]), [['Shahada', false]]);
  assert.deepEqual([r.body.limitCheck.heads, r.body.limitCheck.limit], [1, 280], 'Asha alone, he does not count yet');
  const before = (await api('GET', `/expenses/work-costs?from=${DAY2}&to=${DAY2}`, accounts.token)).body.items.find((w) => w.bookingId === String(twoDay._id));
  assert.equal(before.people.some((p) => p.roleType === 'cameraman'), false);
  await api('PUT', `/expenses/${r.body._id}/verify`, accounts.token, { status: 'verified', expectedAmount: 500 });
  const after = (await api('GET', `/expenses/work-costs?from=${DAY2}&to=${DAY2}`, accounts.token)).body.items.find((w) => w.bookingId === String(twoDay._id));
  assert.equal(after.people.some((p) => p.roleType === 'cameraman' && p.name === 'Shahada'), true, 'approved: Accounts decided he went');
  assert.equal(after.allowance.meals.find((m) => m.meals.includes('dinner')).allowed, 560, '2 × 280 once approved');
});

await check('a shoot that day lists him: he counts from the start', async () => {
  const day = D(-3);
  await MarketingShoot.create({ title: 'Content day', shootDate: day, crew: [{ memberId: cam._id, name: 'Shahada', role: 'Videographer' }] });
  const solo = await Booking.create({
    bookingNumber: 'W-SOLO', customerName: 'Bride Solo', service: 'Bridal', bookingDate: new Date(ist(day, '00:00')), selectedDates: [day],
    serviceStart: new Date(ist(day, '09:00')), serviceEnd: new Date(ist(day, '18:00')), totalPrice: 40000, status: 'confirmed', address: 'Venue',
    assignedStaff: [staffOf(beena, 'lead')],
  });
  const r = await add(beenaU.token, { category: 'food', bookingId: String(solo._id), meals: ['lunch'], amount: 480, date: ist(day, '13:00'), cameramen: [String(cam._id)] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.cameramen.map((c) => c.onShoot), [true]);
  assert.deepEqual([r.body.limitCheck.heads, r.body.limitCheck.limit, r.body.limitCheck.status], [2, 500, 'within']);
});

noOutside();
console.log(`\n${pass} passed, ${failures.length} failed`);
await mongoose.connection.dropDatabase();
await mongoose.disconnect();
server.close();
process.exit(failures.length === 0 ? 0 : 1);
