// End-to-end check of the guards on artist expenses (audit 2026-12-24): who may add / edit / delete / approve, the bill photo for
// every amount an artist logs, the amount more than ₹0, and nobody approving their own bill.
// Against a THROWAWAY local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything else, and drops its
// database first):
//
//   mkdir -p /tmp/exp-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/exp-e2e --fork --logpath /tmp/exp-e2e/log
//   node tests/e2e/expense-guards.e2e.mjs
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
await mongoose.connect('mongodb://127.0.0.1:27099/expense_guards_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const Employee = await imp('models/Employee.js');
const Expense = await imp('models/Expense.js');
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
const clerk = await emp('Clerk'); // an accounts login that is also on the staff list
const mkUser = async (key, role, employeeId) => {
  const user = await User.create({ name: key, email: `${key}@e2e.test`, password: 'secret123', role, employeeId });
  return { user, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const ashaU = await mkUser('asha', 'artist', asha._id);
const beenaU = await mkUser('beena', 'artist', beena._id);
const accounts = await mkUser('accounts', 'accounts', clerk._id);
const sales = await mkUser('sales', 'sales');
// each bill its own photo (one photo can't be on two bills), dated a few days back (an artist logs the last 7 days) — 2026-12-24
let billNo = 0;
const newBill = () => `https://res.cloudinary.com/e2e/image/upload/guard-${++billNo}.jpg`;
const { todayIst, addDays } = await import(new URL('utils/istDate.js', root));
const day = new Date(`${addDays(todayIst(), -4)}T13:30:00+05:30`).toISOString();
const bill = (extra = {}) => ({ category: 'travel', amount: 60, date: day, ...extra });

await check('an artist attaches a bill photo for EVERY amount (₹60 too); one that is not an uploaded link is refused', async () => {
  const none = await api('POST', '/expenses', ashaU.token, bill());
  assert.equal(none.status, 400);
  assert.equal(none.body.message, 'Attach the bill photo.');
  const junk = await api('POST', '/expenses', ashaU.token, bill({ receiptImage: 'not a link' }));
  assert.equal(junk.status, 400);
  const photo = newBill();
  const ok = await api('POST', '/expenses', ashaU.token, bill({ receiptImage: photo }));
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.receiptImage, photo);
});

await check('the amount must be more than ₹0', async () => {
  for (const amount of [0, -50, 'abc', '']) {
    const r = await api('POST', '/expenses', ashaU.token, bill({ amount, receiptImage: newBill() }));
    assert.equal(r.status, 400, `amount ${JSON.stringify(amount)}`);
    assert.equal(r.body.message, 'Enter an amount more than ₹0.');
  }
});

await check('Accounts may still add one for an artist without a photo', async () => {
  const r = await api('POST', '/expenses', accounts.token, bill({ employeeId: String(asha._id) }));
  assert.equal(r.status, 201, JSON.stringify(r.body));
});

await check('a login outside finance (e.g. sales) cannot add, edit or delete expenses', async () => {
  const mine = await Expense.create({ employeeId: asha._id, category: 'travel', amount: 80, date: day, receiptImage: newBill() });
  assert.equal((await api('POST', '/expenses', sales.token, bill({ employeeId: String(asha._id) }))).status, 403);
  assert.equal((await api('PUT', `/expenses/${mine._id}`, sales.token, { amount: 9999 })).status, 403);
  assert.equal((await api('DELETE', `/expenses/${mine._id}`, sales.token)).status, 403);
  assert.equal((await Expense.findById(mine._id)).amount, 80);
});

await check('an artist cannot take the photo off her bill, nor edit an older one without adding it', async () => {
  const photo = newBill();
  const mine = await Expense.create({ employeeId: asha._id, category: 'travel', amount: 80, date: day, receiptImage: photo });
  const off = await api('PUT', `/expenses/${mine._id}`, ashaU.token, { receiptImage: '' });
  assert.equal(off.status, 400);
  assert.equal((await Expense.findById(mine._id)).receiptImage, photo);
  const old = await Expense.create({ employeeId: asha._id, category: 'travel', amount: 90, date: day });
  assert.equal((await api('PUT', `/expenses/${old._id}`, ashaU.token, { notes: 'auto' })).status, 400);
  assert.equal((await api('PUT', `/expenses/${old._id}`, ashaU.token, { notes: 'auto', receiptImage: newBill() })).status, 200);
  assert.equal((await api('PUT', `/expenses/${old._id}`, ashaU.token, { amount: 0 })).status, 400);
});

await check('an artist deletes only her own bill, and only while it is pending (an approved one stays in the books)', async () => {
  const paid = await Expense.create({ employeeId: asha._id, category: 'travel', amount: 70, date: day, receiptImage: newBill(), status: 'verified' });
  const r = await api('DELETE', `/expenses/${paid._id}`, ashaU.token);
  assert.equal(r.status, 400);
  assert.match(r.body.message, /already been verified/);
  assert.ok(await Expense.findById(paid._id));
  const hers = await Expense.create({ employeeId: asha._id, category: 'travel', amount: 70, date: day, receiptImage: newBill() });
  assert.equal((await api('DELETE', `/expenses/${hers._id}`, beenaU.token)).status, 403);
  assert.equal((await api('DELETE', `/expenses/${hers._id}`, ashaU.token)).status, 200);
  assert.equal((await api('DELETE', `/expenses/${paid._id}`, accounts.token)).status, 200, 'Accounts still may');
});

await check('who approved = the signed-in user, whatever the request says; nobody approves their own bill', async () => {
  const e = await Expense.create({ employeeId: asha._id, category: 'travel', amount: 50, date: day, receiptImage: newBill() });
  const r = await api('PUT', `/expenses/${e._id}/verify`, accounts.token, { status: 'rejected', verifiedBy: String(sales.user._id) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(String((await Expense.findById(e._id)).verifiedBy), String(accounts.user._id));
  const own = await Expense.create({ employeeId: clerk._id, category: 'travel', amount: 50, date: day, receiptImage: newBill() });
  const self = await api('PUT', `/expenses/${own._id}/verify`, accounts.token, { status: 'rejected' });
  assert.equal(self.status, 403);
  assert.equal((await Expense.findById(own._id)).status, 'pending');
  assert.equal((await api('PUT', `/expenses/${own._id}/verify`, ashaU.token, { status: 'rejected' })).status, 403, 'an artist never approves');
});

noOutside();
console.log(`\n${pass} passed, ${failures.length} failed`);
await mongoose.connection.dropDatabase();
await mongoose.disconnect();
server.close();
process.exit(failures.length === 0 ? 0 : 1);
