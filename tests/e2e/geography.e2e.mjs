// End-to-end check of the GEOGRAPHY SCREEN (2026-12-02):
//   1. only admin / manager / a role with the Services permission change geography (any other login is refused); everyone still reads;
//   2. a place still in use (pincodes, bookings, prices, teams…) is never deleted — 409 with what uses it; an unused one is;
//   3. the tree: Zone › State › Region › District with pincode, booking and lead numbers (a booking placed by its Geography pincode),
//      the region's artist teams, and the levels with no parent;
//   4. search: a pincode, its first digits, a post office, a district (any spelling), a pincode India Post knows that isn't ours;
//   5. things to fix: the same district twice, a district with no region, a region with no team, India Post disagreeing, pincodes
//      used in bookings but missing;
//   6. a district's pincodes with their post offices; move / deactivate / add in bulk.
// Against a THROWAWAY local MongoDB (127.0.0.1:27099; refuses anything else, drops its database first). No outside request is allowed.
//   node tests/e2e/geography.e2e.mjs
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'META_APP_SECRET', 'META_SYSTEM_TOKEN', 'DROPBOX_ACCESS_TOKEN']) {
  process.env[k] = '';
}
const realFetch = globalThis.fetch;
const outbound = [];
globalThis.fetch = (url, opts) => {
  if (!String(url).startsWith('http://127.0.0.1:')) {
    outbound.push(String(url));
    return Promise.reject(new Error(`SAFETY: no outside request in this test (${url})`));
  }
  return realFetch(url, opts);
};
await mongoose.connect('mongodb://127.0.0.1:27099/geography_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) if (f.endsWith('.js')) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const mod = (p) => import(new URL(p, root));
const User = await imp('models/User.js');
const Role = await imp('models/Role.js');
const Employee = await imp('models/Employee.js');
const Booking = await imp('models/Booking.js');
const Lead = await imp('models/Lead.js');
const Zone = await imp('models/Zone.js');
const State = await imp('models/State.js');
const Region = await imp('models/Region.js');
const District = await imp('models/District.js');
const Pincode = await imp('models/Pincode.js');
const PincodeDirectory = await imp('models/PincodeDirectory.js');
const ArtistTeam = await imp('models/ArtistTeam.js');
const { ensureDefaultRoles } = await mod('controllers/roleController.js');
const { sanitizeErrorResponses, errorHandler } = await mod('middleware/errorMiddleware.js');
const { _resetTeamCache } = await mod('services/artistTeams.js');
await mod('utils/asyncErrors.js');
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
for (const [path, file] of [['zones', 'zoneRoutes'], ['states', 'stateRoutes'], ['regions', 'regionRoutes'], ['districts', 'districtRoutes'], ['pincodes', 'pincodeRoutes'], ['geography', 'geographyRoutes']]) {
  app.use(`/api/${path}`, await imp(`routes/${file}.js`));
}
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;
const api = async (method, path, who, body) => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(who ? { authorization: `Bearer ${who.token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = {};
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, body: json, text };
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

// ── the world ────────────────────────────────────────────────────────────────
const south = await Zone.create({ name: 'South Zone' });
const kerala = await State.create({ name: 'Kerala', zone: south._id });
await State.create({ name: 'Goa', zone: new mongoose.Types.ObjectId() }); // its zone was deleted
const north = await Region.create({ name: 'Kerala North', state: kerala._id });
const sth = await Region.create({ name: 'Kerala South', state: kerala._id });
const kkd = await District.create({ name: 'Kozhikkode', region: north._id });
const mlp = await District.create({ name: 'Malappuram', region: north._id });
const klm = await District.create({ name: 'Kollam', region: sth._id });
const kgd1 = await District.create({ name: 'Kasargod', region: north._id });
const kgd2 = await District.create({ name: 'Kasaragod', region: north._id }); // the same district twice
await District.create({ name: 'Wayanad', region: new mongoose.Types.ObjectId() }); // its region was deleted
const pins = await Pincode.create([
  { code: '673001', district: kkd._id },
  { code: '673631', district: kkd._id },
  { code: '673101', district: kkd._id },
  { code: '676505', district: mlp._id }, // India Post: Malappuram
  { code: '676101', district: kkd._id }, // India Post: Malappuram — filed under the wrong district here
  { code: '691001', district: klm._id },
  { code: '671121', district: kgd1._id },
]);
const pinId = (code) => String(pins.find((p) => p.code === code)._id);
await PincodeDirectory.create([
  { code: '673001', area: 'Kozhikode H.O', district: 'KOZHIKODE', districtKey: 'kozhikode', state: 'KERALA', offices: [{ name: 'Kozhikode H.O' }, { name: 'Kozhikode Beach S.O' }] },
  { code: '673631', area: 'Feroke S.O', district: 'KOZHIKODE', districtKey: 'kozhikode', state: 'KERALA', offices: [{ name: 'Feroke S.O' }, { name: 'Chungam B.O' }] },
  { code: '673101', area: 'Vadakara H.O', district: 'KOZHIKODE', districtKey: 'kozhikode', state: 'KERALA', offices: [{ name: 'Vadakara H.O' }] },
  { code: '676505', area: 'Malappuram S.O', district: 'MALAPPURAM', districtKey: 'malappuram', state: 'KERALA', offices: [{ name: 'Malappuram S.O' }] },
  { code: '676101', area: 'Tirur S.O', district: 'MALAPPURAM', districtKey: 'malappuram', state: 'KERALA', offices: [{ name: 'Tirur S.O' }] },
  { code: '691001', area: 'Kollam H.O', district: 'KOLLAM', districtKey: 'kollam', state: 'KERALA', offices: [{ name: 'Kollam H.O' }] },
  { code: '673571', area: 'Thamarassery S.O', district: 'KOZHIKODE', districtKey: 'kozhikode', state: 'KERALA', offices: [{ name: 'Thamarassery S.O' }] }, // not ours
]);

let n = 0;
const login = async (name, role) => {
  n += 1;
  const user = await User.create({ name, email: `u${n}@e2e.test`, password: 'secret123', role });
  return { id: String(user._id), name, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
await Role.create({ key: 'geo_keeper', label: 'Geo keeper', permissions: ['services'] });
const admin = await login('Admin', 'admin');
const manager = await login('Mona', 'manager');
const keeper = await login('Kiran', 'geo_keeper');
const sales = await login('Sam', 'sales');
const crm = await login('Sana', 'crm');

// a team in Kerala North; none in Kerala South
const lead = await Employee.create({ name: 'Irfana', phone: '9200000010', artistRole: 'artist', status: 'active', type: 'in-house' });
await ArtistTeam.create({ leadEmployeeId: lead._id, regionId: north._id, preferredDistrictIds: [kkd._id] });
_resetTeamCache();

// bookings and leads this year: a Calicut pincode priced under Kollam counts for Kozhikkode (its Geography pincode); one cancelled;
// an unlisted pincode (673571) used twice; a lead with no place
const now = new Date();
// written raw: only the fields the counts read
const bk = (o) => ({ customerName: 'C', phone: String(9000000000 + ++n), service: 'Bridal Makeup', bookingDate: now, status: 'confirmed', createdAt: now, ...o });
await Booking.collection.insertMany([
  bk({ pincode: '673001', districtId: klm._id }),
  bk({ pincode: '673631', districtId: kkd._id }),
  bk({ pincode: '691001', districtId: klm._id }),
  bk({ pincode: '691001', districtId: klm._id, status: 'cancelled' }),
  bk({ pincode: '673571', districtId: kkd._id }),
  bk({ pincode: '673571', districtId: kkd._id }),
]);
await Lead.collection.insertMany([
  { name: 'L1', phone: '8000000001', pincode: '676505', createdAt: now },
  { name: 'L2', phone: '8000000002', pincode: '', createdAt: now },
]);

console.log('\n— 1. who may change geography —');
await check('sales and CRM can still READ the lists, but not add, edit or delete anything (403)', async () => {
  assert.equal((await api('GET', '/pincodes', sales)).status, 200);
  assert.equal((await api('GET', '/districts', crm)).status, 200);
  const add = await api('POST', '/pincodes', sales, { code: '673002', districtId: String(kkd._id) });
  assert.equal(add.status, 403);
  assert.equal(add.body.code, 'GEO_EDIT_NOT_ALLOWED');
  assert.equal((await api('PUT', `/districts/${mlp._id}`, crm, { name: 'Malapuram' })).status, 403);
  assert.equal((await api('DELETE', `/pincodes/${pinId('673101')}`, sales)).status, 403);
  assert.equal((await api('POST', '/zones', crm, { name: 'X' })).status, 403);
  assert.equal(await Pincode.countDocuments({ code: '673002' }), 0);
});
await check('admin, a manager and a role with the Services permission can', async () => {
  assert.equal((await api('POST', '/pincodes', keeper, { code: '673002', districtId: String(kkd._id) })).status, 201);
  assert.ok([200, 201].includes((await api('PUT', `/pincodes/${pinId('673101')}`, manager, { id: pinId('673101'), code: '673101', districtId: String(kkd._id), status: 'active' })).status));
  assert.ok([200, 201].includes((await api('POST', '/zones', admin, { name: 'North Zone' })).status));
});
await check('the Geography screen\'s own endpoints are for the same people only', async () => {
  assert.equal((await api('GET', '/geography/tree', sales)).status, 403);
  assert.equal((await api('GET', '/geography/search?q=673', crm)).status, 403);
  assert.equal((await api('GET', '/geography/tree', keeper)).status, 200);
});

console.log('\n— 2. a place in use is never deleted —');
await check('a district with pincodes / bookings / a team → 409 saying what uses it; nothing deleted', async () => {
  const r = await api('DELETE', `/districts/${kkd._id}`, admin);
  assert.equal(r.status, 409, r.text);
  assert.equal(r.body.code, 'GEO_IN_USE');
  assert.match(r.body.message, /pincodes/);
  assert.match(r.body.message, /bookings/);
  assert.match(r.body.message, /artist teams/);
  assert.ok(await District.exists({ _id: kkd._id }));
  // a region with districts, a state with regions, a zone with states
  assert.equal((await api('DELETE', `/regions/${north._id}`, admin)).status, 409);
  assert.equal((await api('DELETE', `/states/${kerala._id}`, admin)).status, 409);
  assert.equal((await api('DELETE', `/zones/${south._id}`, admin)).status, 409);
  const usage = await api('GET', `/geography/usage/district/${kkd._id}`, admin);
  assert.ok(usage.body.uses.find((u) => u.label === 'pincodes').n >= 4);
});
await check('an unused place is deleted as before', async () => {
  const spare = await District.create({ name: 'Spare', region: north._id });
  assert.equal((await api('DELETE', `/districts/${spare._id}`, admin)).status, 200);
  assert.equal(await District.exists({ _id: spare._id }), null);
});

console.log('\n— 3. the tree —');
let tree;
await check('Zone › State › Region › District with pincode, booking and lead numbers; the booking goes by its Geography pincode', async () => {
  const r = await api('GET', '/geography/tree', admin);
  assert.equal(r.status, 200, r.text);
  tree = r.body;
  const kl = tree.zones.find((z) => z.name === 'South Zone').states.find((s) => s.name === 'Kerala');
  const nr = kl.regions.find((x) => x.name === 'Kerala North');
  const kz = nr.districts.find((d) => d.name === 'Kozhikkode');
  assert.deepEqual([kz.counts.pincodes, kz.counts.activePincodes], [5, 5]);
  // 673001 (priced under Kollam) + 673631 + 2 × 673571 (not in the list → its own district Kozhikkode) = 4; the cancelled one not counted
  assert.equal(kz.counts.bookings, 4);
  const kol = kl.regions.find((x) => x.name === 'Kerala South').districts.find((d) => d.name === 'Kollam');
  assert.equal(kol.counts.bookings, 1);
  assert.equal(nr.districts.find((d) => d.name === 'Malappuram').counts.leads, 1);
  assert.equal(tree.totals.unplacedLeads, 1);
  assert.deepEqual(nr.teams.map((t) => t.lead), ['Irfana']);
  assert.deepEqual(kz.preferredBy, ['Team Irfana']);
  assert.equal(kl.regions.find((x) => x.name === 'Kerala South').teams.length, 0);
  assert.equal(nr.counts.districts, 4);
  assert.ok(kl.counts.pincodes >= 8);
});
await check('levels with no parent are listed apart (to be placed)', async () => {
  assert.deepEqual(tree.unplaced.states.map((s) => s.name), ['Goa']);
  assert.deepEqual(tree.unplaced.districts.map((d) => d.name), ['Wayanad']);
  assert.match(tree.period.label, /financial year/);
  const all = await api('GET', '/geography/tree?period=all', admin);
  assert.equal(all.body.period.key, 'all');
});

console.log('\n— 4. search —');
await check('a pincode, its first digits, a post office, a district in any spelling', async () => {
  const one = (await api('GET', '/geography/search?q=673631', admin)).body.hits;
  assert.deepEqual([one[0].code, one[0].title, one[0].inList], ['673631', '673631 · Feroke', true]);
  assert.match(one[0].subtitle, /Kozhikkode › Kerala North › Kerala/);
  assert.equal(one[0].path.districtId, String(kkd._id));
  const prefix = (await api('GET', '/geography/search?q=673', admin)).body.hits.map((h) => h.code);
  assert.deepEqual(prefix, ['673001', '673002', '673101', '673631']);
  const office = (await api('GET', '/geography/search?q=chungam', admin)).body.hits;
  assert.deepEqual([office[0].code, office[0].title], ['673631', '673631 · Chungam']);
  const spelled = (await api('GET', '/geography/search?q=kozhikode', admin)).body.hits;
  assert.ok(spelled.some((h) => h.kind === 'district' && h.id === String(kkd._id)), 'Kozhikode finds Kozhikkode');
});
await check('a pincode India Post knows but we don\'t: shown as not in our list, with the district it would go under', async () => {
  const h = (await api('GET', '/geography/search?q=673571', admin)).body.hits[0];
  assert.deepEqual([h.inList, h.suggest?.districtName], [false, 'Kozhikkode']);
  assert.match(h.subtitle, /Not in our list/);
});

console.log('\n— 5. things to fix —');
await check('the same district twice, no region, a region with no team, India Post disagreeing, used pincodes missing', async () => {
  const r = await api('GET', '/geography/problems', admin);
  assert.equal(r.status, 200, r.text);
  const by = Object.fromEntries(r.body.problems.map((p) => [p.key, p]));
  assert.deepEqual(by.duplicate_districts.items.map((i) => i.label).sort(), ['Kasaragod', 'Kasargod']);
  assert.equal(by.duplicate_districts.severity, 'high');
  assert.deepEqual(by.district_no_region.items.map((i) => i.label), ['Wayanad']);
  assert.deepEqual(by.region_no_team.items.map((i) => i.label), ['Kerala South']);
  const wrong = by.pincode_other_district.items.find((i) => i.code === '676101');
  assert.ok(wrong, JSON.stringify(by.pincode_other_district));
  assert.equal(wrong.suggest.districtName, 'Malappuram');
  assert.ok(!by.pincode_other_district.items.some((i) => i.code === '673001'), 'KOZHIKODE = Kozhikkode');
  const miss = by.used_pincode_missing.items.find((i) => i.code === '673571');
  assert.match(miss.detail, /2 bookings/);
  assert.equal(miss.suggest.districtName, 'Kozhikkode');
  assert.deepEqual(by.state_no_zone.items.map((i) => i.label), ['Goa']);
  assert.equal(r.body.problems[0].severity, 'high', 'most serious first');
});

console.log('\n— 6. a district\'s pincodes, and changes in bulk —');
await check('a district\'s pincodes with their post offices; search by digits or post office; paged', async () => {
  const r = await api('GET', `/geography/pincodes?districtId=${kkd._id}`, admin);
  assert.equal(r.body.total, 5);
  const feroke = r.body.items.find((i) => i.code === '673631');
  assert.deepEqual([feroke.area, feroke.offices], ['Feroke', ['Feroke', 'Chungam']]);
  assert.deepEqual((await api('GET', `/geography/pincodes?districtId=${kkd._id}&q=vadakara`, admin)).body.items.map((i) => i.code), ['673101']);
  assert.deepEqual((await api('GET', `/geography/pincodes?districtId=${kkd._id}&q=6736`, admin)).body.items.map((i) => i.code), ['673631']);
  const paged = await api('GET', `/geography/pincodes?districtId=${kkd._id}&limit=2&page=3`, admin);
  assert.deepEqual([paged.body.items.length, paged.body.totalPages], [1, 3]);
  assert.equal((await api('GET', '/geography/pincodes?districtId=nope', admin)).status, 400);
});
await check('move the wrongly-filed pincode to Malappuram; deactivate one; add the missing one under its India Post district', async () => {
  const mv = await api('POST', '/geography/pincodes/move', admin, { ids: [pinId('676101')], districtId: String(mlp._id) });
  assert.deepEqual([mv.status, mv.body.moved], [200, 1]);
  assert.equal(String((await Pincode.findOne({ code: '676101' })).district), String(mlp._id));
  const st = await api('POST', '/geography/pincodes/status', keeper, { ids: [pinId('673101')], status: 'inactive' });
  assert.deepEqual([st.status, st.body.changed], [200, 1]);
  const ad = await api('POST', '/geography/pincodes/add', admin, { items: [{ code: '673571', districtId: String(kkd._id) }, { code: '673001', districtId: String(klm._id) }] });
  assert.deepEqual([ad.status, ad.body.added, ad.body.skipped], [200, 1, 1]);
  assert.equal(String((await Pincode.findOne({ code: '673001' })).district), String(kkd._id), 'an existing pincode is never moved by "add"');
  assert.equal((await api('POST', '/geography/pincodes/add', admin, { items: [{ code: '12', districtId: String(kkd._id) }] })).status, 400);
  assert.equal((await api('POST', '/geography/pincodes/move', sales, { ids: [pinId('673631')], districtId: String(klm._id) })).status, 403);
  // fixed: they drop off the list of things to fix
  const by = Object.fromEntries((await api('GET', '/geography/problems', admin)).body.problems.map((p) => [p.key, p]));
  assert.ok(!by.pincode_other_district?.items.some((i) => i.code === '676101'));
  assert.ok(!by.used_pincode_missing?.items.some((i) => i.code === '673571'));
});

console.log('\n— 7. a pincode whose district was deleted —');
await check('it places nothing: the form lookup falls back to India Post\'s district, counts use the record\'s own district, the fix is suggested', async () => {
  const gone = await District.create({ name: 'Old Calicut', region: north._id });
  await Pincode.create({ code: '673014', district: gone._id });
  await PincodeDirectory.create({ code: '673014', area: 'Kozhikode Medical College S.O', district: 'KOZHIKODE', districtKey: 'kozhikode', state: 'KERALA', offices: [{ name: 'Kozhikode Medical College S.O' }] });
  await District.collection.deleteOne({ _id: gone._id }); // deleted behind the app's back, as on live
  const { placesForPincodes } = await mod('services/placeOfPincode.js');
  const places = await placesForPincodes(['673014'], { hot: true });
  assert.equal(places.masterOf('673014'), false, 'not "in our list" with a district that no longer exists');
  assert.equal(places.districtOf('673014'), String(kkd._id), 'India Post\'s district, matched to ours');
  const look = await api('GET', '/pincodes/lookup/673014', admin);
  assert.equal(look.status, 200, look.text);
  assert.equal(look.body.district?.name, 'Kozhikkode');
  const by = Object.fromEntries((await api('GET', '/geography/problems', admin)).body.problems.map((p) => [p.key, p]));
  const item = by.pincode_no_district.items.find((i) => i.code === '673014');
  assert.equal(item.suggest.districtName, 'Kozhikkode');
  const mv = await api('POST', '/geography/pincodes/move', admin, { ids: [item.id], districtId: item.suggest.districtId });
  assert.equal(mv.body.moved, 1);
  assert.equal((await placesForPincodes(['673014'], { hot: true })).masterOf('673014'), true);
});

await check('nothing left this machine', async () => {
  assert.deepEqual(outbound, []);
});

_resetTeamCache();
await mongoose.connection.dropDatabase();
server.close();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) {
  console.log(failures.map((f) => `  ✖ ${f}`).join('\n'));
  process.exitCode = 1;
}
