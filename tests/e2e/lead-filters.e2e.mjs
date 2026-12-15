// End-to-end check of the Leads list's advanced filters and the "most demanded" view (GET /api/leads?…, GET /api/leads/demand):
// event dates (Date Enquired For) as IST days, several priorities / event types, place, campaign, budget, booked, follow-up; refused
// values; "Unassigned" + a search no longer overwrite each other; a salesperson sees only her own leads in both; the demand view
// ranks the event dates (places, months) most asked for, leaves out a date left at the day the lead came in, and counts the works
// already booked those days.
//
// Against a THROWAWAY local MongoDB (127.0.0.1:27099; refuses anything else, drops its database first):
//   mongod --dbpath <tmp> --port 27099 --bind_ip 127.0.0.1
//   node tests/e2e/lead-filters.e2e.mjs
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
// never reach anything outside: every outgoing service's key blank
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'META_APP_SECRET', 'META_ACCESS_TOKEN']) {
  process.env[k] = '';
}
await mongoose.connect('mongodb://127.0.0.1:27099/lead_filters_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
assert.equal(mongoose.connection.name, 'lead_filters_e2e', 'SAFETY: not our own database');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const Lead = await imp('models/Lead.js');
const Booking = await imp('models/Booking.js');
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
const { addDays, istStart, todayIst } = await import(new URL('utils/istDate.js', root));
await import(new URL('utils/asyncErrors.js', root));
await ensureDefaultRoles();

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/leads', await imp('routes/leadRoutes.js'));
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;

const call = async (path, who) => {
  const res = await fetch(`${base}${path}`, { headers: who ? { authorization: `Bearer ${who.token}` } : {} });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
};
const names = (r) => (r.body.items ?? []).map((l) => l.name).sort();

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✔ ${name}`); } catch (e) { failures.push(name); console.log(`  ✖ ${name}\n      ${String(e.message).split('\n').slice(0, 6).join('\n      ')}`); }
};

let n = 0;
const login = async (name, role) => {
  n += 1;
  const user = await User.create({ name, email: `u${n}@e2e.test`, password: 'secret123', role });
  return { id: String(user._id), user, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const admin = await login('Admin', 'admin');
const sana = await login('Sana Sales', 'sales');

// ── the leads: event days in IST, typed in some days before ──
const today = todayIst();
const D10 = addDays(today, 10);
const D20 = addDays(today, 20);
const D200 = addDays(today, 200);
const at = (day, hhmm = '00:00') => new Date(`${day}T${hhmm}:00+05:30`);
const camp = new mongoose.Types.ObjectId();
const ago = (days) => at(addDays(today, -days), '11:00');
let seq = 9000000000;
const lead = (name, o = {}) => ({
  name,
  phone: String((seq += 1)),
  source: 'Instagram',
  status: 'New',
  priority: 'Warm',
  eventType: 'Wedding',
  location: '',
  district: '',
  city: '',
  campaignId: null,
  budget: null,
  bookingId: null,
  followUpDate: null,
  assignedTo: null,
  createdAt: ago(5),
  leadDate: ago(5),
  enquiryDate: at(D10), // midnight IST = the evening before in UTC: the day must still be D10
  ...o,
});
await Lead.collection.insertMany([
  lead('Asha', { priority: 'Hot', district: 'Kozhikode', budget: 80000, campaignId: camp, assignedTo: sana.user._id }),
  lead('Bindu', { priority: 'Hot', district: 'kozhikode ', eventType: 'reception', budget: 150000 }),
  lead('Chitra', { status: 'Converted', bookingId: new mongoose.Types.ObjectId(), location: 'Kochi', budget: 60000 }),
  lead('Deepa', { status: 'Lost', priority: 'Cold', location: 'Kochi' }),
  lead('Esha', { enquiryDate: at(D20, '18:00'), district: 'Thrissur', status: 'Follow-up', followUpDate: new Date(Date.now() - 3600e3), assignedTo: sana.user._id }),
  lead('Fida', { enquiryDate: at(D20, '09:00'), district: 'Thrissur', priority: 'Nurture', status: 'Follow-up', followUpDate: new Date(Date.now() + 864e5) }),
  lead('Gita', { enquiryDate: at(D200), city: 'Dubai', location: 'Dubai' }),
  // no date chosen: the form's default — the event date is the day the lead came in
  lead('Hima', { createdAt: at(today, '10:00'), leadDate: at(today, '10:00'), enquiryDate: at(today, '10:00'), district: 'Kozhikode' }),
  lead('Indu', { priority: 'Hot', district: 'Kozhikode', assignedTo: null }),
]);
// the works already booked: two on D10 (one on a package day), a cancelled one, one pending — only live works count
await Booking.collection.insertMany([
  { status: 'confirmed', selectedDates: [D10], bookingItems: [] },
  { status: 'completed', selectedDates: [], bookingItems: [{ selectedDates: [D10] }] },
  { status: 'cancelled', selectedDates: [D10], bookingItems: [] },
  { status: 'pending', selectedDates: [D10], bookingItems: [] },
  { status: 'confirmed', selectedDates: [D20], bookingItems: [] },
]);

console.log('Advanced filters');
await check('event dates are IST days of "Date Enquired For" — a lead at midnight IST is on its own day', async () => {
  const r = await call(`/leads?limit=50&eventFrom=${D10}&eventTo=${D10}`, admin);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(names(r), ['Asha', 'Bindu', 'Chitra', 'Deepa', 'Indu']);
  assert.deepEqual(names(await call(`/leads?limit=50&eventFrom=${D20}`, admin)), ['Esha', 'Fida', 'Gita']);
  assert.deepEqual(names(await call(`/leads?limit=50&eventTo=${today}`, admin)), ['Hima']);
});
await check('several priorities and event types at once; place by name, any case', async () => {
  assert.deepEqual(names(await call('/leads?limit=50&priority=Hot,Nurture', admin)), ['Asha', 'Bindu', 'Fida', 'Indu']);
  assert.deepEqual(names(await call('/leads?limit=50&priority=Hot', admin)), ['Asha', 'Bindu', 'Indu'], 'one priority as before');
  assert.deepEqual(names(await call('/leads?limit=50&eventType=RECEPTION', admin)), ['Bindu']);
  assert.deepEqual(names(await call('/leads?limit=50&district=kozhikode', admin)), ['Asha', 'Bindu', 'Hima', 'Indu']);
  assert.deepEqual(names(await call('/leads?limit=50&city=dubai', admin)), ['Gita']);
});
await check('campaign (or none), budget range, booked or not, follow-up due', async () => {
  assert.deepEqual(names(await call(`/leads?limit=50&campaign=${camp}`, admin)), ['Asha']);
  assert.equal((await call('/leads?limit=50&campaign=none', admin)).body.items.length, 8);
  assert.deepEqual(names(await call('/leads?limit=50&budgetMin=70000', admin)), ['Asha', 'Bindu']);
  assert.deepEqual(names(await call('/leads?limit=50&budgetMin=50000&budgetMax=100000', admin)), ['Asha', 'Chitra']);
  assert.deepEqual(names(await call('/leads?limit=50&booked=yes', admin)), ['Chitra']);
  assert.equal((await call('/leads?limit=50&booked=no', admin)).body.items.length, 8);
  assert.deepEqual(names(await call('/leads?limit=50&followUp=overdue', admin)), ['Esha']);
  assert.deepEqual(names(await call('/leads?limit=50&followUp=upcoming', admin)), ['Fida']);
  assert.equal((await call('/leads?limit=50&followUp=none', admin)).body.items.length, 7);
});
await check('filters add up; the stats follow the filtered leads', async () => {
  const r = await call(`/leads?limit=50&priority=Hot&eventFrom=${D10}&eventTo=${D10}&district=Kozhikode`, admin);
  assert.deepEqual(names(r), ['Asha', 'Bindu', 'Indu']);
  assert.equal(r.body.stats?.total ?? r.body.totalItems, 3);
});
await check('"Unassigned" and a search no longer overwrite each other', async () => {
  assert.deepEqual(names(await call('/leads?limit=50&search=Asha', admin)), ['Asha']);
  assert.deepEqual(names(await call('/leads?limit=50&salesperson=Unassigned&search=Asha', admin)), [], 'Asha is assigned: the search kept the Unassigned filter');
  assert.deepEqual(names(await call('/leads?limit=50&salesperson=Unassigned&search=sha', admin)), [], 'Asha and Esha are both assigned');
  assert.deepEqual(names(await call('/leads?limit=50&salesperson=Unassigned&search=ndu', admin)), ['Bindu', 'Indu']);
});
await check('a wrong value is refused in plain words — never quietly ignored, never an operator', async () => {
  for (const [q, word] of [['priority=Boiling', /priority/], [`eventFrom=${D20}&eventTo=${D10}`, /before/], ['eventFrom=12-12-2026', /calendar/], ['budgetMin=lots', /rupees/], ['booked=maybe', /booked/], ['followUp=later', /follow-up/], ['campaign=xyz', /campaign/]]) {
    const r = await call(`/leads?${q}`, admin);
    assert.equal(r.status, 400, q);
    assert.match(r.body.message, word, q);
  }
  const op = await call('/leads?limit=50&status[$ne]=x&priority[$ne]=x', admin);
  assert.equal(op.status, 200, op.text);
  assert.equal(op.body.items.length, 0, 'an object is no status at all');
});
await check('a salesperson sees only her own leads, filters or not', async () => {
  assert.deepEqual(names(await call('/leads?limit=50', sana)), ['Asha', 'Esha']);
  assert.deepEqual(names(await call('/leads?limit=50&salesperson=Unassigned', sana)), ['Asha', 'Esha'], 'she cannot widen it');
  assert.deepEqual(names(await call(`/leads?limit=50&eventFrom=${D20}`, sana)), ['Esha']);
});

console.log('Most demanded');
await check('dates: the event days most asked for, the next 90 days by default — counts, places, works booked', async () => {
  const r = await call('/leads/demand', admin);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.from, r.body.to], [today, addDays(today, 89)]);
  assert.deepEqual(r.body.rows.map((x) => [x.key, x.leads]), [[D10, 5], [D20, 2]], 'D200 is past the window; Hima has no chosen date');
  const d10 = r.body.rows[0];
  assert.deepEqual([d10.open, d10.hot, d10.converted, d10.lost], [3, 3, 1, 1]);
  assert.deepEqual(d10.topPlaces[0], { place: 'Kozhikode', leads: 3 }, 'one place, however typed');
  assert.equal(d10.works, 2, 'only live works: the cancelled and the pending one do not count');
  assert.equal(r.body.rows[1].works, 1);
  assert.match(d10.label, /^\w{3} \d{1,2} \w{3} \d{4}$/);
  assert.equal(r.body.undated, 1, 'Hima: left at the day she came in');
  assert.equal(r.body.dated, 7);
  assert.deepEqual(r.body.totals, { leads: 7, open: 5, hot: 3, converted: 1, lost: 1, works: 3 }, 'the whole window: every dated lead and every live work');
  assert.deepEqual(r.body.trend, [{ key: D10, leads: 5 }, { key: D20, leads: 2 }], 'the demand through the window, day by day');
});
await check('a wider window, by month and by place; the list\'s filters apply', async () => {
  const wide = await call(`/leads/demand?from=${today}&to=${addDays(today, 365)}`, admin);
  assert.deepEqual(wide.body.rows.map((x) => x.key), [D10, D20, D200]);
  const months = await call(`/leads/demand?by=month&from=${today}&to=${addDays(today, 365)}`, admin);
  assert.equal(months.body.rows.reduce((t, x) => t + x.leads, 0), 8);
  assert.match(months.body.rows.at(-1).label, /^\w{3} \d{4}$/);
  assert.deepEqual(months.body.trend.map((x) => x.key), [...new Set([D10, D20, D200].map((d) => d.slice(0, 7)))], 'month by month');
  const places = await call('/leads/demand?by=place', admin);
  assert.equal(places.body.totals.works, 3, 'the summary still counts the works booked');
  assert.deepEqual(places.body.rows.map((x) => [x.label, x.leads]), [['Kozhikode', 3], ['Kochi', 2], ['Thrissur', 2]]);
  assert.equal(places.body.noPlace, 0);
  const hot = await call(`/leads/demand?priority=Hot&eventFrom=${D200}`, admin);
  assert.deepEqual(hot.body.rows.map((x) => [x.key, x.leads]), [[D10, 3]], 'Hot only; the list\'s own event dates do not narrow the window');
});
await check('a salesperson\'s demand counts only her leads; a wrong window or grouping is refused', async () => {
  const r = await call('/leads/demand', sana);
  assert.deepEqual(r.body.rows.map((x) => [x.key, x.leads]), [[D10, 1], [D20, 1]]);
  assert.equal((await call('/leads/demand?by=$where', admin)).status, 400);
  assert.equal((await call(`/leads/demand?from=${D20}&to=${D10}`, admin)).status, 400);
  assert.equal((await call(`/leads/demand?from=${today}&to=${addDays(today, 900)}`, admin)).status, 400);
  assert.equal((await call('/leads/demand', null)).status, 401);
});
assert.ok(istStart(today));

console.log(`\n${pass} passed, ${failures.length} failed`);
server.close();
await mongoose.disconnect();
if (failures.length) {
  console.log(`FAILED:\n - ${failures.join('\n - ')}`);
  process.exit(1);
}
