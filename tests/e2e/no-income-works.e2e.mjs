// E2E — NO-INCOME WORKS (2026-12-17): influencer collaborations, marketing shoots and complimentary works, on the LOCAL throwaway
// MongoDB only (127.0.0.1:27099); every outbound key blanked and checked before anything runs.
//   • Booked like any work, but charged nothing: price → value given, no advance / discount; no advance invoice e-mail
//   • Out of every sales figure (Bookings made, order value, the bookings list's countsTowardSales) and shown in the booking check
//     as its own group with the value given; an edit that sends no prices keeps the value; made a client work again it is a sale
//   • An advance can't be put on it (409); Work Profit shows it as a "Marketing work" (never a loss); Marketing Revenue counts its
//     costs as marketing cost
//   • The influencer's handle ties it to their Talent-list entry; their Results show the work given against what they brought in
//   • scripts/markNoIncomeWorks.mjs logic: an old influencer work "charged nothing, nothing received" is group A
//   node tests/e2e/no-income-works.e2e.mjs
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
const SECRET_KEYS = ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'META_APP_SECRET', 'META_SYSTEM_TOKEN', 'META_ACCESS_TOKEN', 'DROPBOX_ACCESS_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'ARTIST_ALLOCATION', 'ARTIST_ASSIGNMENT_GUARD', 'ARTIST_AUTO_ALLOCATE'];
for (const k of SECRET_KEYS) process.env[k] = '';
const assertNoSecrets = (where) => {
  for (const k of SECRET_KEYS) assert.equal(process.env[k], '', `SAFETY (${where}): ${k} was loaded from somewhere — stopping before any call`);
};
await mongoose.connect('mongodb://127.0.0.1:27099/no_income_works_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const mod = (p) => import(new URL(p, root));
const User = await imp('models/User.js');
const Booking = await imp('models/Booking.js');
const Lead = await imp('models/Lead.js');
const ArtistPayout = await imp('models/ArtistPayout.js');
const MarketingCelebrity = await imp('models/MarketingCelebrity.js');
const JournalEntry = await imp('models/JournalEntry.js');
const { ensureDefaultRoles } = await mod('controllers/roleController.js');
const { sanitizeErrorResponses, errorHandler } = await mod('middleware/errorMiddleware.js');
const { addDays, istDayKey } = await mod('utils/istDate.js');
const { invalidateSalesRules } = await mod('utils/salesRules.js');
const { talentExtras } = await mod('services/talent.js');
const { isInfluencerBooking } = await mod('utils/bookingIntel.js');
await mod('utils/asyncErrors.js');
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
assertNoSecrets('models');

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/bookings', await imp('routes/bookingRoutes.js'));
app.use('/api/dashboard', await imp('routes/dashboardRoutes.js'));
app.use('/api/booking-advances', await imp('routes/bookingAdvanceRoutes.js'));
app.use('/api/work-profit', await imp('routes/workProfitRoutes.js'));
app.use('/api/marketing/campaign-hub', await imp('routes/marketingCampaignHubRoutes.js'));
app.use(errorHandler);
assertNoSecrets('routes');
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;
const api = async (method, path, who, body) => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(who ? { authorization: `Bearer ${who.token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
};

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✔ ${name}`); } catch (e) { failures.push(name); console.log(`  ✖ ${name}\n      ${String(e.stack ?? e.message).split('\n').slice(0, 10).join('\n      ')}`); }
};
let n = 0;
const login = async (name, role) => {
  n += 1;
  const user = await User.create({ name, email: `u${n}@e2e.test`, password: 'secret123', role });
  return { id: String(user._id), name, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const admin = await login('Admin', 'admin');
const sales = await login('Safana', 'sales');
invalidateSalesRules();

const TODAY = istDayKey(new Date());
const D = addDays(TODAY, 10);
let phone = 9897400000;
const draft = (o = {}) => {
  const day = o.day ?? D;
  return {
    customerName: o.client ?? `Client ${phone}`,
    phone: String(++phone),
    email: `c${phone}@client.test`,
    service: 'Bridal Makeup',
    totalPrice: o.price ?? 45000,
    bookingDate: day,
    selectedDates: [day],
    bookingItems: [{ service: 'Bridal Makeup', selectedDates: [day], startTime: '10:00', endTime: '12:00', totalPrice: o.price ?? 45000 }],
    ...(o.extra ?? {}),
  };
};

const talent = await MarketingCelebrity.create({ name: 'Riya Influencer', kind: 'influencer', instagram: 'https://www.instagram.com/riya.glam/' });

console.log('No-income works');
let free;
let paid;
await check('an influencer collaboration is booked like any work but charged nothing: price → value given, no advance', async () => {
  const r = await api('POST', '/bookings', sales, draft({ client: 'Riya (collab)', extra: { workType: 'influencer', influencerHandle: '@Riya.Glam', advanceAmount: 5000, discountAmount: 1000 } }));
  assert.equal(r.status, 201, r.text);
  free = r.body;
  const b = await Booking.findById(free._id).lean();
  assert.equal(b.workType, 'influencer');
  assert.equal(b.influencerWork, true, 'an influencer collaboration takes the calendar colour');
  assert.equal(b.valueGiven, 45000);
  assert.deepEqual([b.totalPrice, b.advanceAmount, b.discountAmount], [0, 0, 0]);
  assert.deepEqual(b.bookingItems.map((i) => [i.totalPrice, i.advanceAmount]), [[0, 0]]);
  assert.equal(b.advanceStatus || '', '', 'no advance waits for Accounts');
  assert.equal(b.influencerHandle, 'riya.glam');
  assert.equal(String(b.talentId), String(talent._id), 'tied to the Talent-list person with that handle');
  assert.equal(await JournalEntry.countDocuments({ 'source.id': b._id }), 0, 'no sales voucher, no advance receipt');
});

await check('a client booking is unchanged (a sale, its price and advance kept)', async () => {
  const r = await api('POST', '/bookings', sales, draft({ client: 'Meera', extra: { workType: 'client' } }));
  assert.equal(r.status, 201, r.text);
  paid = r.body;
  const b = await Booking.findById(paid._id).lean();
  assert.deepEqual([b.workType, b.valueGiven, b.totalPrice], ['client', 0, 45000]);
  const bad = await api('POST', '/bookings', sales, draft({ extra: { workType: 'influencer', influencerHandle: 'not a handle!' } }));
  assert.equal(bad.status, 400, bad.text);
});

await check('out of the sales figures; the booking check shows it as its own group with the value given', async () => {
  const q = `from=${TODAY}&to=${TODAY}`;
  const o = await api('GET', `/dashboard/sales-overview?${q}`, admin);
  assert.equal(o.status, 200, o.text);
  assert.equal(o.body.kpis.bookings, 1, 'only the client booking is a booking made');
  assert.equal(o.body.kpis.orderValue, 45000);
  assert.deepEqual(o.body.check, { total: 2, counted: 1, waiting: 0, cancelled: 0, nonPaying: 1, notCounted: 0, valueGiven: 45000 });
  const l = await api('GET', `/dashboard/sales-overview/bookings?${q}`, admin);
  const row = l.body.bookings.find((x) => x.id === String(free._id));
  assert.deepEqual([row.bucket, row.workType, row.valueGiven, row.orderValue], ['non_paying', 'influencer', 45000, 0]);
  const list = await api('GET', '/bookings', admin);
  const rows = Array.isArray(list.body) ? list.body : (list.body.items ?? list.body.bookings ?? []);
  const byId = Object.fromEntries(rows.map((b) => [String(b._id), b]));
  assert.equal(byId[String(free._id)].countsTowardSales, false, 'Monthly Bookings leaves it out of its totals');
  assert.equal(byId[String(free._id)].workType, 'influencer');
  assert.equal(byId[String(paid._id)].countsTowardSales, true);
});

await check('an edit that sends no prices keeps the value given; made a client work again it is a sale', async () => {
  const full = (await api('GET', `/bookings/${free._id}`, admin)).body;
  const keep = { ...full, internalRemarks: 'Reel + 3 stories' };
  delete keep.bookingItems;
  delete keep.workType;
  const r = await api('PUT', `/bookings/${free._id}`, admin, keep);
  assert.equal(r.status, 200, r.text);
  let b = await Booking.findById(free._id).lean();
  assert.deepEqual([b.workType, b.valueGiven, b.totalPrice], ['influencer', 45000, 0]);
  const back = await api('PUT', `/bookings/${free._id}`, admin, { ...full, workType: 'client', bookingItems: [{ ...full.bookingItems[0], totalPrice: 30000 }] });
  assert.equal(back.status, 200, back.text);
  b = await Booking.findById(free._id).lean();
  assert.deepEqual([b.workType, b.valueGiven, b.totalPrice], ['client', 0, 30000]);
  const o = await api('GET', `/dashboard/sales-overview?from=${TODAY}&to=${TODAY}`, admin);
  assert.equal(o.body.kpis.bookings, 2, 'counted at once (the sales rule forgets its list on save)');
  // and free again
  const again = await api('PUT', `/bookings/${free._id}`, admin, { ...full, workType: 'influencer', bookingItems: [{ ...full.bookingItems[0], totalPrice: 45000 }] });
  assert.equal(again.status, 200, again.text);
  b = await Booking.findById(free._id).lean();
  assert.deepEqual([b.workType, b.valueGiven, b.totalPrice, b.advanceAmount], ['influencer', 45000, 0, 0]);
  assert.equal((await api('GET', `/dashboard/sales-overview?from=${TODAY}&to=${TODAY}`, admin)).body.kpis.bookings, 1);
});

await check('no advance can be put on it (Accounts "Edit advance")', async () => {
  const r = await api('PUT', `/booking-advances/${free._id}/amount`, admin, { amount: 5000, reason: 'paid cash' });
  assert.equal(r.status, 409, r.text);
  const zero = await api('PUT', `/booking-advances/${paid._id}/amount`, admin, { amount: 5000, reason: 'paid cash' });
  assert.equal(zero.status, 200, zero.text);
});

await check('Work Profit: a "Marketing work" with its costs, never a loss; totals show the marketing cost apart', async () => {
  await ArtistPayout.create({ employeeId: new mongoose.Types.ObjectId(), employeeName: 'Freelancer', bookingId: free._id, amount: 3000, status: 'approved' });
  const r = await api('GET', `/work-profit?from=${D}&to=${D}`, admin);
  assert.equal(r.status, 200, r.text);
  const row = r.body.items.find((x) => x.bookingId === String(free._id));
  assert.ok(row, 'the free work is listed');
  assert.deepEqual(row.flags, ['marketing']);
  assert.deepEqual([row.workType, row.valueGiven, row.costs.total, row.profit], ['influencer', 45000, 3000, -3000]);
  assert.deepEqual(r.body.totals.marketing, { works: 1, cost: 3000, valueGiven: 45000, paidWorksProfit: r.body.totals.profit + 3000 });
  const only = await api('GET', `/work-profit?from=${D}&to=${D}&flag=marketing`, admin);
  assert.deepEqual(only.body.items.map((x) => x.bookingId), [String(free._id)]);
  const loss = await api('GET', `/work-profit?from=${D}&to=${D}&flag=loss`, admin);
  assert.equal(loss.body.items.length, 0);
});

await check("Marketing Revenue: the free work's costs are marketing cost (value given shown beside)", async () => {
  const r = await api('GET', `/marketing/campaign-hub/revenue?from=${D}&to=${D}`, admin);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.costs.freeWorks, 3000);
  assert.equal(r.body.costs.freeWorksCount, 1);
  assert.equal(r.body.costs.valueGiven, 45000);
  assert.equal(r.body.costs.total, 3000);
});

await check("the influencer's Results: the work given (value + fees) against the bookings their leads brought", async () => {
  const lead = await Lead.create({ name: 'Anu', phone: '9811111111', source: 'Instagram', talentId: talent._id });
  const fromPost = await api('POST', '/bookings', sales, draft({ client: 'Anu', extra: { workType: 'client', leadId: String(lead._id) } }));
  assert.equal(fromPost.status, 201, fromPost.text);
  await Booking.updateOne({ _id: fromPost.body._id }, { $set: { leadId: lead._id } });
  const c = await MarketingCelebrity.findById(talent._id).lean();
  const mine = await talentExtras(c, [], { canSee: true });
  assert.equal(mine.results.freeWorks, 1);
  assert.equal(mine.results.valueGiven, 45000);
  assert.equal(mine.results.bookings, 1, 'the free work is not a booking they brought');
  assert.equal(mine.results.revenue, 45000);
  assert.equal(mine.results.given, 45000);
  assert.equal(mine.results.returnPerRupee, 1);
  const theirs = mine.bookings.find((x) => x.id === String(free._id));
  assert.deepEqual([theirs.workType, theirs.valueGiven], ['influencer', 45000]);
  const staffView = await talentExtras(c, [], { canSee: false });
  assert.equal(staffView.results.valueGiven, undefined, 'money is private');
});

await check('an old influencer work entered as a sale (100% discount, nothing received) is group A for the one-time script', async () => {
  const old = await Booking.create({ customerName: 'Old influencer', phone: '9800000001', service: 'Influencer shoot', bookingDate: new Date(`${D}T00:00:00Z`), serviceStart: new Date(`${D}T04:00:00Z`), serviceEnd: new Date(`${D}T06:00:00Z`), status: 'confirmed', totalPrice: 30000, discountAmount: 30000, advanceAmount: 0 });
  assert.equal(isInfluencerBooking(old.toObject()), true);
  const received = (b) => (['pending', 'rejected'].includes(b.advanceStatus || '') ? 0 : b.advanceAmount || 0) + (b.collectedAmount || 0);
  assert.equal(received(old), 0);
  assert.ok(old.totalPrice - old.discountAmount <= 0);
  assert.equal(old.workType, 'client', 'until the script marks it');
});

assertNoSecrets('end');
console.log(`\n${pass} passed, ${failures.length} failed`);
server.close();
await mongoose.disconnect();
process.exit(failures.length ? 1 : 0);
