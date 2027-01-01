// End-to-end check of WHO MAY READ THE COMPANY'S MONEY LISTS (utils/financeAccess.js): an artist's login gets only its own EXPENSES in the
// finance report and is refused the payments received and the financial analyst report, while the logins that use them keep them.
// Against a THROWAWAY local MongoDB only (mongod on 127.0.0.1:27099; it drops its database first):
//
//   mkdir -p /tmp/am-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/am-e2e --fork --logpath /tmp/am-e2e/log
//   node tests/e2e/artist-money-access.e2e.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import XLSX from 'xlsx';

process.env.JWT_SECRET = 'e2e-secret';
for (const k of ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'DROPBOX_REFRESH_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'RESEND_API_KEY', 'SMTP_PASS']) process.env[k] = '';
await mongoose.connect('mongodb://127.0.0.1:27099/artist_money_access_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const [User, Employee, Booking, Collection, Expense, Role] = await Promise.all(['User', 'Employee', 'Booking', 'Collection', 'Expense', 'Role'].map((m) => imp(`models/${m}.js`)));
const app = express();
app.use(express.json());
app.use('/api/reports', await imp('routes/reportRoutes.js'));
app.use('/api/collections', await imp('routes/collectionRoutes.js'));
app.use('/api/bookings', await imp('routes/bookingRoutes.js'));
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));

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

// ── two artists, one booking each, and a login of every kind ────────────────
const emp = (name) => Employee.create({ name, type: 'in-house', artistRole: 'artist', phone: '9895000001', category: 'creative', department: 'Creative', role: 'Makeup Artist' });
const anu = await emp('Anu');
const zoya = await emp('Zoya');
const today = new Date();
const book = (customerName, totalPrice, advanceAmount) =>
  Booking.create({ customerName, phone: '9000000001', service: 'Bridal', bookingDate: today, serviceStart: today, serviceEnd: today, totalPrice, advanceAmount, status: 'confirmed' });
const [b1, b2] = [await book('Ownbride', 21111, 3333), await book('Otherbride', 61234, 7777)];
await Collection.create({ bookingId: b1._id, employeeId: anu._id, amount: 17778, status: 'verified', date: today, paymentMode: 'cash' });
await Collection.create({ bookingId: b2._id, employeeId: zoya._id, amount: 53457, status: 'verified', date: today, paymentMode: 'cash' });
const spend = (e, amount) => Expense.collection.insertOne({ employeeId: e._id, amount, date: today, status: 'pending', category: 'fuel', notes: '', createdAt: today, updatedAt: today });
await spend(anu, 1212);
await spend(zoya, 3434);

await Role.deleteMany({});
await Role.create({ key: 'collections_clerk', label: 'Clerk', permissions: ['payables.collections'] });
await Role.create({ key: 'artist', label: 'Artist', permissions: ['dashboard', 'finance', 'payables', 'reports'] }); // ticked too much on the Roles screen
const token = async (name, role, employeeId = null) => {
  // straight into the collection: a role made on the Roles screen is not in every list of names
  const { insertedId } = await User.collection.insertOne({ name, email: `${name}@e2e.test`, password: 'x', role, employeeId, status: 'active', isActive: true, createdAt: today, updatedAt: today });
  return jwt.sign({ id: String(insertedId) }, process.env.JWT_SECRET);
};
const t = {
  artist: await token('anu', 'artist', anu._id),
  unlinked: await token('nobody', 'artist'),
  driver: await token('driver', 'driver', anu._id),
};
for (const r of ['admin', 'manager', 'accounts', 'finance_head', 'ceo', 'executive_director', 'artist_head', 'sales', 'crm', 'collections_clerk']) t[r] = await token(r, r);

const day = (n) => new Date(today.getTime() + n * 86400000).toISOString().slice(0, 10);
const range = `from=${day(-1)}&to=${day(1)}`;
const ask = async (path, who) => {
  const r = await fetch(`http://127.0.0.1:${server.address().port}/api/${path}`, { headers: { authorization: `Bearer ${t[who]}` } });
  return [r.status, await r.text()];
};
const received = `collections/payments-received?${range}`;
const analyst = `reports/financial-analyst?${range}`;
const report = (employeeId) => `reports/finance?format=csv&${range}${employeeId ? `&employeeId=${employeeId}` : ''}`;
const OTHERS = ['Otherbride', 'Zoya', '53457', '61234', '7777', '3434'];
const COLLECTED = ['Collection', 'collection', '17778', 'Net balance']; // their own too
const clean = (text) => assert.deepEqual([...OTHERS, ...COLLECTED].filter((w) => text.includes(w)), []);
const file = async (path, who) => {
  const r = await fetch(`http://127.0.0.1:${server.address().port}/api/${path}`, { headers: { authorization: `Bearer ${t[who]}` } });
  return [r.status, Buffer.from(await r.arrayBuffer()), r.headers.get('content-disposition') ?? ''];
};

