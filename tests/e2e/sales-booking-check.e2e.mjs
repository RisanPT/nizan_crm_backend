// E2E — the Sales Dashboard's "Bookings made" against Sales → Monthly Bookings (2026-12-17), on the LOCAL throwaway MongoDB only
// (127.0.0.1:27099); mail / Dropbox / Cloudinary keys emptied and checked before anything runs.
//   • Every booking made in the window is either counted or shown with its reason (waiting / cancelled / not in sales totals),
//     and the list behind the figure adds up to its count, order value and advance.
//   • GET /api/bookings (what Monthly Bookings loads), filtered by booking date with the app's rule, gives the same figure — IST
//     day edges included.
//   • "vs …" with the same days of last month (what the app now sends) vs the old 17-days-before window.
//   • A salesperson sees only their own; an artist gets nothing.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
const SECRET_KEYS = ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'DROPBOX_ACCESS_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'META_ACCESS_TOKEN', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL'];
for (const k of SECRET_KEYS) process.env[k] = '';
const assertNoSecrets = (where) => {
  for (const k of SECRET_KEYS) assert.equal(process.env[k], '', `SAFETY (${where}): ${k} was loaded from somewhere — stopping before any call`);
};
await mongoose.connect('mongodb://127.0.0.1:27099/sales_booking_check_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const Booking = await imp('models/Booking.js');
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
const { invalidateSalesRules } = await import(new URL('utils/salesRules.js', root));
await import(new URL('utils/asyncErrors.js', root));
assertNoSecrets('models');

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/dashboard', await imp('routes/dashboardRoutes.js'));
app.use('/api/bookings', await imp('routes/bookingRoutes.js'));
app.use(errorHandler);
assertNoSecrets('routes');
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const origin = `http://127.0.0.1:${server.address().port}/api`;
const get = async (path, who) => {
  const res = await fetch(`${origin}${path}`, { headers: { authorization: `Bearer ${who.token}` } });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
};

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✔ ${name}`); } catch (e) { failures.push(name); console.log(`  ✖ ${name}\n      ${String(e.stack ?? e.message).split('\n').slice(0, 14).join('\n      ')}`); }
};

const person = async (name, role, extra = {}) => {
  const u = await User.create({ name, email: `${name.toLowerCase()}@e2e.test`, password: 'secret123', role, ...extra });
  return { id: u._id, name, token: jwt.sign({ id: String(u._id) }, process.env.JWT_SECRET) };
};
const admin = await person('Admin', 'admin');
const safana = await person('Safana', 'sales');
const malavika = await person('Malavika', 'sales');
const owner = await person('Owner', 'crm', { countInSalesTotals: false }); // "Count in sales totals" switched off
const artist = await person('Asha', 'artist');
invalidateSalesRules();

// createdAt in UTC; IST = UTC + 5:30.
const book = async (num, status, createdAt, { by = safana, credit = safana, total = 10000, advance = 0, event = '2027-01-10T00:00:00.000Z' } = {}) =>
  Booking.collection.insertOne({
    bookingNumber: num, customerName: `Client ${num}`, phone: '9000000000', service: 'Bridal Makeup', bookingItems: [], status,
    bookingDate: new Date(event), serviceStart: new Date(event), serviceEnd: new Date(event), selectedDates: [event.slice(0, 10)],
    totalPrice: total, advanceAmount: advance, discountAmount: 0, collectedAmount: 0,
    createdBy: by ? by.id : null, salesPersonId: credit ? credit.id : null, leadId: null,
    createdAt: new Date(createdAt), updatedAt: new Date(createdAt),
  });
// December, 1–17 (IST)
await book('BK-1', 'confirmed', '2026-12-15T06:00:00Z', { total: 73500, advance: 15000 });
await book('BK-2', 'completed', '2026-12-02T06:00:00Z', { total: 50000, advance: 5000, event: '2026-12-10T00:00:00.000Z' });
await book('BK-3', 'pending', '2026-12-16T06:00:00Z', { by: null, credit: null, total: 40000 }); // public request, not confirmed
await book('BK-4', 'cancelled', '2026-12-05T06:00:00Z', { total: 60000 });
await book('BK-5', 'confirmed', '2026-12-03T06:00:00Z', { by: owner, credit: null, total: 20000, advance: 2000 }); // out of sales totals
await book('BK-6', 'confirmed', '2026-11-30T19:00:00Z', { credit: malavika, total: 30000, advance: 3000 }); // 1 Dec, 00:30 IST
await book('BK-7', 'confirmed', '2026-12-17T18:40:00Z', { total: 99000 }); // 18 Dec, 00:10 IST — after the window
// November
await book('N-1', 'confirmed', '2026-11-05T06:00:00Z');
await book('N-2', 'confirmed', '2026-11-17T06:00:00Z');
await book('N-3', 'confirmed', '2026-11-25T06:00:00Z');
await book('N-4', 'confirmed', '2026-11-28T06:00:00Z');

const DEC = 'from=2026-12-01&to=2026-12-17';

// The app's Monthly Bookings rule (core/config/sales_rules.dart saleBucketOf) over what GET /api/bookings returns, by booking date
// in IST — what the screen shows on an Indian phone.
const appBucket = (b) => {
  const s = String(b.status ?? '').trim().toLowerCase();
  if (['cancelled', 'canceled', 'rejected', 'lost'].includes(s)) return 'cancelled';
  if (['pending', 'draft'].includes(s)) return 'waiting';
  return b.countsTowardSales === false ? 'not_counted' : 'counted';
};
const istDay = (iso) => new Date(new Date(iso).getTime() + 330 * 60000).toISOString().slice(0, 10);

console.log('Sales Dashboard "Bookings made" vs Monthly Bookings');

await check('the figure counts sales only; the check splits every booking made (IST days, 1 Dec 00:30 in, 18 Dec 00:10 out)', async () => {
  const r = await get(`/dashboard/sales-overview?${DEC}&prevFrom=2026-11-01&prevTo=2026-11-17`, admin);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.kpis.bookings, 3); // BK-1, BK-2, BK-6
  assert.deepEqual(r.body.check, { total: 6, counted: 3, waiting: 1, cancelled: 1, nonPaying: 0, notCounted: 1, valueGiven: 0 });
  assert.equal(r.body.kpis.orderValue, 73500 + 50000 + 30000);
  assert.equal(r.body.kpis.advance, 15000 + 5000 + 3000);
});

await check('the list behind it: every booking made, with its reason, adding up to the figure', async () => {
  const r = await get(`/dashboard/sales-overview/bookings?${DEC}`, admin);
  assert.equal(r.status, 200, r.text);
  const by = (k) => r.body.bookings.filter((b) => b.bucket === k).map((b) => b.bookingNumber).sort();
  assert.deepEqual(by('counted'), ['BK-1', 'BK-2', 'BK-6']);
  assert.deepEqual(by('waiting'), ['BK-3']);
  assert.deepEqual(by('cancelled'), ['BK-4']);
  assert.deepEqual(by('not_counted'), ['BK-5']);
  const counted = r.body.bookings.filter((b) => b.bucket === 'counted');
  assert.equal(counted.reduce((s, b) => s + b.orderValue, 0), 153500);
  assert.equal(counted.reduce((s, b) => s + b.advance, 0), 23000);
  const six = r.body.bookings.find((b) => b.bookingNumber === 'BK-6');
  assert.deepEqual([six.bookedOn, six.salesperson], ['2026-12-01', 'Malavika']);
  assert.equal(r.body.bookings.find((b) => b.bookingNumber === 'BK-2').eventOn, '2026-12-10');
  assert.equal(r.body.truncated, false);
});

await check('Monthly Bookings by booking date (GET /api/bookings + the app rule) shows the same figure for the same days', async () => {
  const r = await get('/bookings', admin);
  assert.equal(r.status, 200, r.text);
  const dec = r.body.filter((b) => { const d = istDay(b.createdAt); return d >= '2026-12-01' && d <= '2026-12-17'; });
  const n = (k) => dec.filter((b) => appBucket(b) === k).length;
  assert.equal(dec.length, 6, 'every booking made is listed');
  assert.deepEqual([n('counted'), n('waiting'), n('cancelled'), n('not_counted')], [3, 1, 1, 1]);
  const sales = dec.filter((b) => appBucket(b) === 'counted');
  assert.equal(sales.reduce((s, b) => s + b.totalPrice, 0), 153500, 'Revenue = order value');
  assert.equal(sales.reduce((s, b) => s + b.advanceAmount, 0), 23000, 'Advance = advance');
  // before the fix the Monthly tile counted all 6 (and the revenue took the request): that was the gap
  assert.equal(dec.filter((b) => !['cancelled', 'rejected'].includes(b.status) && b.countsTowardSales !== false).reduce((s, b) => s + b.totalPrice, 0), 193500);
});

await check('"vs …": the same days of last month (what the app sends) — the old window was the 17 days before', async () => {
  const same = await get(`/dashboard/sales-overview?${DEC}&prevFrom=2026-11-01&prevTo=2026-11-17`, admin);
  assert.deepEqual([same.body.range.prevFrom, same.body.range.prevTo, same.body.previous.bookings], ['2026-11-01', '2026-11-17', 2]); // N-1, N-2
  const old = await get(`/dashboard/sales-overview?${DEC}`, admin);
  assert.deepEqual([old.body.range.prevFrom, old.body.range.prevTo, old.body.previous.bookings], ['2026-11-14', '2026-11-30', 3]); // N-2, N-3, N-4
});

await check('a salesperson sees only the bookings credited to them; an artist gets nothing', async () => {
  const r = await get(`/dashboard/sales-overview/bookings?${DEC}&salesPersonId=${malavika.id}`, safana);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.bookings.map((b) => b.bookingNumber).sort(), ['BK-1', 'BK-2', 'BK-4'], 'her own, whatever is asked');
  assert.deepEqual(r.body.check, { total: 3, counted: 2, waiting: 0, cancelled: 1, nonPaying: 0, notCounted: 0, valueGiven: 0 });
  const o = await get(`/dashboard/sales-overview?${DEC}`, safana);
  assert.equal(o.body.kpis.bookings, r.body.check.counted);
  const m = await get(`/dashboard/sales-overview/bookings?${DEC}&salesPersonId=${malavika.id}`, admin);
  assert.deepEqual(m.body.bookings.map((b) => b.bookingNumber), ['BK-6'], 'a manager can pick one salesperson');
  const a = await get(`/dashboard/sales-overview/bookings?${DEC}`, artist);
  assert.equal(a.status, 403);
});

server.close();
await mongoose.connection.dropDatabase();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
