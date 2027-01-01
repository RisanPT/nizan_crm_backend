// Several bills for one meal, end to end (the user, 2026-12-30 — utils/expenseBills.js): saved as ONE entry with each bill's photo and amount;
// the total worked out by the server; an artist's bill, or her bills together, never over the team's limit; no photo used twice; edits, approvals, the
// history and an older app that knows one photo only.
// Against a THROWAWAY local MongoDB on 127.0.0.1:27099 (refuses anything else, and drops its database first):
//
//   mkdir -p /tmp/exp-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/exp-e2e --fork --logpath /tmp/exp-e2e/log
//   node tests/e2e/expense-bills.e2e.mjs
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
await mongoose.connect('mongodb://127.0.0.1:27099/expense_bills_e2e');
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
const Notification = await imp('models/Notification.js');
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
const newBill = () => `https://res.cloudinary.com/e2e/image/upload/bills-${++billNo}.jpg`;
const TODAY = todayIst();
const D = (n) => addDays(TODAY, n);
const ist = (day, hhmm) => new Date(`${day}T${hhmm}:00+05:30`).toISOString();
const add = (token, body) => api('POST', '/expenses', token, { category: 'travel', amount: 60, date: ist(D(-2), '10:00'), ...body });
for (const [meal, amountPerHead] of [['breakfast', 150], ['lunch', 250], ['snacks', 100], ['dinner', 280]]) await FoodAllowance.create({ meal, amountPerHead });

const staffOf = (e, roleType) => ({ employeeId: e._id, artistName: e.name, roleType });

const DAY = D(-2);
const work = await Booking.create({
  bookingNumber: 'W-1', customerName: 'Bride One', service: 'Bridal', bookingDate: new Date(ist(DAY, '00:00')), selectedDates: [DAY],
  serviceStart: new Date(ist(DAY, '09:00')), serviceEnd: new Date(ist(DAY, '19:00')), totalPrice: 80000, status: 'confirmed', address: 'Venue',
  assignedStaff: [staffOf(asha, 'lead'), staffOf(beena, 'assistant')],
});
// the team of 2: breakfast 300, lunch 500, snacks 200, dinner 560
const meal = (token, name, bills, body = {}) =>
  add(token, { category: 'food', bookingId: String(work._id), meals: [name], date: ist(DAY, '13:00'), amount: 1, bills, ...body });
const b = (amount, url = newBill()) => ({ url, amount });