console.log("An artist's login");
await check('finance report: only their own expenses, no collection, for "all", for another artist and for nobody named', async () => {
  for (const who of ['all', String(zoya._id), String(anu._id), '']) {
    const [status, text] = await ask(report(who), 'artist');
    assert.equal(status, 200);
    assert.ok(text.includes('1212'), 'their own expense is there');
    clean(text);
  }
});
await check('the Excel: one sheet of expenses and a summary of expenses; nothing collected, no balance', async () => {
  const [status, buf, name] = await file(report('all').replace('csv', 'xlsx'), 'artist');
  assert.equal(status, 200);
  assert.match(name, /Expense_Report_/);
  const wb = XLSX.read(buf, { type: 'buffer' });
  assert.deepEqual(wb.SheetNames, ['Expense Report', 'Summary']);
  const text = wb.SheetNames.map((n) => XLSX.utils.sheet_to_csv(wb.Sheets[n])).join('\n');
  assert.ok(text.includes('Total (verified + pending),"1,212.00"'), text);
  clean(text);
  assert.ok(!text.includes('17,778') && !text.includes('53,457'), text);
});
await check('the PDF: the same', async () => {
  const [status, buf, name] = await file(report('all').replace('csv', 'pdf'), 'artist');
  assert.equal(status, 200);
  assert.match(name, /Expense_Report_.*\.pdf/);
  const dir = mkdtempSync(join(tmpdir(), 'am-'));
  writeFileSync(join(dir, 'r.pdf'), buf);
  const text = execFileSync('pdftotext', ['-layout', join(dir, 'r.pdf'), '-'], { encoding: 'utf8' });
  rmSync(dir, { recursive: true });
  assert.ok(text.includes('Expense Report') && text.includes('1,212'), text);
  clean(text);
  assert.ok(!text.includes('17,778') && !text.includes('53,457'), text);
});
await check('a login with no staff record gets an empty report, not everybody’s', async () => {
  const [status, text] = await ask(report('all'), 'unlinked');
  assert.equal(status, 200);
  clean(text);
  assert.ok(!text.includes('1212'));
});
await check('a driver is held to their own too', async () => clean((await ask(report('all'), 'driver'))[1]));
await check('payments received and the analyst report are refused, even with a role record that holds too much', async () => {
  for (const who of ['artist', 'unlinked', 'driver']) {
    for (const path of [received, analyst]) {
      const [status, text] = await ask(path, who);
      assert.equal(status, 403, `${who} ${path}`);
      clean(text);
    }
  }
});

await check("what the app's list of works not entered yet is made from: their works with price, advance, team and packages, and their own collections", async () => {
  const lead = { employeeId: anu._id, artistName: 'Anu', roleType: 'lead' };
  await Booking.collection.updateOne({ _id: b1._id }, { $set: { assignedStaff: [lead], bookingItems: [{ service: 'Bridal', selectedDates: [today], assignedStaff: [lead] }], collectedAmount: 5 } });
  const [status, text] = await ask(`bookings/paged?employeeId=${anu._id}&from=${day(-60)}&to=${day(1)}&limit=100`, 'artist');
  assert.equal(status, 200);
  const { items } = JSON.parse(text);
  assert.deepEqual(items.map((b) => b.customerName), ['Ownbride'], 'nobody else’s');
  const [b] = items;
  assert.deepEqual([b.totalPrice, b.advanceAmount, b.collectedAmount, b.status], [21111, 3333, 5, 'confirmed']);
  assert.deepEqual([b.assignedStaff[0].roleType, b.bookingItems[0].assignedStaff[0].roleType, b.bookingItems[0].selectedDates.length], ['lead', 'lead', 1]);
  const [, mine] = await ask(`collections?bookingId=${b1._id}&bookingId=${b2._id}`, 'artist');
  assert.deepEqual(JSON.parse(mine).map((c) => c.amount), [17778]);
});

console.log('The logins that use them keep them');
await check('admin, manager, Accounts, the finance head, the CEO and the Executive Director read all three', async () => {
  for (const who of ['admin', 'manager', 'accounts', 'finance_head', 'ceo', 'executive_director']) {
    for (const path of [received, analyst, report('all')]) {
      const [status, text] = await ask(path, who);
      assert.equal(status, 200, `${who} ${path}`);
      // the analyst report adds everybody up: 21111 + 61234
      assert.ok(text.includes(path === analyst ? '82345' : '53457'), `${who} ${path}`);
    }
  }
});
await check('Accounts still picks one artist in the finance report', async () => {
  const [, text] = await ask(report(String(zoya._id)), 'accounts');
  assert.ok(text.includes('Otherbride') && !text.includes('Ownbride'));
});
await check('by permission: the Artist Head keeps the analyst report, a role with the collections screen keeps payments received', async () => {
  assert.equal((await ask(analyst, 'artist_head'))[0], 200);
  assert.equal((await ask(received, 'collections_clerk'))[0], 200);
  assert.equal((await ask(analyst, 'collections_clerk'))[0], 403);
});
await check('Sales and CRM, whose screens do not use them, are refused payments received and the analyst report', async () => {
  for (const who of ['sales', 'crm']) for (const path of [received, analyst]) assert.equal((await ask(path, who))[0], 403, `${who} ${path}`);
});

await mongoose.connection.dropDatabase();
await mongoose.disconnect();
server.close();
console.log(failures.length ? `\n${failures.length} failed: ${failures.join('; ')}` : `\nAll ${pass} checks passed`);
process.exit(failures.length ? 1 : 0);
