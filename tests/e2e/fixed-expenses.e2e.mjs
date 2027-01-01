// End-to-end check of FIXED EXPENSES (Administrative Expenses → Fixed expenses): enter a cost once, see each month ahead, record or pick the
// real bill, late / waiting / paid, the average, one month of its own, who may do what, and the Finance Head forecast.
// Against a THROWAWAY local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything else, and drops its database first):
//
//   mkdir -p /tmp/fixed-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/fixed-e2e --fork --logpath /tmp/fixed-e2e/log
//   node tests/e2e/fixed-expenses.e2e.mjs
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
await mongoose.connect('mongodb://127.0.0.1:27099/fixed_expenses_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const AdminExpense = await imp('models/AdminExpense.js');
const FixedExpense = await imp('models/FixedExpense.js');
const JournalEntry = await imp('models/JournalEntry.js');
const ChartOfAccount = await imp('models/ChartOfAccount.js');
const { todayIst, addDays } = await import(new URL('utils/istDate.js', root));
const { addMonths, dueDayIn } = await import(new URL('utils/fixedExpenses.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/accounting', await imp('routes/accountingRoutes.js'));
app.use('/api/admin-expenses', await imp('routes/adminExpenseRoutes.js'));
app.use('/api/finance-head', await imp('routes/financeHeadRoutes.js'));
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;
for (const k of ['CLOUDINARY_API_SECRET', 'NODEMAILER_PASS', 'DROPBOX_REFRESH_TOKEN']) assert.equal(process.env[k], '', `SAFETY: ${k} must stay blank`);
assert.equal(process.env.JWT_SECRET, 'e2e-secret', 'SAFETY: the live .env was loaded over the test settings');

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

const mk = async (key, role, extra = {}) => {
  const user = await User.create({ name: key, email: `${key}@e2e.test`, password: 'secret123', role, ...extra });
  return jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET);
};
const accounts = await mk('accounts', 'accounts');
const fh = await mk('fh', 'finance_head');
const ceo = await mk('ceo', 'ceo');
const sales = await mk('sales', 'sales');
assert.equal((await api('POST', '/accounting/accounts/seed', accounts)).status, 200);

const TODAY = todayIst();
const NOW = TODAY.slice(0, 7);
const m = (n) => addMonths(NOW, n);
const FIXED = '/admin-expenses/fixed';
const list = async (q = '', token = accounts) => (await api('GET', `${FIXED}${q}`, token)).body;
const item = (o, name) => o.items.find((i) => i.name === name);
const line = (o, name, month) => o.lines.find((l) => l.fixedId === item(o, name)?.id && l.month === month);
const add = (body, token = accounts) => api('POST', FIXED, token, body);
const ist = (day) => new Date(`${day}T12:00:00+05:30`).toISOString();
const rentBody = { name: 'Office rent', department: 'Accounts', expenseHead: 'RNT-01', vendor: 'Hilite Realty', amount: 50000, dueDay: 31, startMonth: m(-2) };
const expense = (over) => ({
  title: 'Bill', department: 'Accounts', category: 'other', expenseHead: 'RNT-01', vendor: 'Hilite Realty', amount: 50000, date: ist(TODAY), paymentMethod: 'bank_transfer',
  invoiceNumber: `INV-${Math.random()}`, receiptUrl: 'https://example.test/bill.jpg', ...over,
});
let rentId;

await check('nothing yet: an empty list, and reading creates nothing in the database', async () => {
  const o = await list();
  assert.deepEqual([o.items, o.lines], [[], []]);
  assert.deepEqual([o.from, o.to, o.month], [m(-3), m(12), NOW]);
  assert.equal(await FixedExpense.countDocuments(), 0);
});

await check('Accounts adds the rent once: every month from its first one to a year ahead', async () => {
  const r = await add(rentBody);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  rentId = item(r.body, 'Office rent').id;
  assert.equal(r.body.lines.length, 15);
  assert.equal(line(r.body, 'Office rent', m(-1)).status, 'late');
  assert.deepEqual([line(r.body, 'Office rent', m(12)).status, line(r.body, 'Office rent', m(12)).forecast], ['due', 50000]);
  assert.equal(line(r.body, 'Office rent', m(3)).day, dueDayIn(m(3), 31));
});

await check('it is a forecast only: no expense and no voucher was made', async () => {
  assert.equal(await AdminExpense.countDocuments(), 0);
  assert.equal(await JournalEntry.countDocuments(), 0);
});

await check('refused: a missing vendor, salaries, subscriptions, an unknown head, the same name again', async () => {
  for (const [over, re] of [
    [{ name: 'X', vendor: '' }, /who is paid/], [{ name: 'X', expenseHead: 'SAL-01' }, /payroll/], [{ name: 'X', expenseHead: 'SUB-01' }, /Subscriptions screen/],
    [{ name: 'X', expenseHead: 'NOPE-9' }, /Unknown expense head/], [{ name: 'office  RENT' }, /already a fixed expense/],
  ]) {
    const r = await add({ ...rentBody, ...over });
    assert.equal(r.status, 400, JSON.stringify(over));
    assert.match(r.body.message, re);
  }
  assert.equal(await FixedExpense.countDocuments(), 1);
});

await check('who may: the finance head reads and writes, the CEO only reads, sales gets nothing', async () => {
  assert.equal((await api('GET', FIXED, fh)).status, 200);
  assert.equal((await api('PUT', `${FIXED}/${rentId}`, fh, { notes: 'Agreement till March' })).status, 200);
  assert.equal((await api('GET', FIXED, ceo)).status, 200);
  assert.equal((await api('PUT', `${FIXED}/${rentId}`, ceo, { notes: 'x' })).status, 403);
  assert.equal((await add({ ...rentBody, name: 'Y' }, ceo)).status, 403);
  for (const [method, path] of [['GET', FIXED], ['POST', FIXED], ['DELETE', `${FIXED}/${rentId}`], ['GET', `${FIXED}/${rentId}/bills?month=${NOW}`]]) {
    assert.equal((await api(method, path, sales, method === 'POST' ? rentBody : undefined)).status, 403, `${method} ${path}`);
  }
  assert.equal((await api('GET', FIXED)).status, 401);
});

let decBill;
await check('recording the bill from a month\'s row: that month is paid, with the difference, and only then is it in the books', async () => {
  const r = await api('POST', '/admin-expenses', accounts, expense({ title: 'Rent', amount: 52000, fixedExpenseId: rentId, fixedMonth: m(-1) }));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  decBill = r.body._id;
  const l = line(await list(), 'Office rent', m(-1));
  assert.deepEqual([l.status, l.actual, l.difference, l.left], ['paid', 52000, 2000, 0]);
  assert.equal(l.bills[0].linked, true);
  assert.equal(line(await list(), 'Office rent', NOW).status, TODAY > dueDayIn(NOW, 31) ? 'late' : 'due', 'paid today, but for the month before');
  assert.ok((await JournalEntry.countDocuments()) >= 1);
});

await check('a month it is not due in, or a fixed expense that is gone, is refused and no expense is saved', async () => {
  const before = await AdminExpense.countDocuments();
  assert.match((await api('POST', '/admin-expenses', accounts, expense({ fixedExpenseId: rentId, fixedMonth: m(-9) }))).body.message, /not due in that month/);
  assert.match((await api('POST', '/admin-expenses', accounts, expense({ fixedExpenseId: String(new mongoose.Types.ObjectId()), fixedMonth: NOW }))).body.message, /not found/);
  assert.equal(await AdminExpense.countDocuments(), before);
});

await check('an ordinary expense of the same head and vendor counts by itself; waiting until it is approved, back to unpaid when rejected', async () => {
  const id = (await AdminExpense.create({ ...expense({ title: 'Rent paid by sales' }), vendor: 'HILITE REALTY', status: 'pending' }))._id;
  assert.deepEqual([line(await list(), 'Office rent', NOW).status, line(await list(), 'Office rent', NOW).left], ['waiting', 50000]);
  await AdminExpense.updateOne({ _id: id }, { status: 'approved' });
  assert.equal(line(await list(), 'Office rent', NOW).status, 'paid');
  await AdminExpense.updateOne({ _id: id }, { status: 'rejected' });
  assert.notEqual(line(await list(), 'Office rent', NOW).status, 'paid');
  await AdminExpense.deleteOne({ _id: id });
});

await check('picking an expense already recorded, and saying it is not this one', async () => {
  const other = await AdminExpense.create({ ...expense({ title: 'Building payment', vendor: 'Somebody', expenseHead: 'OFF-01', amount: 49000 }), status: 'approved' });
  const choices = (await api('GET', `${FIXED}/${rentId}/bills?month=${NOW}`, accounts)).body;
  assert.ok(choices.some((c) => c.id === String(other._id) && c.usedFor === null));
  assert.equal(choices.find((c) => c.id === String(decBill)).usedFor.month, m(-1), 'a bill already counted says where');
  let r = await api('PUT', `${FIXED}/${rentId}/bills`, accounts, { expenseId: String(other._id), month: NOW });
  assert.equal(line(r.body, 'Office rent', NOW).status, 'paid');
  assert.equal(line(r.body, 'Office rent', NOW).actual, 49000);
  r = await api('DELETE', `${FIXED}/${rentId}/bills/${other._id}`, accounts);
  assert.notEqual(line(r.body, 'Office rent', NOW).status, 'paid');
  const after = await AdminExpense.findById(other._id).lean();
  assert.deepEqual([after.title, after.amount, after.status, after.fixedOff], ['Building payment', 49000, 'approved', true], 'the expense itself is untouched');
  await AdminExpense.deleteOne({ _id: other._id });
});

await check('electricity uses the average of the last 3 bills; one month can have its own amount, or none', async () => {
  for (const [n, amount] of [[-4, 7000], [-3, 8000], [-2, 9000], [-1, 10000]]) {
    await AdminExpense.create({ ...expense({ title: 'Power', expenseHead: 'ELE-01', vendor: 'KSEB', amount, date: ist(`${m(n)}-10`) }), status: 'approved' });
  }
  let r = await add({ ...rentBody, name: 'Electricity', expenseHead: 'ELE-01', vendor: 'K.S.E.B.', basis: 'average', amount: 5000, dueDay: 28, startMonth: NOW });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const id = item(r.body, 'Electricity').id;
  assert.deepEqual([line(r.body, 'Electricity', m(1)).forecast, line(r.body, 'Electricity', m(1)).basis], [9000, 'average']);
  assert.equal(item(r.body, 'Electricity').average.amount, 9000);
  r = await api('PUT', `${FIXED}/${id}/month`, accounts, { month: m(1), amount: 12500 });
  assert.deepEqual([line(r.body, 'Electricity', m(1)).forecast, line(r.body, 'Electricity', m(2)).forecast], [12500, 9000]);
  r = await api('PUT', `${FIXED}/${id}/month`, accounts, { month: m(2), amount: 0 });
  assert.equal(line(r.body, 'Electricity', m(2)).status, 'skipped');
  r = await api('PUT', `${FIXED}/${id}/month`, accounts, { month: m(2), amount: null });
  assert.equal(line(r.body, 'Electricity', m(2)).forecast, 9000);
  assert.equal((await api('PUT', `${FIXED}/${id}/month`, accounts, { month: m(2), amount: -1 })).status, 400);
  assert.equal((await api('PUT', `${FIXED}/${id}/month`, accounts, { month: m(-6), amount: 1 })).status, 400);
});

await check('a rent rise from next month: this month and the past keep the old amount', async () => {
  const r = await api('PUT', `${FIXED}/${rentId}`, accounts, { amount: 55000, amountFrom: m(1) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([m(-1), NOW, m(1), m(5)].map((x) => line(r.body, 'Office rent', x).forecast), [50000, 50000, 55000, 55000]);
});

await check('changing the vendor keeps the bills already counted', async () => {
  const own = await AdminExpense.create({ ...expense({ title: 'Rent', date: ist(`${m(-2)}-05`) }), status: 'approved' });
  assert.equal(line(await list(), 'Office rent', m(-2)).status, 'paid');
  const r = await api('PUT', `${FIXED}/${rentId}`, accounts, { vendor: 'New Landlord' });
  assert.equal(line(r.body, 'Office rent', m(-2)).status, 'paid');
  assert.equal(String((await AdminExpense.findById(own._id)).fixedExpenseId), rentId);
});

await check('one with bills is not deleted: it is given a last month; one without is deleted', async () => {
  const no = await api('DELETE', `${FIXED}/${rentId}`, accounts);
  assert.equal(no.status, 400);
  assert.match(no.body.message, /has bills in 2 months\. Set its last month instead/);
  const r = await api('PUT', `${FIXED}/${rentId}`, accounts, { endMonth: m(4) });
  assert.equal(line(r.body, 'Office rent', m(5)), undefined);
  const extra = item((await add({ ...rentBody, name: 'Water', expenseHead: 'OFF-01', vendor: 'Aqua', amount: 900 })).body, 'Water').id;
  assert.equal((await api('DELETE', `${FIXED}/${extra}`, accounts)).status, 200);
  assert.equal(item(await list(), 'Water'), undefined);
});

await check('the Finance Head forecast counts them once: what is due in the days, not what is paid', async () => {
  const to = dueDayIn(m(2), 31);
  const { status, body: f } = await api('GET', `/finance-head/forecast?from=${addDays(TODAY, 1)}&to=${to}`, fh);
  assert.equal(status, 200, JSON.stringify(f));
  const expected = (await list()).lines.filter((l) => l.day > TODAY && l.day <= to).reduce((s, l) => s + l.left, 0);
  assert.ok(expected > 0);
  assert.equal(f.out.fixed.total, expected);
  assert.equal(f.out.total, expected, 'nothing else is due here');
  assert.equal(f.net, -expected);
  assert.equal(f.balance.expected, f.balance.today - expected);
  const next = m(1);
  await api('POST', '/admin-expenses', accounts, expense({ title: 'Rent early', amount: 55000, fixedExpenseId: rentId, fixedMonth: next }));
  const after = (await api('GET', `/finance-head/forecast?from=${addDays(TODAY, 1)}&to=${to}`, fh)).body;
  assert.equal(after.out.fixed.total, expected - 55000, 'paid early: no longer to come');
});

await check('bad ranges are refused', async () => {
  assert.equal((await api('GET', `${FIXED}?from=${m(2)}&to=${m(1)}`, accounts)).status, 400);
  assert.equal((await api('GET', `${FIXED}?from=2020-01&to=2026-01`, accounts)).status, 400);
  assert.equal((await api('GET', `${FIXED}/not-an-id/bills?month=${NOW}`, accounts)).status, 404);
});

await check('an archived head can stay on a fixed expense that has it', async () => {
  await ChartOfAccount.updateOne({ code: 'ELE-01' }, { status: 'archived' });
  const id = item(await list(), 'Electricity').id;
  assert.equal((await api('PUT', `${FIXED}/${id}`, accounts, { notes: 'meter 2' })).status, 200);
  assert.equal((await add({ ...rentBody, name: 'Second meter', expenseHead: 'ELE-01', vendor: 'KSEB 2' })).status, 400);
});

console.log(`\n${pass} passed, ${failures.length} failed${failures.length ? `: ${failures.join(' | ')}` : ''}`);
await mongoose.connection.dropDatabase();
await mongoose.disconnect();
server.close();
process.exit(failures.length ? 1 : 0);
