// End-to-end check of Artist Finance → Month check (GET /api/collections/month-check), "Verify all" (POST /api/collections/verify-bulk)
// and "Remind" (POST /api/collections/month-check/remind): every work of a month with its expected balance, what the artists logged and
// what Accounts verified; the state of each work; the totals, the forecast and the per-artist table; the artist and search filters;
// verifying many pending collections into the account chosen for each payment mode; reminding the lead artists once a day; who may
// do any of it.
//
// Against a THROWAWAY local MongoDB (127.0.0.1:27099; refuses anything else, drops its database first):
//   mongod --dbpath <tmp> --port 27099 --bind_ip 127.0.0.1
//   node tests/e2e/collection-month-check.e2e.mjs
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'META_APP_SECRET', 'META_ACCESS_TOKEN']) {
  process.env[k] = '';
}
await mongoose.connect('mongodb://127.0.0.1:27099/collection_month_check_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
assert.equal(mongoose.connection.name, 'collection_month_check_e2e', 'SAFETY: not our own database');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) if (f.endsWith('.js')) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const Employee = await imp('models/Employee.js');
const Booking = await imp('models/Booking.js');
const Collection = await imp('models/Collection.js');
const BankAccount = await imp('models/BankAccount.js');
const Notification = await imp('models/Notification.js');
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
const { addDays, todayIst } = await import(new URL('utils/istDate.js', root));
await import(new URL('utils/asyncErrors.js', root));

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/collections', await imp('routes/collectionRoutes.js'));
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;
const call = async (method, path, who, body) => {
  const headers = { ...(who ? { authorization: `Bearer ${who.token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) };
  const res = await fetch(`${base}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
};

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✔ ${name}`); } catch (e) { failures.push(name); console.log(`  ✖ ${name}\n      ${String(e.message).split('\n').slice(0, 8).join('\n      ')}`); }
};
let n = 0;
const login = async (name, role, extra = {}) => {
  n += 1;
  const user = await User.create({ name, email: `u${n}@e2e.test`, password: 'secret123', role, ...extra });
  return { user, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const asha = await Employee.create({ name: 'Asha Lead' });
const bina = await Employee.create({ name: 'Bina Lead' });
const cia = await Employee.create({ name: 'Cia Assist' });
const accounts = await login('Acc', 'accounts');
const head = await login('Fin Head', 'finance_head');
const admin = await login('Admin', 'admin');
const sales = await login('Sana Sales', 'sales');
const ashaLogin = await login('Asha Lead', 'artist', { employeeId: asha._id });
await login('Bina Lead', 'artist', { employeeId: bina._id });

// A month around today, so works on both sides of today are in it.
const today = todayIst();
const month = today.slice(0, 7);
const first = `${month}-01`;
const ahead = addDays(today, 1) <= `${month}-28` && addDays(today, 1).startsWith(month) ? addDays(today, 1) : null;
const past = today > first ? addDays(today, -1) : null;

const ledger = new mongoose.Types.ObjectId();
const cashBox = await BankAccount.create({ name: 'Cash box', kind: 'cash', ledger });
const hdfc = await BankAccount.create({ name: 'HDFC', kind: 'bank', ledger: new mongoose.Types.ObjectId() });
const unlinked = await BankAccount.create({ name: 'No ledger', kind: 'bank' });

const staff = (e, roleType) => ({ employeeId: e._id, artistName: e.name, roleType });
let k = 0;
const booking = (o) => {
  k += 1;
  const day = (o.selectedDates ?? [today])[0];
  return Booking.create({
    bookingNumber: `BK-${k}`,
    customerName: `Bride ${k}`,
    phone: `90000000${String(k).padStart(2, '0')}`,
    service: 'Bridal',
    bookingDate: new Date(`${day}T10:00:00+05:30`),
    serviceStart: new Date(`${day}T10:00:00+05:30`),
    serviceEnd: new Date(`${day}T14:00:00+05:30`),
    totalPrice: 40000,
    advanceAmount: 10000,
    status: 'confirmed',
    assignedStaff: [staff(asha, 'lead')],
    ...o,
  });
};
const collect = (b, o) => Collection.create({ bookingId: b._id, employeeId: asha._id, amount: 30000, date: new Date(), paymentMode: 'cash', status: 'pending', ...o });

// today's works (the due day has come): one settled, one waiting (cash + UPI pending), one with nothing logged, one short
const settled = await booking({});
await collect(settled, { status: 'verified' });
const waiting = await booking({ assignedStaff: [staff(bina, 'lead'), staff(cia, 'assistant')] });
const pendCash = await collect(waiting, { amount: 20000, employeeId: bina._id });
const pendUpi = await collect(waiting, { amount: 10000, paymentMode: 'upi', employeeId: cia._id });
const silent = await booking({ assignedStaff: [staff(bina, 'lead')] });
const short = await booking({ discountAmount: 2000 });
await collect(short, { amount: 20000, status: 'verified' });
// paid up front; cancelled; postponed; no artist
await booking({ advanceAmount: 40000 });
await booking({ status: 'cancelled' });
await booking({ status: 'postponed' });
const orphan = await booking({ assignedStaff: [] });
// a work ahead in the month (forecast), and one that starts this month but ends next month (not this month's)
const upcoming = ahead ? await booking({ selectedDates: [ahead], totalPrice: 50000 }) : null;
const nextMonth = addDays(`${month}-28`, 7);
await booking({ selectedDates: [today, nextMonth] });
// a work in the month where part was collected on an earlier day
const twoDay = past ? await booking({ selectedDates: [past, today] }) : null;
if (twoDay) await collect(twoDay, { amount: 30000, status: 'verified', date: new Date(`${past}T12:00:00+05:30`) });

const rowOf = (body, b) => body.rows.find((r) => r.bookingId === String(b._id));

await check('only Accounts / Finance head / admin can open it; others 403, nobody 401', async () => {
  for (const who of [accounts, head, admin]) assert.equal((await call('GET', `/collections/month-check?month=${month}`, who)).status, 200);
  assert.equal((await call('GET', `/collections/month-check?month=${month}`, sales)).status, 403);
  assert.equal((await call('GET', `/collections/month-check?month=${month}`, ashaLogin)).status, 403);
  assert.equal((await call('GET', `/collections/month-check?month=${month}`)).status, 401);
});

await check('bad months and ranges are 400', async () => {
  for (const q of ['month=2026-13', 'month=26-12', 'from=2026-12-10&to=2026-12-01', 'from=2026-12-01', '']) {
    assert.equal((await call('GET', `/collections/month-check?${q}`, accounts)).status, 400, q);
  }
});

await check('the works of the month and their states', async () => {
  const { body } = await call('GET', `/collections/month-check?month=${month}`, accounts);
  assert.equal(body.from, first);
  assert.equal(body.today, today);
  assert.equal(rowOf(body, settled).state, 'settled');
  const w = rowOf(body, waiting);
  assert.equal(w.state, 'waiting');
  assert.equal(w.pending, 30000);
  assert.deepEqual(w.collections.map((c) => [c.by, c.mode, c.status]).sort(), [['Bina Lead', 'cash', 'pending'], ['Cia Assist', 'upi', 'pending']]);
  assert.deepEqual(w.responsible.map((a) => a.name), ['Bina Lead']);
  const s = rowOf(body, silent);
  assert.equal(s.state, 'not_logged');
  assert.equal(s.remaining, 30000);
  const sh = rowOf(body, short);
  assert.equal(sh.state, 'short');
  assert.equal(sh.expected, 28000);
  assert.equal(sh.remaining, 8000);
  assert.equal(body.rows.filter((r) => r.state === 'nothing_due').length, 1);
  assert.equal(body.rows.some((r) => r.status === 'cancelled' || r.status === 'postponed'), false);
  assert.equal(rowOf(body, orphan).responsible.length, 0);
  if (upcoming) {
    assert.equal(rowOf(body, upcoming).state, 'upcoming');
    assert.equal(rowOf(body, upcoming).remaining, 40000);
  }
  if (twoDay) {
    const t = rowOf(body, twoDay);
    assert.equal(t.state, 'settled');
    assert.equal(t.days.length, 2);
  }
  assert.equal(body.rows.some((r) => r.days.includes(nextMonth)), false, 'a work ending next month is next month\'s');
});

await check('the totals, the forecast and the per-artist table', async () => {
  const { body } = await call('GET', `/collections/month-check?month=${month}`, accounts);
  const t = body.totals;
  assert.equal(t.works, body.rows.length);
  assert.equal(t.pending, 30000);
  assert.equal(t.pendingCollections, 2);
  assert.deepEqual(t.pendingByMode, { cash: { count: 1, amount: 20000 }, upi: { count: 1, amount: 10000 } });
  assert.equal(t.notLogged, 60000); // silent + orphan
  assert.equal(t.short, 8000);
  assert.equal(t.upcoming, upcoming ? 40000 : 0);
  assert.equal(t.counts.not_logged, 2);
  const binaRow = body.byArtist.find((a) => a.name === 'Bina Lead');
  assert.equal(binaRow.works, 2);
  assert.equal(binaRow.notLoggedCount, 1);
  assert.equal(binaRow.waitingCount, 1);
  assert.ok(body.byArtist.some((a) => a.name === 'No artist assigned' && a.notLoggedCount === 1));
  const sumWorks = body.byArtist.reduce((s, a) => s + a.works, 0);
  assert.equal(sumWorks, t.works, 'every work counted once');
});

await check('filter by artist (on the team or logged one) and search', async () => {
  const cia1 = await call('GET', `/collections/month-check?month=${month}&employeeId=${cia._id}`, accounts);
  assert.deepEqual(cia1.body.rows.map((r) => r.bookingId), [String(waiting._id)]);
  const s = await call('GET', `/collections/month-check?month=${month}&search=${encodeURIComponent(silent.bookingNumber)}`, accounts);
  assert.deepEqual(s.body.rows.map((r) => r.bookingId), [String(silent._id)]);
  assert.equal((await call('GET', `/collections/month-check?month=${month}&employeeId=nope`, accounts)).status, 400);
});

await check('Remind: the lead artists get one notice per work per day; no login / no artist is skipped', async () => {
  assert.equal((await call('POST', '/collections/month-check/remind', sales, { bookingIds: [String(silent._id)] })).status, 403);
  assert.equal((await call('POST', '/collections/month-check/remind', accounts, { bookingIds: [] })).status, 400);
  const r = await call('POST', '/collections/month-check/remind', accounts, { bookingIds: [String(silent._id), String(orphan._id)] });
  assert.equal(r.status, 200);
  assert.equal(r.body.reminded, 1);
  assert.deepEqual(r.body.skipped.map((x) => x.reason), ['No artist on this work']);
  const notes = await Notification.find({ type: 'collection_due' }).lean();
  assert.equal(notes.length, 1, 'only Bina, no admin copy');
  assert.match(notes[0].body, /₹30,000/);
  assert.equal(notes[0].link, '/finance');
  const again = await call('POST', '/collections/month-check/remind', accounts, { bookingIds: [String(silent._id)] });
  assert.equal(again.body.reminded, 0);
  assert.deepEqual(again.body.skipped.map((x) => x.reason), ['Already reminded today']);
  const { body } = await call('GET', `/collections/month-check?month=${month}`, accounts);
  assert.ok(rowOf(body, silent).remindedAt, 'the row says when it was reminded');
});

await check('Verify all: each pending one into its mode\'s account, on its own date; the rest skipped', async () => {
  assert.equal((await call('POST', '/collections/verify-bulk', sales, { ids: [String(pendCash._id)] })).status, 403);
  assert.equal((await call('POST', '/collections/verify-bulk', accounts, { ids: [] })).status, 400);
  const settledCol = await Collection.findOne({ bookingId: settled._id });
  const r = await call('POST', '/collections/verify-bulk', accounts, {
    ids: [String(pendCash._id), String(pendUpi._id), String(settledCol._id), String(new mongoose.Types.ObjectId())],
    accounts: { cash: String(cashBox._id), upi: String(hdfc._id) },
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.verified.sort(), [String(pendCash._id), String(pendUpi._id)].sort());
  assert.equal(r.body.amount, 30000);
  assert.deepEqual(r.body.skipped.map((x) => x.reason).sort(), ['Already verified', 'Not found']);
  const cash = await Collection.findById(pendCash._id).lean();
  const upi = await Collection.findById(pendUpi._id).lean();
  assert.equal(cash.status, 'verified');
  assert.equal(String(cash.moneyAccount), String(cashBox._id));
  assert.equal(String(upi.moneyAccount), String(hdfc._id));
  assert.equal(String(cash.verifiedBy), String(accounts.user._id));
  assert.equal(new Date(cash.verifiedAt).getTime(), new Date(pendCash.date).getTime(), 'approved on its own payment date');
  const b = await Booking.findById(waiting._id).lean();
  assert.equal(b.collectedAmount, 30000, 'the booking\'s collected total follows');
  const { body } = await call('GET', `/collections/month-check?month=${month}`, accounts);
  assert.equal(rowOf(body, waiting).state, 'settled');
  assert.equal(body.totals.pendingCollections, 0);
});

await check('Verify all: one date for all, and an account with no ledger is refused for that one only', async () => {
  const a = await collect(silent, { amount: 15000, employeeId: bina._id });
  const b = await collect(short, { amount: 8000, paymentMode: 'bank_transfer' });
  const r = await call('POST', '/collections/verify-bulk', head, {
    ids: [String(a._id), String(b._id)],
    accounts: { cash: String(cashBox._id), bank_transfer: String(unlinked._id) },
    verifiedAt: `${today}T09:00:00+05:30`,
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.verified, [String(a._id)]);
  assert.match(r.body.skipped[0].reason, /not linked to a ledger/);
  assert.equal(new Date((await Collection.findById(a._id).lean()).verifiedAt).toISOString(), new Date(`${today}T09:00:00+05:30`).toISOString());
  assert.equal((await Collection.findById(b._id).lean()).status, 'pending', 'left pending');
  assert.equal((await call('POST', '/collections/verify-bulk', head, { ids: [String(b._id)], verifiedAt: 'nope' })).status, 400);
});

await check('the single verify still works (the shared path)', async () => {
  const c = await collect(orphan, { amount: 5000 });
  const r = await call('PUT', `/collections/${c._id}/verify`, accounts, { status: 'verified', moneyAccountId: String(cashBox._id), paymentMode: 'cash' });
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'verified');
  assert.equal((await call('PUT', `/collections/${c._id}/verify`, accounts, { status: 'maybe' })).status, 400);
  assert.equal((await call('PUT', `/collections/${c._id}/verify`, sales, { status: 'verified' })).status, 403);
});

await check('the Artist Finance list carries each collection\'s work days and when it was entered', async () => {
  const r = await call('GET', '/collections?page=1&limit=100', accounts);
  assert.equal(r.status, 200);
  const c = r.body.items.find((x) => String(x._id) === String(pendCash._id));
  assert.ok(c, 'the pending cash collection is listed');
  assert.equal(new Date(c.bookingId.serviceStart).getTime(), waiting.serviceStart.getTime(), 'the work\'s first day');
  assert.equal(new Date(c.bookingId.serviceEnd).getTime(), waiting.serviceEnd.getTime());
  assert.ok(c.createdAt, 'the entry date');
});

server.close();
await mongoose.connection.dropDatabase();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
