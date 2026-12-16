// End-to-end check: the CRM Head downloads the fleet and inventory reports (owner, 2026-12-14) — READ ONLY. They read the fleet Km
// Report and the products, purchases, every kit and every kit's history (the inventory Stock and Kit Assigned reports); they never
// write any of it. A CRM member reads none of it; the fleet / inventory roles are unchanged.
// Against a THROWAWAY local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything else, and drops its database):
//
//   node tests/e2e/ops-reports-crm-head.e2e.mjs
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN']) {
  process.env[k] = '';
}
await mongoose.connect('mongodb://127.0.0.1:27099/ops_reports_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const Employee = await imp('models/Employee.js');
const Booking = await imp('models/Booking.js');
const InventoryProduct = await imp('models/InventoryProduct.js');
const StaffKit = await imp('models/StaffKit.js');
const KitMovement = await imp('models/KitMovement.js');
const Purchase = await imp('models/Purchase.js');

const app = express();
app.use(express.json());
app.use('/api/fleet', await imp('routes/fleetRoutes.js'));
app.use('/api/inventory', await imp('routes/inventoryRoutes.js'));
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;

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
    console.log(`  ✖ ${name}\n      ${String(e.stack ?? e.message).split('\n').slice(0, 8).join('\n      ')}`);
  }
};
const ok = (r, what) => assert.ok(r.status >= 200 && r.status < 300, `${what}: ${r.status} ${JSON.stringify(r.body)}`);

