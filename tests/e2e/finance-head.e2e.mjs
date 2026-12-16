// End-to-end check of the Finance Head dashboard (GET /api/finance-head/summary | activity | departments) — against a THROWAWAY local
// MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything else and drops its database first):
//
//   mkdir -p /tmp/lead-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/lead-e2e --fork --logpath /tmp/lead-e2e/log
//   node tests/e2e/finance-head.e2e.mjs
//
// The books for this month and last (a sale, expenses from five kinds of record, a voucher keyed by hand, a voided one), a bank account
// that went further overdrawn and a cash box that grew, bookings made today and a week ago (one bride twice, a cancelled and a pending
// one), and collections. Dates are relative to today (IST), as the endpoints are.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
// NOTHING leaves this machine: the code under test loads the real .env (dotenv does not override a variable that is already set, even
// to ''), so every outbound service's key is blanked first.
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'META_APP_SECRET', 'META_SYSTEM_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'DROPBOX_ACCESS_TOKEN']) {
  process.env[k] = '';
}
await mongoose.connect('mongodb://127.0.0.1:27099/finance_head_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const Employee = await imp('models/Employee.js');
const Booking = await imp('models/Booking.js');
const Collection = await imp('models/Collection.js');
const ChartOfAccount = await imp('models/ChartOfAccount.js');
const JournalEntry = await imp('models/JournalEntry.js');
const BankAccount = await imp('models/BankAccount.js');
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
const { todayIst, addDays, istEnd } = await import(new URL('utils/istDate.js', root));
const { LEADERSHIP_ROLES } = await import(new URL('utils/leadership.js', root));
const { prevMonthKey, lastDayKey } = await import(new URL('utils/financeHead.js', root));
await import(new URL('utils/asyncErrors.js', root));
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/finance-head', await imp('routes/financeHeadRoutes.js'));
app.use('/api/reports', await imp('routes/reportRoutes.js'));
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const origin = `http://127.0.0.1:${server.address().port}/api`;

const get = async (who, path, params = {}) => {
  const res = await fetch(`${origin}${path}?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${who.token}` } });
  const text = await res.text();
  let body = {};
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body, text };
};

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✔ ${name}`); } catch (e) { failures.push(name); console.log(`  ✖ ${name}\n      ${String(e.stack ?? e.message).split('\n').slice(0, 8).join('\n      ')}`); }
};

let n = 0;
const login = async (name, role) => {
  n += 1;
  const emp = await Employee.create({ name, department: 'Finance', role });
  const user = await User.create({ name, email: `u${n}@e2e.test`, password: 'secret123', role, employeeId: emp._id });
  return { emp, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const head = await login('Fathima', 'finance_head');
const accounts = await login('Anu', 'accounts');
const artist = await login('Nihala', 'artist');
const leader = await login('Chief', LEADERSHIP_ROLES[0]);

const T = todayIst();
const M = T.slice(0, 7);
const P = prevMonthKey(M);
const noon = (day) => new Date(`${day}T12:00:00+05:30`);

// ── the books ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
let code = 0;
const account = (name, nature, accountType) => ChartOfAccount.create({ code: `E2E-${(code += 1)}`, name, nature, accountType });
const revenue = await account('Bridal Revenue', 'income', 'direct_income');
const salaries = await account('Salaries', 'expense', 'indirect_expense');
const marketing = await account('Marketing', 'expense', 'indirect_expense');
const fuel = await account('Fuel', 'expense', 'indirect_expense');
const bankLedger = await account('Bank', 'asset', 'bank');
const ar = await account('Receivable', 'asset', 'accounts_receivable');

// the records that posted the expenses (only their department matters here)
const raw = async (model, doc) => (await mongoose.model(model).collection.insertOne(doc)).insertedId;
const entry = (day, lines, source = null, status = 'posted') =>
  JournalEntry.create({ date: noon(day), voucherType: 'journal', narration: 'e2e', lines, status, ...(source ? { source } : {}) });
const spend = (day, acc, amount, source, status) =>
  entry(day, [{ account: acc._id, debit: amount, credit: 0 }, { account: bankLedger._id, debit: 0, credit: amount }], source, status);

await entry(T, [{ account: ar._id, debit: 500000, credit: 0 }, { account: revenue._id, debit: 0, credit: 500000 }], { model: 'Booking', id: new mongoose.Types.ObjectId() });
await spend(T, marketing, 26000, { model: 'AdminExpense', id: await raw('AdminExpense', { department: 'Marketing' }) });
await spend(T, marketing, 4000, { model: 'AdminExpense', id: await raw('AdminExpense', { department: 'marketing ' }) });
await spend(T, salaries, 50000, { model: 'Salary', id: await raw('Salary', { department: 'Artist' }) });
await spend(T, fuel, 20000, { model: 'FuelExpense', id: new mongoose.Types.ObjectId() });
await spend(T, marketing, 1000); // keyed by hand
await spend(T, marketing, 99999, null, 'void'); // voided: not spent
// last month
await entry(`${P}-15`, [{ account: ar._id, debit: 400000, credit: 0 }, { account: revenue._id, debit: 0, credit: 400000 }]);
await spend(`${P}-15`, salaries, 30000, { model: 'AdminExpense', id: await raw('AdminExpense', { department: 'IT' }) });

// ── bank and cash: entered balances (not linked to a ledger), last month's end and now ────────────────────────────────────────
const lastMonthEnd = istEnd(lastDayKey(P));
await BankAccount.create({ name: 'HDFC Current', kind: 'bank', balance: -635000, asOf: new Date(), history: [{ balance: -500000, asOf: lastMonthEnd }] });
await BankAccount.create({ name: 'Cash box', kind: 'cash', balance: 764000, asOf: new Date(), history: [{ balance: 700000, asOf: lastMonthEnd }] });

// ── bookings and collections ─────────────────────────────────────────────────────────────────────────────────────────────────
const booked = async (customerName, phone, day, totalPrice, advanceAmount, extra = {}) => {
  const b = await Booking.create({
    customerName,
    phone,
    service: 'Bridal Makeup',
    district: 'Kozhikode',
    bookingDate: noon(addDays(T, 30)),
    serviceStart: noon(addDays(T, 30)),
    serviceEnd: noon(addDays(T, 30)),
    selectedDates: [addDays(T, 30)],
    status: 'confirmed',
    totalPrice,
    advanceAmount,
    ...extra,
  });
  await Booking.collection.updateOne({ _id: b._id }, { $set: { createdAt: noon(day) } }); // the BOOKED day (createdAt is immutable)
  return b;
};
const ayana = await booked('Ayana', '+91 98470 00001', T, 100000, 15000, { collectedAmount: 30000 });
await booked('Ayana', '9847000001', T, 20000, 5000); // her trial: the same customer
await booked('Rasha', '9847000002', T, 50000, 7500);
const lastWeek = await booked('Hiba', '9847000003', addDays(T, -7), 40000, 6000, { collectedAmount: 10000 });
await booked('Gone', '9847000004', T, 90000, 0, { status: 'cancelled' });
await booked('Maybe', '9847000005', T, 80000, 0, { status: 'pending' });
const pay = (booking, day, amount, status = 'verified') =>
  Collection.create({ bookingId: booking._id, employeeId: artist.emp._id, amount, date: noon(day), status });
await pay(ayana, T, 30000);
await pay(lastWeek, addDays(T, -7), 10000);
await pay(ayana, T, 99999, 'pending'); // not verified: not collected

console.log('Finance Head dashboard');

await check('the cards: bank and cash as the Bank & Cash Balance screen, revenue and expenses from the books, each against last month', async () => {
  const { status, body } = await get(head, '/finance-head/summary', { month: M });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.current, true);
  assert.equal(body.anchor, T);
  assert.deepEqual(body.cards.bank, { value: -635000, previous: -500000 });
  assert.deepEqual(body.cards.cash, { value: 764000, previous: 700000 });
  assert.deepEqual(body.cards.revenue, { value: 500000, previous: 400000 });
  assert.deepEqual(body.cards.expenses, { value: 101000, previous: 30000 }, 'the voided voucher is not spent');
});

await check('Total Revenue and Total Expenses are the Month-End Review\'s figures for the month', async () => {
  const [y, m] = M.split('-').map(Number);
  const review = await get(accounts, '/reports/month-end', { month: m, year: y });
  assert.equal(review.status, 200, review.text.slice(0, 300));
  const { body } = await get(accounts, '/finance-head/summary', { month: M });
  assert.equal(body.cards.revenue.value, review.body.revenue.total);
  assert.equal(body.cards.expenses.value, review.body.profitability.totalExpense);
});

await check('Revenue vs Expenses: the financial year Apr–Mar, this month drawn, months ahead not', async () => {
  const { body } = await get(head, '/finance-head/summary', { month: M });
  const t = body.trend;
  assert.equal(t.months.length, 12);
  assert.equal(t.months[0].label, 'Apr');
  const mine = t.months.find((x) => x.key === M);
  assert.deepEqual([mine.revenue, mine.expense, mine.future], [500000, 101000, false]);
  assert.ok(t.months.filter((x) => x.key > M).every((x) => x.future && x.revenue === 0));
  assert.equal(t.quarters.length, 4);
  assert.ok(t.totals.revenue >= 500000);
});

await check('Sales Overview (daily): today\'s week against last week — a bride twice is one customer; cancelled / pending left out', async () => {
  const { status, body } = await get(head, '/finance-head/activity', { month: M, view: 'daily' });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.compare, 'last week');
  assert.deepEqual(body.sales.current, { customers: 2, advance: 27500, packageAmount: 170000, balance: 142500 });
  assert.deepEqual(body.sales.previous, { customers: 1, advance: 6000, packageAmount: 40000, balance: 34000 });
  const todayBucket = body.buckets.find((b) => b.from === T);
  assert.equal(todayBucket.customers, 2);
  assert.equal(body.buckets.length, 7);
  assert.ok(body.buckets.filter((b) => b.from > T).every((b) => b.future && b.customers === null));
});

await check('Receivables (daily): verified collections only, and what is still owed now and a week ago', async () => {
  const { body } = await get(head, '/finance-head/activity', { month: M, view: 'daily' });
  assert.deepEqual(body.receivables.current, { customers: 1, collected: 30000, balance: 55000 + 15000 + 42500 + 24000 });
  // a week ago only Hiba was booked: 40k − 6k advance − the 10k she paid that day
  assert.deepEqual(body.receivables.previous, { customers: 1, collected: 10000, balance: 24000 });
  assert.equal(body.buckets.find((b) => b.from === T).collected, 30000);
});

await check('weekly and monthly views: the month in sevens vs last month, the financial year vs last year', async () => {
  const w = await get(head, '/finance-head/activity', { month: M, view: 'weekly' });
  assert.equal(w.body.compare, 'last month');
  assert.ok([4, 5].includes(w.body.buckets.length));
  const m = await get(head, '/finance-head/activity', { month: M, view: 'monthly' });
  assert.equal(m.body.compare, 'last year');
  assert.equal(m.body.buckets.length, 12);
  assert.ok(m.body.sales.current.customers >= 2);
});

await check('Department-wise Expenses: one row per department (names merged), and the month adds up to Total Expenses', async () => {
  const { status, body } = await get(head, '/finance-head/departments', { from: `${M}-01`, to: lastDayKey(M) });
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(body.rows.map((r) => [r.department, r.amount]), [['Artist', 50000], ['Marketing', 30000], ['Fleet', 20000], ['Other', 1000]]);
  assert.equal(body.total, 101000);
  const summary = await get(head, '/finance-head/summary', { month: M });
  assert.equal(body.total, summary.body.cards.expenses.value);
  assert.equal(body.rows[0].pct, Math.round((50000 / 101000) * 1000) / 10);
  const before = await get(head, '/finance-head/departments', { from: `${P}-01`, to: lastDayKey(P) });
  assert.deepEqual(before.body.rows.map((r) => r.department), ['IT']);
});

await check('a past month reads at its end; a month to come and bad days are refused', async () => {
  const past = await get(head, '/finance-head/summary', { month: P });
  assert.equal(past.status, 200);
  assert.equal(past.body.current, false);
  assert.equal(past.body.anchor, lastDayKey(P));
  assert.equal(past.body.cards.bank.value, -500000, 'the balance entered for its last day');
  assert.equal(past.body.cards.revenue.value, 400000);
  const next = addDays(`${lastDayKey(M)}`, 1).slice(0, 7);
  assert.equal((await get(head, '/finance-head/summary', { month: next })).status, 400);
  assert.equal((await get(head, '/finance-head/activity', { month: next })).status, 400);
  assert.equal((await get(head, '/finance-head/departments', { from: T, to: addDays(T, -1) })).status, 400);
  assert.equal((await get(head, '/finance-head/departments', { from: addDays(T, -400), to: T })).status, 400);
});

// ── a range of the user's own (2026-12-15) ──────────────────────────────────────────────────────────────────────────────────────
await check('a range: this month so far = the month\'s figures, set against the same days of last month; bank against the day before', async () => {
  const { status, body } = await get(head, '/finance-head/summary', { from: `${M}-01`, to: lastDayKey(M) });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.custom, true);
  assert.equal(body.to, T, 'a last day to come is cut to today');
  assert.equal(body.compare, 'last month');
  assert.deepEqual(body.previous, { from: `${P}-01`, to: `${P}-${T.slice(8) > lastDayKey(P).slice(8) ? lastDayKey(P).slice(8) : T.slice(8)}` });
  const month = await get(head, '/finance-head/summary', { month: M });
  assert.equal(body.cards.revenue.value, month.body.cards.revenue.value);
  assert.equal(body.cards.expenses.value, month.body.cards.expenses.value);
  // last month's entries are on the 15th: in "the same days" only once this month has reached the 15th
  const reached = Number(T.slice(8)) >= 15;
  assert.deepEqual(body.cards.revenue, { value: 500000, previous: reached ? 400000 : 0 });
  assert.deepEqual(body.cards.expenses, { value: 101000, previous: reached ? 30000 : 0 });
  assert.equal(body.opening, lastDayKey(P));
  assert.deepEqual(body.cards.bank, { value: -635000, previous: -500000 });
  assert.deepEqual(body.cards.cash, { value: 764000, previous: 700000 });
  assert.equal(body.trend.months.length, 12, 'the chart stays the financial year');
});

await check('a range over two months adds them up, and Department-wise Expenses over it adds up to its Total Expenses', async () => {
  const q = { from: `${P}-01`, to: T };
  const { body } = await get(head, '/finance-head/summary', q);
  assert.equal(body.compare, 'previous 2 months');
  assert.deepEqual([body.cards.revenue.value, body.cards.expenses.value], [900000, 131000]);
  const dept = await get(head, '/finance-head/departments', q);
  assert.equal(dept.body.total, body.cards.expenses.value);
  const ledger = await get(accounts, '/finance-head/summary', { from: T, to: T });
  assert.equal(ledger.status, 200);
  assert.equal(ledger.body.compare, T.endsWith('-01') ? 'last month' : 'the day before');
  assert.equal(ledger.body.cards.revenue.value, 500000);
});

await check('Sales Overview and Receivables over the last 7 days: by day, set against the 7 days before', async () => {
  const { status, body } = await get(head, '/finance-head/activity', { from: addDays(T, -6), to: T, view: 'monthly' });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.view, 'custom', 'a range ignores the view');
  assert.equal(body.unit, 'day');
  // (on the 7th the range starts on the 1st, and is set against the same days of last month instead)
  if (addDays(T, -6).endsWith('-01')) return;
  assert.equal(body.compare, 'previous 7 days');
  assert.equal(body.buckets.length, 7);
  assert.ok(body.buckets.every((b) => !b.future));
  assert.deepEqual(body.sales.current, { customers: 2, advance: 27500, packageAmount: 170000, balance: 142500 });
  assert.deepEqual(body.sales.previous, { customers: 1, advance: 6000, packageAmount: 40000, balance: 34000 }, 'Hiba, booked 7 days ago');
  assert.deepEqual(body.receivables.current, { customers: 1, collected: 30000, balance: 55000 + 15000 + 42500 + 24000 });
  assert.deepEqual(body.receivables.previous, { customers: 1, collected: 10000, balance: 24000 });
  assert.equal(body.buckets.at(-1).customers, 2);
  const long = await get(head, '/finance-head/activity', { from: addDays(T, -200), to: T });
  assert.equal(long.body.unit, 'month');
  assert.ok(long.body.sales.current.customers >= 3);
  const mid = await get(head, '/finance-head/activity', { from: addDays(T, -60), to: T });
  assert.equal(mid.body.unit, 'week');
});

await check('a range: the first day after the last, a first day to come, more than a year, a bad or missing day are refused', async () => {
  const bad = [
    { from: T, to: addDays(T, -1) },
    { from: addDays(T, 1), to: addDays(T, 3) },
    { from: addDays(T, -400), to: T },
    { from: 'soon', to: T },
    { from: T },
    { to: T },
  ];
  for (const q of bad) {
    for (const path of ['/finance-head/summary', '/finance-head/activity']) {
      const r = await get(head, path, q);
      assert.equal(r.status, 400, `${path} ${JSON.stringify(q)}`);
      assert.ok(r.body.message, 'says what is wrong');
    }
  }
});

await check('who may: the finance head and Accounts read it; an artist and the leadership do not (department totals carry pay)', async () => {
  assert.equal((await get(accounts, '/finance-head/summary')).status, 200);
  for (const who of [artist, leader]) {
    for (const path of ['/finance-head/summary', '/finance-head/activity', '/finance-head/departments']) {
      assert.equal((await get(who, path, { from: T, to: T })).status, 403, path);
    }
  }
});

server.close();
await mongoose.connection.dropDatabase();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
