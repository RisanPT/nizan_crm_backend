// End-to-end check of an associate's FEE as an entry Accounts approves or rejects, and of what an associate COLLECTED from a bride (entered by
// Accounts only, with "kept their fee"): the lists, the month check, the books, and every way a kept fee could be paid twice or lost.
// Against a THROWAWAY local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything else, and drops its database first):
//   node tests/e2e/associate-fees.e2e.mjs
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
await mongoose.connect('mongodb://127.0.0.1:27099/associate_fees_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const [User, Employee, Booking, Associate, AssociateWork, Collection, AdminExpense, BankAccount, JournalEntry, DecisionPolicy, ChartOfAccount, Notification] = await Promise.all(
  ['User', 'Employee', 'Booking', 'Associate', 'AssociateWork', 'Collection', 'AdminExpense', 'BankAccount', 'JournalEntry', 'DecisionPolicy', 'ChartOfAccount', 'Notification'].map((m) => imp(`models/${m}.js`)),
);
const { workProfitFor } = await import(new URL('services/workProfit.js', root));
const { addDays, todayIst } = await import(new URL('utils/istDate.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/accounting', await imp('routes/accountingRoutes.js'));
app.use('/api/admin-expenses', await imp('routes/adminExpenseRoutes.js'));
app.use('/api/associates', await imp('routes/associatesRoutes.js'));
app.use('/api/bank-accounts', await imp('routes/bankAccountRoutes.js'));
app.use('/api/collections', await imp('routes/collectionRoutes.js'));
app.use('/api/reports', await imp('routes/reportRoutes.js'));
app.use('/api/decisions', await imp('routes/decisionRoutes.js'));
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
const [admin, accounts, crm, ceo, artistEmp] = [await mk('admin', 'admin'), await mk('accounts', 'accounts'), await mk('crm', 'crm'), await mk('ceo', 'ceo'), await Employee.create({ name: 'Own artist', department: 'Makeup' })];
const artist = await mk('artist', 'artist', { employeeId: artistEmp._id });
assert.equal((await api('POST', '/accounting/accounts/seed', accounts)).status, 200);

const at = (day, hh = 10) => new Date(`${day}T${String(hh).padStart(2, '0')}:00:00+05:30`);
const today = todayIst();
const day = addDays(today, -6);
const RANGE = `from=${addDays(today, -30)}&to=${today}`;
let bn = 0;
const work = (customerName, extra = {}) => {
  bn += 1;
  return Booking.create({ bookingNumber: `BK-F${bn}`, customerName, service: 'Bridal', bookingDate: at(addDays(today, -40)), serviceStart: at(day), serviceEnd: at(day, 18), selectedDates: [day], status: 'confirmed', totalPrice: 25000, advanceAmount: 5000, district: 'Kozhikode', ...extra });
};
const manager = await mk('manager', 'manager');
const [b1, b2, b3, b4] = [await work('Anjali'), await work('Fathima'), await work('Diya'), await work('Sara')];
const safa = String((await Associate.create({ name: 'Safa', phone: '9895011223', phoneKey: '9895011223', parts: ['Hair'] }))._id);
const meera = String((await Associate.create({ name: 'Meera', parts: ['Makeup'] }))._id);
const cashLedger = await ChartOfAccount.findOne({ code: '1000' }).lean();
const bankLedger = await ChartOfAccount.findOne({ code: '1010' }).lean();
const cashBox = await BankAccount.create({ name: 'Cash box', kind: 'cash', ledger: cashLedger._id });
const hdfc = await BankAccount.create({ name: 'HDFC', kind: 'bank', ledger: bankLedger._id });

const works = async (q = '', token = accounts) => (await api('GET', `/associates/works?${RANGE}${q}`, token)).body;
const row = async (name, client) => (await works()).items.find((r) => r.associateName === name && r.customerName === client);
const on = (b, a, body, token = crm) => api('PUT', `/associates/booking/${b._id}/${a}`, token, body);
const review = (b, a, body, token = accounts) => api('POST', '/associates/review', token, { bookingId: String(b._id), associateId: a, ...body });
const pay = (a, items, extra = {}, token = accounts) => api('POST', '/associates/pay', token, { requestId: `r${Math.random()}`, associateId: a, items, paidOn: today, paymentMode: 'cash', ...extra });
const collect = (b, a, body, token = accounts) => api('POST', '/collections', token, { bookingId: String(b._id), associateId: a, amount: 20000, date: at(day).toISOString(), paymentMode: 'cash', ...body });
const verify = (id, body = {}, token = accounts) => api('PUT', `/collections/${id}/verify`, token, { status: 'verified', moneyAccountId: String(cashBox._id), paymentMode: 'cash', ...body });
/// What a ledger holds: money in less money out.
const balance = async (ledger) => {
  const all = await JournalEntry.find({ 'lines.account': ledger }).lean();
  return all.flatMap((j) => j.lines).filter((l) => String(l.account) === String(ledger)).reduce((s, l) => s + (l.debit || 0) - (l.credit || 0), 0);
};
const asc = () => AdminExpense.find({ source: 'associate' }).lean();

// ── the fee: pending, rejected, corrected, approved ──────────────────────────

await check('a fee the CRM types is pending, and Accounts is told', async () => {
  const r = await on(b1, safa, { fee: 3000, feeNote: 'Agreed on the phone' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const x = await row('Safa', 'Anjali');
  assert.deepEqual([x.state, x.fee, x.left, x.feeNote, x.history.map((h) => [h.action, h.from, h.to, h.byName])], ['owed', 3000, 3000, 'Agreed on the phone', [['fee', null, 3000, 'crm']]]);
  const n = await Notification.findOne({ title: 'Associate fee to approve' }).lean();
  assert.match(n.body, /Safa, Anjali \(BK-F1\): ₹3,000/);
  assert.equal(n.link, '/finance/expenses?tab=associates');
});

await check('only Accounts rejects, with a reason, and only the fee they saw', async () => {
  assert.equal((await review(b1, safa, { action: 'reject', reason: 'Too much' }, crm)).status, 403);
  assert.equal((await review(b1, safa, { action: 'reject', reason: 'Too much' }, manager)).status, 403);
  assert.equal((await review(b1, safa, { action: 'reject', reason: 'no' })).status, 400);
  assert.equal((await review(b1, safa, { action: 'reject', reason: 'Too much', expectedFee: 2000 })).status, 409);
  assert.equal((await review(b1, safa, { action: 'maybe' })).status, 400);
  assert.equal((await review(b4, safa, { action: 'reject', reason: 'Too much' })).status, 404);
});

await check('rejected: nothing is owed or can be paid, the CRM is told why, and it is no cost of the work', async () => {
  const r = await review(b1, safa, { action: 'reject', reason: 'We agreed ₹2,500', expectedFee: 3000 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const o = await works();
  const x = o.items.find((i) => i.associateName === 'Safa');
  assert.deepEqual([x.state, x.left, x.decision.note, o.summary.fee, o.summary.left, o.summary.rejected], ['rejected', 0, 'We agreed ₹2,500', 0, 0, 1]);
  const no = await pay(safa, [{ bookingId: String(b1._id), amount: 3000 }]);
  assert.deepEqual([no.status, (await asc()).length], [409, 0]);
  assert.match(no.body.message, /rejected/);
  const mine = (await api('GET', `/associates/booking/${b1._id}`, crm)).body.items[0];
  assert.deepEqual([mine.rejected, mine.rejectedWhy, mine.feeLocked], [true, 'We agreed ₹2,500', false]);
  assert.match((await Notification.findOne({ title: 'Associate fee rejected' }).lean()).body, /₹3,000\. We agreed ₹2,500/);
  const w = (await workProfitFor({ from: addDays(today, -30), to: today })).works.find((k) => String(k.booking._id) === String(b1._id));
  assert.equal(w.row.costs.freelance.total, 0);
  assert.equal((await works('&state=rejected')).items.length, 1);
});

await check('the CRM corrects it: pending again; Accounts can also open a rejected fee again as it was', async () => {
  assert.equal((await on(b1, safa, { fee: 2500 })).status, 200);
  assert.deepEqual([(await row('Safa', 'Anjali')).state, (await row('Safa', 'Anjali')).decision], ['owed', null]);
  assert.ok(await Notification.exists({ title: 'Associate fee corrected' }));
  await review(b1, safa, { action: 'reject', reason: 'Wrong person' });
  assert.equal((await review(b1, safa, { action: 'reopen' })).status, 200);
  assert.deepEqual((await row('Safa', 'Anjali')).history.map((h) => h.action), ['reopened', 'rejected', 'fee', 'rejected', 'fee']);
});

await check('approving less as the final amount: the rest is not owed, what was asked is kept, and a reason is needed', async () => {
  const item = (x) => [{ bookingId: String(b1._id), ...x }];
  assert.equal((await pay(safa, item({ amount: 2000, final: true }))).status, 400, 'say why');
  assert.equal((await pay(safa, item({ amount: 2000, expectedFee: 3000 }))).status, 409, 'the fee was changed since');
  const r = await pay(safa, item({ amount: 2000, final: true, note: 'Left early', expectedFee: 2500 }), { moneyAccountId: String(cashBox._id) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const x = await row('Safa', 'Anjali');
  assert.deepEqual([x.state, x.fee, x.askedFee, x.paid, x.left], ['paid', 2000, 2500, 2000, 0]);
  assert.deepEqual([x.history[0].action, x.history[0].from, x.history[0].to, x.history[0].note], ['approved', 2500, 2000, 'Left early']);
  assert.equal(await balance(cashLedger._id), -2000);
});

await check('a paid fee is changed only with a reason, and not rejected', async () => {
  assert.equal((await review(b1, safa, { action: 'reject', reason: 'Changed my mind' })).status, 409);
  assert.equal((await on(b1, safa, { fee: 2600 }, accounts)).status, 400);
  assert.equal((await on(b1, safa, { fee: 1500, reason: 'Typed wrongly' }, accounts)).status, 409, 'less than what was paid');
});

await check('taken back: out of the books, and the fee is what was asked again', async () => {
  const [e] = await asc();
  assert.equal((await api('DELETE', `/associates/payments/${e._id}?reason=Wrong+account`, accounts)).status, 200);
  const x = await row('Safa', 'Anjali');
  assert.deepEqual([x.state, x.fee, x.askedFee, x.left, x.history[0].action, x.history[0].note], ['owed', 2500, null, 2500, 'taken_back', 'Wrong account']);
  assert.equal(await balance(cashLedger._id), 0);
});

await check('a photo of the associate’s bill: kept with the fee; the same photo on another work is refused', async () => {
  const photo = 'https://example.test/bill-1.jpg';
  assert.equal((await on(b1, safa, { billImage: photo }, accounts)).status, 200);
  await on(b2, safa, { fee: 2500 }, accounts);
  assert.equal((await on(b2, safa, { billImage: photo }, accounts)).status, 400);
  assert.equal((await on(b2, safa, { billImage: 'not a link' }, accounts)).status, 400);
  const x = await row('Safa', 'Anjali');
  assert.deepEqual([x.billImage, x.sameAs.map((s) => s.customerName)], [photo, ['Fathima']], 'same day and same fee as another work: flagged');
  const seen = (await works('', crm)).items[0];
  assert.deepEqual([seen.billImage, seen.history, seen.collected], ['', [], []]);
});

// ── what an associate collected ──────────────────────────────────────────────

let c1;
await check('only Accounts enters what an associate collected, for one person, with an amount', async () => {
  for (const t of [crm, manager, artist, ceo]) assert.equal((await collect(b1, safa, {}, t)).status, 403);
  assert.equal((await collect(b1, safa, { employeeId: String(artistEmp._id) })).status, 400);
  assert.equal((await collect(b1, '0'.repeat(24))).status, 404);
  assert.equal((await collect(b1, safa, { amount: 0 })).status, 400);
  assert.equal((await api('POST', '/collections', accounts, { bookingId: String(b1._id), amount: 5 })).status, 400, 'nobody chosen');
  assert.equal(await Collection.countDocuments(), 0);
});

await check('the works to choose from: each bride’s balance and the fee left', async () => {
  assert.equal((await api('GET', `/associates/${safa}/to-collect`, crm)).status, 403);
  const o = (await api('GET', `/associates/${safa}/to-collect`, accounts)).body;
  assert.deepEqual(o.items.map((i) => [i.customerName, i.balance, i.fee, i.left]).sort(), [['Anjali', 20000, 2500, 2500], ['Fathima', 20000, 2500, 2500]]);
});

await check('"kept their fee": the full amount is recorded, and the fee can no longer be paid a second time', async () => {
  assert.equal((await collect(b1, safa, { feeKept: 2600 })).status, 409, 'more than the fee');
  assert.equal((await collect(b1, safa, { amount: 2000, feeKept: 2500 })).status, 409, 'more than was collected');
  assert.equal((await collect(b3, safa, { feeKept: 100 })).status, 409, 'not on that booking');
  const r = await collect(b1, safa, { feeKept: 2500 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  c1 = r.body._id;
  assert.deepEqual([r.body.amount, r.body.feeKept, r.body.associateId.name, r.body.employeeId], [20000, 2500, 'Safa', null]);
  const x = await row('Safa', 'Anjali');
  assert.deepEqual([x.state, x.waiting, x.checking, x.left, x.collected.map((c) => [c.amount, c.kept, c.status])], ['waiting', 2500, 2500, 0, [[20000, 2500, 'pending']]]);
  assert.equal((await pay(safa, [{ bookingId: String(b1._id), amount: 2500 }])).status, 409);
  assert.equal((await collect(b1, safa, { feeKept: 2500 })).status, 409, 'entered twice');
  assert.equal((await api('DELETE', `/associates/booking/${b1._id}/${safa}`, crm)).status, 409);
  assert.equal((await asc()).length, 0, 'not in the books before it is verified');
});

await check('changed while pending: a smaller kept fee, none, and back; never below what they collected', async () => {
  const put = (body, token = accounts) => api('PUT', `/collections/${c1}`, token, body);
  assert.equal((await put({ amount: 1 }, crm)).status, 403);
  assert.equal((await put({ amount: 2000 })).status, 400);
  assert.equal((await put({ feeKept: 2600 })).status, 409);
  assert.equal((await put({ feeKept: 1000 })).body.feeKept, 1000);
  assert.deepEqual([(await row('Safa', 'Anjali')).checking, (await row('Safa', 'Anjali')).left], [1000, 1500]);
  assert.equal((await put({ feeKept: 0 })).body.feeKept, 0);
  assert.equal((await row('Safa', 'Anjali')).left, 2500);
  assert.equal((await put({ feeKept: 2500 })).body.feeKept, 2500);
  assert.equal((await row('Safa', 'Anjali')).left, 0);
});

await check('verified: the bride has paid in full, the fee is paid, and the account holds what was handed over', async () => {
  const r = await verify(c1);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await Booking.findById(b1._id).lean()).collectedAmount, 20000);
  const [e] = await asc();
  assert.deepEqual([e.amount, e.status, e.expenseHead, e.vendor, String(e.moneyAccount), String(e.associateCollectionId)], [2500, 'approved', 'ASC-01', 'Safa', String(cashBox._id), c1]);
  assert.equal(await balance(cashLedger._id), 17500);
  const x = await row('Safa', 'Anjali');
  assert.deepEqual([x.state, x.paid, x.list[0].kept], ['paid', 2500, true]);
  assert.equal((await verify(c1, { moneyAccountId: String(hdfc._id), paymentMode: 'upi' })).status, 200, 'verified again into another account');
  assert.deepEqual([await balance(cashLedger._id), await balance(bankLedger._id), (await asc()).length], [0, 17500, 1]);
});

await check('the kept fee is changed on its collection, nowhere else', async () => {
  const [e] = await asc();
  assert.equal((await api('DELETE', `/associates/payments/${e._id}`, accounts)).status, 409);
  assert.equal((await api('DELETE', `/admin-expenses/${e._id}`, accounts)).status, 409);
  assert.equal((await api('PUT', `/admin-expenses/${e._id}`, accounts, { status: 'rejected' })).status, 409);
  assert.equal((await api('PUT', `/admin-expenses/${e._id}`, accounts, { amount: 1 })).status, 409);
  assert.equal((await api('PUT', `/collections/${c1}`, accounts, { feeKept: 0 })).status, 409, 'verified: reject it first');
  assert.equal((await asc()).length, 1);
});

await check('rejected after all: the fee is pending again and out of the books; verified again brings both back', async () => {
  assert.equal((await verify(c1, { status: 'rejected' })).status, 200);
  assert.deepEqual([(await row('Safa', 'Anjali')).left, (await asc()).length, await balance(bankLedger._id)], [2500, 0, 0]);
  assert.equal((await Booking.findById(b1._id).lean()).collectedAmount, 0);
  assert.equal((await verify(c1)).status, 200);
  assert.deepEqual([(await row('Safa', 'Anjali')).paid, await balance(cashLedger._id)], [2500, 17500]);
});

await check('rejected, and the fee paid another way meanwhile: verifying says so instead of paying twice', async () => {
  await verify(c1, { status: 'rejected' });
  assert.equal((await pay(safa, [{ bookingId: String(b1._id), amount: 2500 }], { moneyAccountId: String(cashBox._id) })).status, 200);
  const no = await verify(c1);
  assert.equal(no.status, 400, JSON.stringify(no.body));
  assert.equal((await Collection.findById(c1).lean()).status, 'rejected');
  assert.equal((await api('PUT', `/collections/${c1}`, accounts, { feeKept: 0 })).status, 200);
  assert.equal((await verify(c1)).status, 200);
  assert.deepEqual([(await asc()).length, await balance(cashLedger._id)], [1, 17500]);
});

await check('"Verify all" takes the kept fees along, and deleting a collection gives the fee back', async () => {
  const c2 = (await collect(b2, safa, { amount: 15000, feeKept: 2500 })).body._id;
  await on(b2, meera, { fee: 1000 }, accounts);
  const plain = (await collect(b2, meera, { amount: 5000 })).body._id;
  const r = await api('POST', '/collections/verify-bulk', accounts, { ids: [c2, plain], accounts: { cash: String(cashBox._id) } });
  assert.deepEqual([r.body.verified.length, r.body.amount], [2, 20000], JSON.stringify(r.body));
  assert.equal(await balance(cashLedger._id), 17500 + 15000 - 2500 + 5000);
  assert.equal((await row('Meera', 'Fathima')).left, 1000, 'handed over in full: the fee is still to approve');
  assert.equal((await api('DELETE', `/collections/${c2}`, crm)).status, 403);
  assert.equal((await api('DELETE', `/collections/${c2}`, accounts)).status, 200);
  assert.deepEqual([(await row('Safa', 'Fathima')).left, await balance(cashLedger._id)], [2500, 22500]);
});

await check('two people at the same moment: kept and paid can never both happen', async () => {
  await on(b3, safa, { fee: 4000 }, accounts);
  const all = await Promise.all([collect(b3, safa, { feeKept: 4000 }), pay(safa, [{ bookingId: String(b3._id), amount: 4000 }]), collect(b3, safa, { feeKept: 4000 })]);
  assert.equal(all.filter((r) => r.status < 300).length, 1, JSON.stringify(all.map((r) => [r.status, r.body.message])));
  const x = await row('Safa', 'Diya');
  assert.deepEqual([x.paid + x.waiting, x.left], [4000, 0]);
  await Promise.all([collect(b3, safa, { amount: 100 }), collect(b3, safa, { amount: 200 })]);
});

await check('above the CEO limit, a kept fee waits for the CEO after the collection is verified', async () => {
  await DecisionPolicy.findOneAndUpdate({ key: 'default' }, { $set: { 'spendLimits.expense': 2000 } }, { upsert: true });
  await on(b4, meera, { fee: 6000 }, accounts);
  const c = (await collect(b4, meera, { feeKept: 6000 })).body._id;
  assert.equal((await verify(c)).status, 200);
  const x = await row('Meera', 'Sara');
  assert.deepEqual([x.state, x.waiting, x.checking, x.left], ['waiting', 6000, 0, 0]);
  await DecisionPolicy.updateOne({ key: 'default' }, { $set: { 'spendLimits.expense': null } });
});

// ── where collections are shown ──────────────────────────────────────────────

await check('the Collections list: the name, the filter by one associate or all of them, the search, and the totals by person', async () => {
  await api('POST', '/collections', accounts, { bookingId: String(b4._id), employeeId: String(artistEmp._id), amount: 700, date: at(day).toISOString(), paymentMode: 'cash' });
  const list = async (q, token = accounts) => (await api('GET', `/collections?page=1&limit=50&summary=1${q}`, token)).body;
  const o = await list('');
  const by = Object.fromEntries(o.summary.byArtist.map((p) => [p.name, p.employeeId]));
  assert.deepEqual([by['Own artist'], by.Safa, by.Meera], [String(artistEmp._id), `assoc_${safa}`, `assoc_${meera}`]);
  const mine = await list(`&employeeId=assoc_${meera}`);
  assert.deepEqual([...new Set(mine.items.map((i) => i.associateId.name))], ['Meera']);
  assert.equal(mine.items.length, 2);
  assert.ok((await list('&employeeId=assoc')).items.every((i) => i.associateId && !i.employeeId));
  assert.deepEqual((await list(`&employeeId=${artistEmp._id}`)).items.map((i) => i.amount), [700]);
  assert.equal((await list('&search=meera')).items.length, 2);
  assert.equal((await api('GET', '/collections?page=1&employeeId=assoc_1', accounts)).status, 400);
  assert.deepEqual((await list(`&employeeId=assoc_${meera}`, artist)).items, [], 'an artist only ever sees her own');
  assert.equal((await api('GET', `/collections?employeeId=assoc_${meera}`, accounts)).body.length, 2, 'the older plain list');
});

await check('the month check, the finance report and the bank details name the associate', async () => {
  const m = (await api('GET', `/collections/month-check?${RANGE}&employeeId=assoc_${meera}`, accounts)).body;
  assert.deepEqual(m.rows.map((r) => r.customerName).sort(), ['Fathima', 'Sara']);
  assert.ok(m.rows.flatMap((r) => r.collections).some((c) => c.by === 'Meera' && c.associate));
  assert.equal((await api('GET', `/collections/month-check?${RANGE}&employeeId=bad`, accounts)).status, 400);
  const res = await fetch(`${base}/reports/finance?format=csv&from=${addDays(today, -30)}&to=${today}`, { headers: { authorization: `Bearer ${accounts}` } });
  assert.match(await res.text(), /Meera \(Associate\)/);
  const label = (r, l) => r.details.find((d) => d.label === l)?.value;
  const rows = (await api('GET', `/bank-accounts/${cashBox._id}/transactions?page=1&limit=100`, accounts)).body.rows;
  const brought = rows.filter((r) => /\(associate\)/.test(label(r, 'Collected by') ?? ''));
  assert.ok(brought.length > 0, 'the bank details say an associate collected it');
  assert.ok(brought.some((r) => /^₹/.test(label(r, 'Kept as their fee') ?? '')));
});

await check('an associate who only collected something is not deleted from the list', async () => {
  const lone = String((await Associate.create({ name: 'Lone' }))._id);
  assert.equal((await collect(b4, lone, { amount: 10 })).status, 201);
  assert.equal((await api('DELETE', `/associates/${lone}`, accounts)).status, 409);
});

await check('the books balance, entry by entry', async () => {
  const all = await JournalEntry.find().lean();
  assert.ok(all.length >= 4);
  for (const j of all) assert.equal(Math.round(j.lines.reduce((s, l) => s + (l.debit || 0) - (l.credit || 0), 0) * 100), 0, j.narration);
  for (const w of await AssociateWork.find().lean()) {
    const ids = w.payments.map((p) => String(p.expenseId));
    assert.equal(new Set(ids).size, ids.length);
  }
});

console.log(`\n${pass} passed, ${failures.length} failed${failures.length ? `: ${failures.join(' | ')}` : ''}`);
await mongoose.connection.dropDatabase();
await mongoose.disconnect();
server.close();
process.exit(failures.length ? 1 : 0);