// ── people and records ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const anu = await Employee.create({ name: 'Anu', artistRole: 'artist', status: 'active' });
const bini = await Employee.create({ name: 'Bini', artistRole: 'artist', status: 'active' });
const driverEmp = await Employee.create({ name: 'Dev', artistRole: 'driver', status: 'active' });
const mkUser = async (key, role, extra = {}) => {
  const user = await User.create({ name: key, email: `${key.toLowerCase()}@e2e.test`, password: 'secret123', role, ...extra });
  return { user, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const head = await mkUser('Meera', 'crm_manager');
const deptHead = await mkUser('Nisha', 'crm', { isDepartmentHead: true });
const member = await mkUser('Asha', 'crm');
const fleet = await mkUser('Faiz', 'fleet_manager');
const store = await mkUser('Ira', 'inventory_manager');
const driver = await mkUser('Dev', 'driver', { employeeId: driverEmp._id });

const lipstick = await InventoryProduct.create({ name: 'Lipstick', quantity: 4, price: 300, category: 'Makeup' });
await InventoryProduct.create({ name: 'Hair spray', quantity: 0, price: 450, category: 'Hair' });
const kitA = await StaffKit.create({ name: 'Anu kit', employeeId: anu._id, items: [] });
const kitB = await StaffKit.create({ name: 'Bini kit', employeeId: bini._id, items: [] });
await KitMovement.create([
  { type: 'assign', kit: kitA._id, kitName: 'Anu kit', employeeId: anu._id, product: lipstick._id, productName: 'Lipstick', quantity: 2 },
  { type: 'assign', kit: kitB._id, kitName: 'Bini kit', employeeId: bini._id, product: lipstick._id, productName: 'Lipstick', quantity: 1 },
]);
await Purchase.create({ supplier: 'Glow Traders', items: [{ name: 'Hair spray', quantity: 2, unitCost: 400 }], total: 800, emergency: true });
const tripDay = new Date();
await Booking.collection.insertOne({
  bookingNumber: 'OPS-1', customerName: 'Lakshmi', service: 'Bridal', status: 'completed', tripStatus: 'completed', startKm: 1000, endKm: 1042,
  tripStartedAt: new Date(tripDay.getTime() - 3 * 3600000), tripCompletedAt: tripDay, createdAt: tripDay, updatedAt: tripDay,
});
const day = (d) => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 10);
const kmPath = `/fleet/manager/km-report?from=${day(new Date(Date.now() - 7 * 86400000))}&to=${day(new Date())}`;

// ── the CRM Head reads ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
await check('the CRM Head reads the fleet Km Report (trips and expenses)', async () => {
  const r = await api('GET', kmPath, head.token);
  ok(r, 'km report');
  const trips = r.body.tripList ?? r.body.trips;
  assert.ok(JSON.stringify(r.body).includes('OPS-1'), `the trip is in it: ${JSON.stringify(r.body).slice(0, 300)}`);
  assert.ok(trips !== undefined);
});

await check('so does a CRM login who is the department head', async () => {
  ok(await api('GET', kmPath, deptHead.token), 'km report');
  ok(await api('GET', '/inventory/products', deptHead.token), 'products');
});

await check('the CRM Head reads the products and the purchases (Stock report)', async () => {
  const p = await api('GET', '/inventory/products', head.token);
  ok(p, 'products');
  assert.deepEqual(p.body.map((x) => x.name).sort(), ['Hair spray', 'Lipstick']);
  const b = await api('GET', '/inventory/purchases', head.token);
  ok(b, 'purchases');
  assert.equal((Array.isArray(b.body) ? b.body : b.body.items ?? []).length, 1);
});

await check('the CRM Head reads EVERY kit and every kit\'s history (Kit Assigned report), not just their own', async () => {
  const k = await api('GET', '/inventory/kits', head.token);
  ok(k, 'kits');
  assert.deepEqual(k.body.map((x) => x.name).sort(), ['Anu kit', 'Bini kit']);
  const m = await api('GET', '/inventory/kits/movements?type=assign&limit=2000', head.token);
  ok(m, 'movements');
  assert.equal(m.body.length, 2);
  assert.deepEqual(m.body.map((x) => x.employeeName).sort(), ['Anu', 'Bini']);
});

// ── …and never writes ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
await check('the CRM Head cannot add, change or delete products, kits, purchases or vendors', async () => {
  const tries = [
    ['POST', '/inventory/products', { name: 'X', quantity: 1 }],
    ['PUT', `/inventory/products/${lipstick._id}`, { quantity: 99 }],
    ['DELETE', `/inventory/products/${lipstick._id}`],
    ['POST', '/inventory/kits', { name: 'My kit' }],
    ['PUT', `/inventory/kits/${kitA._id}`, { name: 'Renamed' }],
    ['DELETE', `/inventory/kits/${kitB._id}`],
    ['POST', '/inventory/purchases', { supplier: 'Y', items: [] }],
    ['POST', '/inventory/vendors', { name: 'Z' }],
  ];
  for (const [method, path, body] of tries) {
    const r = await api(method, path, head.token, body);
    assert.equal(r.status, 403, `${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
  }
  assert.equal((await InventoryProduct.findById(lipstick._id)).quantity, 4, 'stock unchanged');
  assert.equal(await StaffKit.countDocuments(), 2, 'kits unchanged');
  assert.equal(await Purchase.countDocuments(), 1, 'purchases unchanged');
});

await check('the CRM Head gets no other fleet manager screen (accidents stay fleet manager / admin)', async () => {
  assert.equal((await api('GET', '/fleet/manager/accidents', head.token)).status, 403);
});

// ── nobody else gained anything ────────────────────────────────────────────────────────────────────────────────────────────────────────
await check('a CRM member reads none of it', async () => {
  for (const p of [kmPath, '/inventory/products', '/inventory/purchases', '/inventory/kits', '/inventory/kits/movements']) {
    assert.equal((await api('GET', p, member.token)).status, 403, p);
  }
});

await check('the fleet manager and the inventory manager keep their own access', async () => {
  ok(await api('GET', kmPath, fleet.token), 'fleet km');
  ok(await api('GET', '/inventory/products', store.token), 'store products');
  ok(await api('GET', '/inventory/kits/movements', store.token), 'store movements');
  assert.equal((await api('GET', kmPath, driver.token)).status, 403, 'a driver still cannot read the Km Report');
});

server.close();
await mongoose.connection.dropDatabase();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
