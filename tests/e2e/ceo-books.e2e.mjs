// End-to-end check of the CEO dashboard (GET /api/ceo-books, GET/PUT /api/ceo-books/settings): receivables and payables, the cash
// flow worked back from today's bank + cash, income and expense (accrual from the books, cash from money in and out), the top
// expenses, banking; the fiscal-year lock; who may read and who may set it up — the CEO included, and only that.
//
// Against a THROWAWAY local MongoDB (127.0.0.1:27099; refuses anything else, drops its database first):
//   mongod --dbpath <tmp> --port 27099 --bind_ip 127.0.0.1
//   node tests/e2e/ceo-books.e2e.mjs
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'META_APP_SECRET', 'META_ACCESS_TOKEN']) {
  process.env[k] = '';
}
process.env.COMPANY_NAME = 'Team N Makeovers';
await mongoose.connect('mongodb://127.0.0.1:27099/ceo_books_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
assert.equal(mongoose.connection.name, 'ceo_books_e2e', 'SAFETY: not our own database');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) if (f.endsWith('.js')) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
const { addDays, istStart, todayIst } = await import(new URL('utils/istDate.js', root));
const { fiscalYearOf } = await import(new URL('utils/ceoBooks.js', root));
await import(new URL('utils/asyncErrors.js', root));

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/ceo-books', await imp('routes/ceoBooksRoutes.js'));
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;
const call = async (method, path, who, body) => {
  const res = await fetch(`${base}${path}`, { method, headers: { ...(who ? { authorization: `Bearer ${who.token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
};

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✔ ${name}`); } catch (e) { failures.push(name); console.log(`  ✖ ${name}\n      ${String(e.message).split('\n').slice(0, 6).join('\n      ')}`); }
};
let n = 0;
const login = async (name, role) => {
  n += 1;
  const user = await User.create({ name, email: `u${n}@e2e.test`, password: 'secret123', role });
  return { user, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const admin = await login('Admin', 'admin');
const ceo = await login('Chief', 'ceo');
const accounts = await login('Asha Accounts', 'accounts');
const sales = await login('Sana Sales', 'sales');

// ── the books: this fiscal year, its first month and this month ──
const today = todayIst();
const fy = fiscalYearOf(today);
const A = fy.from; // the year's first day
const at = (day, hhmm = '11:00') => new Date(`${day}T${hhmm}:00+05:30`);
const id = () => new mongoose.Types.ObjectId();
const acc = { bank: id(), cash: id(), sales: id(), receivable: id(), salary: id(), rent: id(), fuel: id() };
await mongoose.connection.collection('chartofaccounts').insertMany([
  { _id: acc.bank, code: 'BNK-1', name: 'HDFC Current', nature: 'asset', accountType: 'bank', isBank: true },
  { _id: acc.cash, code: 'CSH-1', name: 'Cash in hand', nature: 'asset', accountType: 'cash', isCash: true },
  { _id: acc.sales, code: '4000', name: 'Makeup sales', nature: 'income', accountType: 'income' },
  { _id: acc.receivable, code: '1200', name: 'Clients', nature: 'asset', accountType: 'accounts_receivable' },
  { _id: acc.salary, code: '5010', name: 'SALARY AND ALLOWANCES', nature: 'expense', accountType: 'expense' },
  { _id: acc.rent, code: '5100', name: 'RENT OFFICE EXPENSE', nature: 'expense', accountType: 'expense' },
  { _id: acc.fuel, code: '5200', name: 'Transportation Expense', nature: 'expense', accountType: 'expense' },
]);
const fyStart = istStart(A);
await mongoose.connection.collection('bankaccounts').insertMany([
  { name: 'HDFC', kind: 'bank', active: true, ledger: acc.bank, balance: 100000, asOf: fyStart, history: [{ balance: 100000, asOf: fyStart }] },
  { name: 'Cash', kind: 'cash', active: true, ledger: acc.cash, balance: 0, asOf: fyStart, history: [{ balance: 0, asOf: fyStart }] },
]);
const je = (date, lines, status = 'posted') => ({ date, status, voucherNo: `V${Math.random()}`, lines: lines.map(([account, debit, credit]) => ({ account, debit, credit })) });
const now = new Date(Date.now() - 60 * 1000);
await mongoose.connection.collection('journalentries').insertMany([
  je(at(addDays(A, 5)), [[acc.bank, 50000, 0], [acc.sales, 0, 50000]]), // income received in the bank
  je(at(addDays(A, 6)), [[acc.salary, 30000, 0], [acc.bank, 0, 30000]]), // salaries paid
  je(now, [[acc.rent, 10000, 0], [acc.cash, 0, 10000]]), // rent paid in cash, today
  je(at(addDays(A, 7)), [[acc.cash, 20000, 0], [acc.bank, 0, 20000]]), // bank → cash: a transfer, neither in nor out
  je(at(addDays(A, 8)), [[acc.receivable, 40000, 0], [acc.sales, 0, 40000]]), // a sale not yet paid: income, no cash
  je(at(addDays(A, 9)), [[acc.fuel, 5000, 0], [acc.bank, 0, 5000]]),
  je(at(addDays(A, 10)), [[acc.fuel, 7777, 0], [acc.bank, 0, 7777]], 'void'), // void: nothing
  je(at(addDays(A, -10)), [[acc.bank, 999, 0], [acc.sales, 0, 999]]), // last year: not this year's
  // still to come: a wedding booked for later (a booking is posted on its EVENT day) and a receipt dated ahead — neither has happened
  je(at(addDays(today, 10)), [[acc.receivable, 70000, 0], [acc.sales, 0, 70000]]),
  je(at(addDays(today, 3)), [[acc.bank, 3000, 0], [acc.sales, 0, 3000]]),
]);
// what clients and vendors owe / are owed
await mongoose.connection.collection('bookings').insertMany([
  { customerName: 'Amina', status: 'confirmed', totalPrice: 20000, discountAmount: 0, advanceAmount: 5000, collectedAmount: 0, serviceStart: at(addDays(today, -2)), bookingDate: at(addDays(today, -2)), createdAt: at(addDays(today, -20)) },
  { customerName: 'Bindu', status: 'confirmed', totalPrice: 10000, discountAmount: 0, advanceAmount: 2000, collectedAmount: 0, serviceStart: at(addDays(today, 10)), bookingDate: at(addDays(today, 10)), createdAt: at(today) },
  { customerName: 'Gone', status: 'cancelled', totalPrice: 99999, advanceAmount: 0, collectedAmount: 0, serviceStart: at(addDays(today, -5)) },
]);
await mongoose.connection.collection('purchases').insertMany([
  { supplier: 'Lakme supplies', total: 3000, gstAmount: 0, amountPaid: 0, paid: false, date: at(addDays(today, -40)), dueDate: at(addDays(today, -1)) },
  { supplier: 'MAC', total: 2000, gstAmount: 0, amountPaid: 0, paid: false, date: at(today), dueDate: at(addDays(today, 5)) },
]);

console.log('The dashboard');
await check('receivables and payables: what is owed, what is overdue, how many', async () => {
  const r = await call('GET', '/ceo-books', admin);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.receivables.total, r.body.receivables.overdue, r.body.receivables.notYetDue, r.body.receivables.overdueCount], [23000, 15000, 8000, 1]);
  assert.deepEqual([r.body.payables.total, r.body.payables.overdue, r.body.payables.overdueCount], [5000, 3000, 1]);
});
await check('banking: today\'s bank and cash, as the Bank & Cash screen counts them', async () => {
  const r = await call('GET', '/ceo-books', admin);
  assert.deepEqual([r.body.banking.bank, r.body.banking.cash, r.body.banking.total], [98000, 10000, 108000], 'as the Bank & Cash screen: every posted voucher');
});
await check('the cash flow: money in and out of bank and cash (transfers and void vouchers left out), ending on today\'s balance', async () => {
  const cf = (await call('GET', '/ceo-books', admin)).body.cashFlow;
  assert.deepEqual([cf.opening, cf.incoming, cf.outgoing, cf.closing], [100000, 50000, 45000, 105000], 'the receipt dated ahead has not happened yet');
  assert.equal(cf.asOn, today, 'this year: the balance is today\'s');
  assert.equal(cf.months.length, 12);
  assert.equal(cf.months[0].opening, 100000);
  for (let i = 1; i < 12; i += 1) assert.equal(cf.months[i].opening, cf.months[i - 1].closing);
  assert.equal(cf.months[11].closing, 105000);
  assert.equal(cf.from, fy.from);
});
await check('income and expense: accrual from the books (an unpaid sale counts), cash from money in and out', async () => {
  const ie = (await call('GET', '/ceo-books', admin)).body.incomeExpense;
  assert.deepEqual([ie.accrual.income, ie.accrual.expense], [90000, 45000], 'the wedding still to come is not income yet');
  assert.equal(ie.accrual.months.filter((m) => m.key > today.slice(0, 7)).reduce((t, m) => t + m.income + m.expense, 0), 0, 'nothing in the months to come');
  assert.deepEqual([ie.cash.income, ie.cash.expense], [50000, 45000]);
  assert.equal(ie.accrual.months[0].label, `Apr ${fy.fy}`);
  assert.equal(ie.accrual.months.length, 12);
});
await check('top expenses: the expense accounts of the year, largest first, with their shares', async () => {
  const te = (await call('GET', '/ceo-books', admin)).body.topExpenses;
  assert.equal(te.total, 45000);
  assert.deepEqual(te.items.map((i) => [i.name, i.amount, i.share]), [['SALARY AND ALLOWANCES', 30000, 66.67], ['RENT OFFICE EXPENSE', 10000, 22.22], ['Transportation Expense', 5000, 11.11]]);
});

await check('a balance entered only lately: the cash flow starts the day after it — the months before are left unknown', async () => {
  const cashAcc = mongoose.connection.collection('bankaccounts');
  const lately = istStart(addDays(today, -1));
  await cashAcc.updateOne({ name: 'Cash' }, { $set: { asOf: lately, history: [{ balance: 10000, asOf: lately }], balance: 10000 } });
  try {
    const cf = (await call('GET', '/ceo-books', admin)).body.cashFlow;
    assert.equal(cf.startsOn, today);
    const months = cf.months.map((m) => [m.key, m.known]);
    assert.ok(months.filter(([k]) => k < today.slice(0, 7)).every(([, kn]) => kn === false), 'every month before is unknown');
    assert.equal(cf.months.find((m) => m.key === today.slice(0, 7)).known, true);
    assert.equal(cf.closing, (await call('GET', '/ceo-books', admin)).body.banking.total - 3000, 'still today\'s balance (the receipt dated ahead aside)');
    assert.equal(cf.incoming, 0, 'only what moved from the start day');
  } finally {
    await cashAcc.updateOne({ name: 'Cash' }, { $set: { asOf: fyStart, history: [{ balance: 0, asOf: fyStart }], balance: 0 } });
  }
});
await check('the books say from when they hold expenses', async () => {
  assert.equal((await call('GET', '/ceo-books', admin)).body.expensesFrom, addDays(A, 6));
});

console.log('The fiscal year and the setup');
await check('locked by default: this fiscal year only, whatever is asked', async () => {
  const r = await call('GET', `/ceo-books?fy=${fy.fy - 1}`, ceo);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.fy.fy, r.body.fy.locked, r.body.fyOptions.length, r.body.fy.label], [fy.fy, true, 1, fy.label]);
  assert.equal(r.body.companyName, 'Team N Makeovers');
  assert.equal(r.body.canSetup, true, 'the CEO sets up their own dashboard');
});
await check('the CEO unlocks it: last year can be read; names the company; hides a section', async () => {
  const s = await call('PUT', '/ceo-books/settings', ceo, { lockFy: false, companyName: 'NIZAN BEAUTY VENTURES PRIVATE LIMITED', sections: { banking: false } });
  assert.equal(s.status, 200, s.text);
  assert.deepEqual([s.body.lockFy, s.body.sections.banking, s.body.sections.cashFlow, s.body.updatedByName], [false, false, true, 'Chief']);
  const last = await call('GET', `/ceo-books?fy=${fy.fy - 1}`, ceo);
  assert.deepEqual([last.body.fy.fy, last.body.fy.locked, last.body.fyOptions.map((o) => o.fy)], [fy.fy - 1, false, [fy.fy, fy.fy - 1, fy.fy - 2]]);
  assert.equal(last.body.cashFlow.closing, 100000, 'last year ended on this year\'s opening');
  assert.equal(last.body.cashFlow.asOn, last.body.fy.to, 'a past year: its last day');
  assert.equal(last.body.incomeExpense.accrual.income, 999);
  assert.equal(last.body.companyName, 'NIZAN BEAUTY VENTURES PRIVATE LIMITED');
  assert.equal(last.body.sections.banking, false);
});
await check('admin locks it again: the year asked no longer matters', async () => {
  assert.equal((await call('PUT', '/ceo-books/settings', admin, { lockFy: true, sections: { banking: true } })).status, 200);
  const r = await call('GET', `/ceo-books?fy=${fy.fy - 1}`, ceo);
  assert.deepEqual([r.body.fy.fy, r.body.fy.locked], [fy.fy, true]);
});
await check('a wrong setup is refused in plain words', async () => {
  for (const [body, word] of [[{ fyStartMonth: 13 }, /month/], [{ lockFy: 'no' }, /locked/], [{ sections: { salaries: true } }, /list/]]) {
    const r = await call('PUT', '/ceo-books/settings', admin, body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(r.body.message, word);
  }
});
await check('who: finance reads; only admin / manager and the CEO set it up; others not at all', async () => {
  assert.equal((await call('GET', '/ceo-books', accounts)).status, 200);
  assert.equal((await call('GET', '/ceo-books', accounts)).body.canSetup, false);
  assert.equal((await call('PUT', '/ceo-books/settings', accounts, { lockFy: false })).status, 403);
  assert.equal((await call('GET', '/ceo-books', sales)).status, 403);
  assert.equal((await call('GET', '/ceo-books/settings', sales)).status, 403);
  assert.equal((await call('PUT', '/ceo-books/settings', sales, { lockFy: false })).status, 403);
  assert.equal((await call('GET', '/ceo-books')).status, 401);
  assert.equal((await call('POST', '/ceo-books/settings', ceo, { lockFy: false })).status, 403, 'the CEO writes nothing else');
});

console.log(`\n${pass} passed, ${failures.length} failed`);
server.close();
await mongoose.disconnect();
if (failures.length) {
  console.log(`FAILED:\n - ${failures.join('\n - ')}`);
  process.exit(1);
}
