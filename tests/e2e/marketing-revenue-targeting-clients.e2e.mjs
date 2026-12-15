// End-to-end check of Marketing Revenue (#4), campaign targeting (#6) and the Clients list (#5) — against a THROWAWAY local MongoDB (needs
// a mongod on 127.0.0.1:27099; refuses to run against anything else and drops its database first):
//
//   mkdir -p /tmp/lead-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/lead-e2e --fork --logpath /tmp/lead-e2e/log
//   node tests/e2e/marketing-revenue-targeting-clients.e2e.mjs
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
// NOTHING leaves this machine: every outbound service's key is blanked before the code under test loads the real .env.
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET']) {
  process.env[k] = '';
}
await mongoose.connect('mongodb://127.0.0.1:27099/marketing_rev_target_clients_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const Employee = await imp('models/Employee.js');
const Region = await imp('models/Region.js');
const District = await imp('models/District.js');
const Campaign = await imp('models/Campaign.js');
const Metric = await imp('models/CampaignDailyMetric.js');
const Lead = await imp('models/Lead.js');
const Booking = await imp('models/Booking.js');
const Review = await imp('models/Review.js');
const Shoot = await imp('models/MarketingShoot.js');
const GstSetting = await imp('models/GstSetting.js');
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
const { istDay, addDays } = await import(new URL('utils/marketingTeamStats.js', root));
const { invalidateSalesRules } = await import(new URL('utils/salesRules.js', root));
const { sourceLabelOf, sourceKeyOf } = await import(new URL('utils/marketingLeadStages.js', root));
await import(new URL('utils/asyncErrors.js', root));
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/marketing', await imp('routes/marketingRoutes.js'));
app.use('/api/marketing/campaign-hub', await imp('routes/marketingCampaignHubRoutes.js'));
app.use('/api/reviews', await imp('routes/reviewRoutes.js'));
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const origin = `http://127.0.0.1:${server.address().port}/api`;

const call = async (method, path, who, body) => {
  const res = await fetch(`${origin}${path}`, { method, headers: { 'content-type': 'application/json', ...(who ? { authorization: `Bearer ${who.token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
};
const hub = (m, p, w, b) => call(m, `/marketing/campaign-hub${p}`, w, b);

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✔ ${name}`); } catch (e) { failures.push(name); console.log(`  ✖ ${name}\n      ${String(e.message).split('\n').slice(0, 14).join('\n      ')}`); }
};

// ── people, places ────────────────────────────────────────────────────────────
let n = 0;
const login = async (key, role, extra = {}) => {
  n += 1;
  const emp = await Employee.create({ name: key, department: 'Marketing' });
  const user = await User.create({ name: key, email: `${key}${n}@e2e.test`, password: 'secret123', role, employeeId: emp._id, ...extra });
  return { id: String(user._id), name: key, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const boss = await login('boss', 'marketing_admin');
const outsider = await login('outsider', 'crm');
const { default: Role } = await import(new URL('models/Role.js', root));
await Role.updateOne({ key: 'marketing_staff' }, { $setOnInsert: { key: 'marketing_staff', label: 'Marketing staff', permissions: ['marketing'] } }, { upsert: true });
const preethi = await login('Preethi', 'marketing_staff');
invalidateSalesRules();
// prices include 18% GST: every booking value is read ex-GST (₹11,800 → ₹10,000)
await GstSetting.create({ enabled: true, rate: 18, pricesIncludeTax: true });

const kerala = await Region.create({ name: 'Kerala' });
const kozhikode = await District.create({ name: 'Kozhikode', region: kerala._id });
const malappuram = await District.create({ name: 'Malappuram', region: kerala._id });
const K = String(kozhikode._id);
const M = String(malappuram._id);

const today = istDay(new Date());
const d1 = addDays(today, -1);
const d2 = addDays(today, -2);
const from = addDays(today, -6);
const to = today;
const at = (day, hh = '11') => new Date(`${day}T${hh}:00:00+05:30`);
let ph = 9000000000;
let bkn = 0;
const mkLead = (extra = {}) => Lead.create({ name: `Lead ${++ph}`, phone: String(ph), source: 'Paid Ads Leads', leadDate: at(d1, '09'), ...extra });
const mkBooking = (extra = {}) =>
  Booking.create({
    bookingNumber: `RTC-${++bkn}`,
    customerName: `Bride ${bkn}`,
    phone: `98765${String(bkn).padStart(5, '0')}`,
    email: `bride${bkn}@gmail.com`,
    service: 'Bridal',
    bookingDate: at(d1, '06'),
    serviceStart: at(d1, '10'),
    serviceEnd: at(d1, '14'),
    totalPrice: 11800,
    status: 'confirmed',
    address: '12 Rose Villa, Beach Road',
    createdBy: boss.id,
    createdAt: at(d1),
    ...extra,
  });

// ── #6 targeting: a campaign aimed at places, a culture and a season ───────────
console.log('\n— campaign targeting —');
let eid;
await check('a campaign saves its targets: district names from the list, pincodes typed any way, cultures and a season checked', async () => {
  const bad = await hub('POST', '/campaigns', preethi, { title: 'Eid looks', targetDistricts: ['64b7f0c2a1b2c3d4e5f60718'] });
  assert.equal(bad.status, 400, bad.text);
  assert.equal(bad.body.field, 'targetDistricts', 'a district not in the list');
  for (const [b, field] of [[{ targetPincodes: '67300' }, 'targetPincodes'], [{ targetCultures: ['Sikh'] }, 'targetCultures'], [{ targetSeason: 'halloween' }, 'targetSeason']]) {
    const r = await hub('POST', '/campaigns', preethi, { title: 'Eid looks', ...b });
    assert.equal(r.status, 400, JSON.stringify(b));
    assert.equal(r.body.field, field);
  }
  const r = await hub('POST', '/campaigns', preethi, { title: 'Eid looks', brand: 'kerala', targetDistricts: [K], targetPincodes: '673 001', targetCultures: ['muslim'], targetSeason: 'ramadan_eid', startDate: from });
  assert.equal(r.status, 201, r.text);
  eid = r.body;
  assert.deepEqual(eid.targets, { districts: [{ id: K, name: 'Kozhikode' }], pincodes: ['673001'], cultures: ['Muslim'], season: 'ramadan_eid', seasonLabel: 'Ramadan / Eid', any: true });
  const stored = await Campaign.findById(eid.id).lean();
  assert.equal(stored.targetDistricts[0].name, 'Kozhikode', 'the name is kept on the campaign');
});
await check('changing a campaign changes only the targets sent; clearing a list clears it', async () => {
  const r = await hub('PUT', `/campaigns/${eid.id}`, preethi, { targetPincodes: [] });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.targets.pincodes, []);
  assert.deepEqual(r.body.targets.districts, [{ id: K, name: 'Kozhikode' }], 'not sent → kept');
  const back = await hub('PUT', `/campaigns/${eid.id}`, preethi, { targetPincodes: ['673001'] });
  assert.deepEqual(back.body.targets.pincodes, ['673001']);
  const s = (await hub('GET', '/setup', preethi)).body;
  assert.ok(s.seasons.some((x) => x.key === 'onam') && s.cultures.includes('Christian'), 'the pickers come with the setup');
});

// the campaign's leads of the week, and their bookings
const LA = await mkLead({ campaignId: eid.id, districtId: K, pincode: '673010' }); // in the target district → booked, Muslim
const LB = await mkLead({ campaignId: eid.id, geo: { pincode: '673001', districtId: M } }); // in the target pincode → not booked
const LC = await mkLead({ campaignId: eid.id, districtId: M, pincode: '676505' }); // outside → booked, Hindu
await mkLead({ campaignId: eid.id }); // place not known
const BA = await mkBooking({ leadId: LA._id, culture: 'Muslim', districtId: K, venueGeo: { area: 'Feroke', districtId: K, districtName: 'Kozhikode', pincode: '673631' } });
const BC = await mkBooking({ leadId: LC._id, totalPrice: 23600, service: 'Muhurtham bridal', districtId: M, venueGeo: { districtId: M, districtName: 'Malappuram', pincode: '676505' } });
// not marketing: a walk-in with no campaign, and a booking with no lead
const LW = await mkLead({ source: 'Walk-in' });
const BW = await mkBooking({ leadId: LW._id, culture: 'Christian' });
const BX = await mkBooking({ totalPrice: 5900 });
// a booking that is cancelled counts nowhere
await mkBooking({ leadId: LB._id, status: 'cancelled', totalPrice: 99999 });

await check("a campaign's page says whether it reached its targets: leads, booked and revenue (ex-GST) per target; outside; not known", async () => {
  const r = await hub('GET', `/campaigns/${eid.id}?from=${from}&to=${to}`, preethi);
  assert.equal(r.status, 200, r.text);
  const t = r.body.targeting;
  assert.ok(t, 'aimed at places and a culture → a report');
  assert.deepEqual(t.places.rows, [
    { kind: 'district', key: K, label: 'Kozhikode', leads: 1, booked: 1, revenue: 10000 },
    { kind: 'pincode', key: '673001', label: '673001', leads: 1, booked: 0, revenue: 0 },
  ]);
  assert.deepEqual(t.places.onTarget, { leads: 2, booked: 1, revenue: 10000 });
  assert.deepEqual(t.places.outside, { leads: 1, booked: 1, revenue: 20000 });
  assert.deepEqual(t.places.noPlace, { leads: 1, booked: 0, revenue: 0 });
  assert.equal(t.places.onTargetPct, 66.7);
  assert.deepEqual(t.cultures.rows, [{ kind: 'culture', key: 'Muslim', label: 'Muslim', booked: 1, revenue: 10000 }]);
  assert.deepEqual(t.cultures.other, { booked: 1, revenue: 20000 }, 'the Hindu booking (read from "Muhurtham")');
  assert.deepEqual(t.cultures.unknown, { booked: 0, revenue: 0 });
  const plain = (await hub('POST', '/campaigns', preethi, { title: 'Not aimed' })).body;
  assert.equal((await hub('GET', `/campaigns/${plain.id}?from=${from}&to=${to}`, preethi)).body.targeting, null);
  await Campaign.deleteOne({ _id: plain.id });
});
await check('suggestions: where demand was (last 12 months, or the same dates last year) — districts, pincodes, cultures', async () => {
  const r = await hub('GET', '/targeting/suggest', preethi);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.basis, 'last_12_months');
  const names = r.body.districts.map((d) => d.name);
  assert.deepEqual(names.slice(0, 2).sort(), ['Kozhikode', 'Malappuram']);
  assert.ok(r.body.pincodes.some((p) => p.code === '676505' && p.district === 'Malappuram' && p.bookings === 1 && p.leads === 1));
  assert.deepEqual(r.body.cultures.map((c) => c.culture).sort(), ['Christian', 'Hindu', 'Muslim']);
  assert.equal(r.body.totals.bookings, 4, 'live bookings only');
  const last = await hub('GET', `/targeting/suggest?start=${addDays(today, 2)}&end=${addDays(today, 30)}`, preethi);
  assert.equal(last.body.basis, 'same_dates_last_year');
  assert.equal(last.body.totals.leads, 0, 'nothing a year ago');
  assert.equal((await hub('GET', '/targeting/suggest?start=12-01-2026', preethi)).status, 400);
  assert.equal((await hub('GET', '/targeting/suggest?brand=mars', preethi)).status, 400);
  assert.equal((await hub('GET', '/targeting/suggest', outsider)).status, 403);
});

// ── #4 revenue ────────────────────────────────────────────────────────────────
console.log('\n— marketing revenue —');
await check('revenue = bookings from marketing leads (booked date, ex-GST); cost = ad spend + offline + approved shoots; return and share', async () => {
  await Metric.create({ campaignId: eid.id, day: d1, spend: 3000 });
  const flyers = await Campaign.create({ title: 'Flyers at the expo', channel: 'Flyers', brand: 'kerala' });
  await Metric.create({ campaignId: flyers._id, day: d2, spend: 1000 });
  await Shoot.create({ title: 'Eid lookbook', shootDate: d2, brand: 'kerala', approvedCost: 2000 });
  await Shoot.create({ title: 'Cancelled shoot', shootDate: d2, brand: 'kerala', approvedCost: 9000, status: 'cancelled' });
  const r = await hub('GET', `/revenue?from=${from}&to=${to}`, preethi);
  assert.equal(r.status, 200, r.text);
  const k = r.body.kpis;
  assert.equal(k.revenue.now, 30000, 'BA 10,000 + BC 20,000');
  assert.equal(k.bookings.now, 2);
  assert.equal(k.cost.now, 6000, 'ad spend 3,000 + flyers 1,000 + shoot 2,000 (the cancelled one is out)');
  assert.equal(k.return.now, 5);
  assert.deepEqual(r.body.allSales, { revenue: 45000, bookings: 4 }, '+ the walk-in 10,000 and the booking with no lead 5,000');
  assert.equal(k.share.now, 66.7);
  assert.deepEqual([r.body.costs.adSpend, r.body.costs.offlineEvents, r.body.costs.shoots], [3000, 1000, 2000]);
  const camp = r.body.campaigns.find((c) => c.id === eid.id);
  assert.deepEqual([camp.bookings, camp.revenue, camp.spend, camp.return], [2, 30000, 3000, 10]);
  assert.ok(r.body.sources.some((s) => s.key === 'no_lead' && s.bookings === 1));
  assert.equal((await hub('GET', `/revenue?from=${to}&to=${from}`, preethi)).status, 400);
  assert.equal((await hub('GET', '/revenue', outsider)).status, 403);
  assert.equal((await hub('GET', '/revenue', null)).status, 401);
});

// ── #5 clients ────────────────────────────────────────────────────────────────
console.log('\n— clients —');
const RA = await Review.create({ booking: BA._id, token: 'tok-a', brideName: 'Bride 1', status: 'pending', sentAt: at(d1, '20') });
await Review.create({ booking: BC._id, token: 'tok-c', brideName: 'Bride 2', status: 'pending', sentAt: at(d1, '20') });
await check('the review form asks for contact consent; a submitted tick is saved', async () => {
  const form = await call('GET', '/reviews/form/tok-a');
  assert.equal(form.status, 200);
  assert.match(form.text, /name="contactConsent"/);
  assert.match(form.text, /You may contact me about offers and new looks\./);
  const s = await call('POST', '/reviews/submit/tok-a', null, { overall: 5, makeup: 5, nps: 10, likedMost: 'The eyes', testimonial: 'Loved it', marketingConsent: true, contactConsent: true, instagram: '@bride1' });
  assert.equal(s.status, 200, s.text);
  const saved = await Review.findById(RA._id).lean();
  assert.equal(saved.contactConsent, true);
  const s2 = await call('POST', '/reviews/submit/tok-c', null, { overall: 3, nps: 6, tagConsent: true, instagram: '@bride2', couldBeBetter: 'Late by 20 min' });
  assert.equal(s2.status, 200, s2.text);
  await Review.updateOne({ booking: BC._id }, { $set: { managerComments: 'called her', complaint: true } });
});
await check('the Clients list: live bookings by event date, contact masked unless she agreed, her answers, no address or staff notes', async () => {
  const r = await call('GET', `/marketing/clients?from=${from}&to=${to}`, preethi);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.total, 4, 'the cancelled booking is not a client');
  const a = r.body.items.find((x) => x.bookingNumber === BA.bookingNumber);
  const c = r.body.items.find((x) => x.bookingNumber === BC.bookingNumber);
  const w = r.body.items.find((x) => x.bookingNumber === BW.bookingNumber);
  assert.equal(a.phone, BA.phone, 'she ticked contact');
  assert.equal(a.email, BA.email);
  assert.equal(a.review.instagram, '@bride1');
  assert.deepEqual([a.area, a.district, a.pincode, a.culture, a.value, a.source, a.campaign], ['Feroke', 'Kozhikode', '673631', 'Muslim', 10000, sourceLabelOf(sourceKeyOf('Paid Ads Leads')), 'Eid looks']);
  assert.match(c.phone, /^98•+\d\d$/, 'no contact tick → masked');
  assert.equal(c.email, 'b•••@gmail.com');
  assert.equal(c.review.instagram, '@bride2', 'tag consent shows her handle');
  assert.equal(c.review.couldBeBetter, 'Late by 20 min');
  assert.equal(c.culture, 'Hindu');
  assert.equal(w.review.state, 'not_sent');
  assert.match(w.phone, /•/);
  assert.equal(r.text.includes('Rose Villa'), false, 'no street address');
  assert.equal(r.text.includes('called her') || r.text.includes('"complaint"'), false, 'no management block');
  assert.equal(r.text.includes('tok-a'), false, 'no review link token');
  const k = r.body.kpis;
  assert.deepEqual([k.clients, k.reviewsSent, k.reviewed, k.responseRate, k.avgRating, k.nps, k.mayContact, k.mayUse, k.mayTag], [4, 2, 2, 100, 4, 0, 1, 1, 1]);
});
await check('filters, search (never by phone), a page, every row for the export; refusals', async () => {
  const q = (extra) => call('GET', `/marketing/clients?from=${from}&to=${to}${extra}`, preethi).then((x) => x.body);
  assert.equal((await q(`&district=${K}`)).total, 1);
  assert.equal((await q('&culture=Muslim')).total, 1);
  assert.equal((await q('&review=submitted')).total, 2);
  assert.equal((await q('&review=not_sent')).total, 2);
  assert.equal((await q('&consent=contact')).total, 1);
  assert.equal((await q('&rating=3minus')).total, 1);
  assert.equal((await q(`&q=${BA.bookingNumber}`)).total, 1);
  assert.equal((await q(`&q=${BC.phone.slice(0, 6)}`)).total, 0, 'a phone is not searchable');
  const p = await q('&size=10&page=1');
  assert.equal(p.items.length, 4);
  const all = await q('&all=1');
  assert.equal(all.items.length, 4);
  assert.equal(all.exportCapped, false);
  assert.equal((await call('GET', `/marketing/clients?culture=Sikh`, preethi)).status, 400);
  assert.equal((await call('GET', `/marketing/clients?from=${to}&to=${from}`, preethi)).status, 400);
  assert.equal((await call('GET', '/marketing/clients', outsider)).status, 403);
  assert.equal((await call('GET', '/marketing/clients', null)).status, 401);
});

await mongoose.connection.dropDatabase();
server.close();
await mongoose.disconnect();
console.log(`\n${pass} passed${failures.length ? `, ${failures.length} FAILED:\n - ${failures.join('\n - ')}` : ''}`);
process.exit(failures.length ? 1 : 0);