let lunch;
await check('two bills for one lunch: one entry, each photo with its amount, the total worked out by the server', async () => {
  const [one, two] = [b(120.5), b(80)];
  const r = await meal(ashaU.token, 'lunch', [one, two], { amount: 9999 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.amount, 200.5, 'never what the request says');
  assert.deepEqual(r.body.bills, [one, two]);
  assert.equal(r.body.receiptImage, one.url, 'the first photo, for older apps and reports');
  assert.deepEqual([r.body.limitCheck.status, r.body.limitCheck.total], ['within', 200.5]);
  lunch = r.body;
  const list = await api('GET', '/expenses?page=1&limit=20&bill=with', accounts.token);
  assert.deepEqual(list.body.items.find((e) => e._id === lunch._id).bills, [one, two]);
});

await check('each bill needs its photo and its amount; not the same photo twice; 5 at most; nothing is saved', async () => {
  const same = newBill();
  for (const bills of [[b(50), { amount: 40 }], [b(50), b(0)], [b(50, same), b(40, same)], Array.from({ length: 6 }, () => b(10))]) {
    const r = await meal(ashaU.token, 'dinner', bills);
    assert.deepEqual([r.status, r.body.code], [400, 'bad_bills'], JSON.stringify(r.body));
  }
  assert.equal(await Expense.countDocuments({ meals: 'dinner' }), 0);
});

await check("an artist's bills together can't go over the team's limit; exactly the limit is fine", async () => {
  const over = await meal(ashaU.token, 'dinner', [b(280), b(280.01)]);
  assert.deepEqual([over.status, over.body.code], [400, 'over_limit']);
  assert.match(over.body.message, /limit for dinner is ₹560/);
  assert.equal(await Expense.countDocuments({ meals: 'dinner' }), 0, 'not saved');
  const exact = await meal(ashaU.token, 'dinner', [b(280), b(280)]);
  assert.equal(exact.status, 201, JSON.stringify(exact.body));
});

await check('one bill over the limit is refused for an artist too (not saved, nobody is told); Accounts can enter one or several over it', async () => {
  const snacks = (token, amount, body = {}) =>
    add(token, { category: 'food', bookingId: String(work._id), meals: ['snacks'], date: ist(DAY, '16:30'), amount, receiptImage: newBill(), bills: [], ...body });
  const told = await Notification.countDocuments({ type: 'expense_recorded' });
  const refused = await snacks(ashaU.token, 260);
  assert.deepEqual([refused.status, refused.body.code], [400, 'over_limit'], JSON.stringify(refused.body));
  assert.equal(refused.body.message, 'This bill is ₹260. The limit for snacks is ₹200, so ₹60 too much. Check the amount, or ask Accounts.');
  assert.equal((await snacks(ashaU.token, 260, { bills: undefined })).body.code, 'over_limit', 'an older app, which sends no bills');
  assert.equal(await Expense.countDocuments({ meals: 'snacks' }), 0, 'not saved');
  assert.equal(await Notification.countDocuments({ type: 'expense_recorded' }), told, 'no notice about a bill that was not saved');
  const exact = await snacks(ashaU.token, 200);
  assert.deepEqual([exact.status, exact.body.limitCheck?.status, exact.body.bills], [201, 'within', []], JSON.stringify(exact.body));

  // editing it: over the limit is refused; Accounts may; after that she can still change its notes, not its amount
  const put = (token, body) => api('PUT', `/expenses/${exact.body._id}`, token, body);
  assert.equal((await put(ashaU.token, { amount: 210 })).body.code, 'over_limit');
  const raised = await put(accounts.token, { amount: 230 });
  assert.deepEqual([raised.status, raised.body.limitCheck.status], [200, 'over'], JSON.stringify(raised.body));
  assert.equal((await put(ashaU.token, { notes: 'tea and juice', amount: 230 })).status, 200);
  assert.equal((await put(ashaU.token, { amount: 220 })).body.code, 'over_limit');
  assert.equal((await put(ashaU.token, { amount: 180 })).body.amount, 180);
  await Expense.deleteOne({ _id: exact.body._id });

  const oneByAccounts = await snacks(accounts.token, 260, { employeeId: String(asha._id) });
  assert.deepEqual([oneByAccounts.status, oneByAccounts.body.limitCheck?.status], [201, 'over'], JSON.stringify(oneByAccounts.body));
  const byAccounts = await meal(accounts.token, 'breakfast', [b(200), b(150)], { employeeId: String(asha._id), date: ist(DAY, '08:00') });
  assert.deepEqual([byAccounts.status, byAccounts.body.limitCheck?.status], [201, 'over'], JSON.stringify(byAccounts.body));
});

await check("a photo already on another expense is refused, also when it is that one's second bill", async () => {
  const used = lunch.bills[1].url;
  const alone = await add(beenaU.token, { amount: 75, receiptImage: used });
  assert.deepEqual([alone.status, alone.body.code], [400, 'same_photo']);
  const second = await add(beenaU.token, { bills: [b(30), b(20, used)] });
  assert.deepEqual([second.status, second.body.code], [400, 'same_photo']);
});

await check('editing: a bill added, changed and removed; the total follows; over the limit is refused; the history says it', async () => {
  const put = (body) => api('PUT', `/expenses/${lunch._id}`, ashaU.token, body);
  const three = [...lunch.bills, b(100)];
  const added = await put({ bills: three, amount: 1 });
  assert.deepEqual([added.status, added.body.amount, added.body.bills.length], [200, 300.5, 3], JSON.stringify(added.body));
  const over = await put({ bills: [...three.slice(0, 2), b(400)] });
  assert.deepEqual([over.status, over.body.code], [400, 'over_limit']);
  assert.equal((await Expense.findById(lunch._id)).amount, 300.5, 'unchanged');
  assert.equal((await put({ bills: three, notes: 'two shops' })).body.amount, 300.5, 'the same bills: the notes alone change');
  const one = await put({ bills: [], amount: 90, receiptImage: three[0].url });
  assert.deepEqual([one.status, one.body.amount, one.body.bills, one.body.receiptImage], [200, 90, [], three[0].url]);
  const back = await put({ bills: lunch.bills });
  assert.deepEqual([back.body.amount, back.body.bills.length], [200.5, 2]);
  const fields = back.body.history.filter((h) => h.action === 'edited').map((h) => h.changes.map((c) => c.field).sort().join());
  assert.deepEqual(fields, ['amount,bills', 'notes', 'amount,bills', 'amount,bills']);
});

await check('an older app (one photo, one amount): its other edits go through and keep every bill; changing the amount is refused', async () => {
  const notes = await api('PUT', `/expenses/${lunch._id}`, ashaU.token, { notes: 'from an old phone', amount: 201, category: 'food', meals: ['lunch'] });
  assert.deepEqual([notes.status, notes.body.amount, notes.body.bills.length], [200, 200.5, 2], JSON.stringify(notes.body));
  const amount = await api('PUT', `/expenses/${lunch._id}`, ashaU.token, { amount: 150 });
  assert.deepEqual([amount.status, amount.body.code], [400, 'several_bills']);
});

await check('approved for less: kept when only the notes change; changing a bill needs Accounts and a reason, and sets the new total', async () => {
  await Expense.updateOne({ _id: lunch._id }, { $set: { status: 'verified', amount: 150, loggedAmount: 200.5, approvalNote: 'tea not covered' } });
  const put = (token, body) => api('PUT', `/expenses/${lunch._id}`, token, body);
  const notes = await put(accounts.token, { bills: lunch.bills, amount: 200.5, notes: 'checked' });
  assert.deepEqual([notes.status, notes.body.amount, notes.body.loggedAmount], [200, 150, 200.5], JSON.stringify(notes.body));
  const changed = [lunch.bills[0], { ...lunch.bills[1], amount: 60 }];
  assert.equal((await put(accounts.token, { bills: changed })).status, 400, 'no reason');
  assert.equal((await put(ashaU.token, { bills: changed })).status, 400, 'the artist: already approved');
  const ok = await put(accounts.token, { bills: changed, reason: 'second bill says 60' });
  assert.deepEqual([ok.status, ok.body.amount, ok.body.loggedAmount, ok.body.approvalNote], [200, 180.5, null, ''], JSON.stringify(ok.body));
});

noOutside();
console.log(`\n${pass} passed, ${failures.length} failed`);
await mongoose.connection.dropDatabase();
await mongoose.disconnect();
server.close();
process.exit(failures.length === 0 ? 0 : 1);
