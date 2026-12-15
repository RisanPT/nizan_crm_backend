// End-to-end check of the ADD BOOKING "ARTIST" STEP (2026-12-01), the team BASE location and the stored PINCODE GEOGRAPHY:
//   1. the booking executive fills in the booking; the next step ranks every team for each package (not saved yet) with the ERP's pick
//      preselected — sales may use it;
//   2. on save the chosen team goes on (accepted / override + reason), re-checked at that moment; a team taken meanwhile → the booking is
//      saved anyway and its maker chooses again; "leave for CRM" tells CRM; an older app (no choice sent) gets today's automatic path;
//   3. a salesperson changes the artist ONLY at booking time — later her choice and her hand edits are refused (CRM can);
//   4. a team's base: placed from its pincode; with the base rule on, a first work goes to the nearest free team;
//   5. pincodes: our list → the India Post directory → (never the map here); bookings, customers and leads store the geography.
// Against a THROWAWAY local MongoDB (127.0.0.1:27099; refuses anything else, drops its database first). No outside request is allowed.
//   node tests/e2e/artist-booking-step.e2e.mjs
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'META_APP_SECRET', 'META_SYSTEM_TOKEN', 'DROPBOX_ACCESS_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'ARTIST_ALLOCATION', 'ARTIST_ASSIGNMENT_GUARD', 'ARTIST_AUTO_ALLOCATE', 'ARTIST_EDIT_LOCK']) {
  process.env[k] = '';
}
// SAFETY: only this machine is ever asked (the map lookup, mail… would fail loudly here)
const realFetch = globalThis.fetch;
const outbound = [];
globalThis.fetch = (url, opts) => {
  if (!String(url).startsWith('http://127.0.0.1:')) {
    outbound.push(String(url));
    return Promise.reject(new Error(`SAFETY: no outside request in this test (${url})`));
  }
  return realFetch(url, opts);
};
await mongoose.connect('mongodb://127.0.0.1:27099/artist_booking_step_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) if (f.endsWith('.js')) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const mod = (p) => import(new URL(p, root));
const User = await imp('models/User.js');
const Employee = await imp('models/Employee.js');
const Booking = await imp('models/Booking.js');
const Customer = await imp('models/Customer.js');
const Lead = await imp('models/Lead.js');
const Region = await imp('models/Region.js');
const District = await imp('models/District.js');
const Pincode = await imp('models/Pincode.js');
const PincodeDirectory = await imp('models/PincodeDirectory.js');
const GeoCache = await imp('models/GeoCache.js');
const Notification = await imp('models/Notification.js');
const ArtistAllocation = await imp('models/ArtistAllocation.js');
const SlotCapacity = await imp('models/SlotCapacity.js');
const { ensureDefaultRoles } = await mod('controllers/roleController.js');
const { sanitizeErrorResponses, errorHandler } = await mod('middleware/errorMiddleware.js');
const { _resetTeamCache } = await mod('services/artistTeams.js');
const { addDays, istDayKey } = await mod('utils/istDate.js');
await mod('utils/asyncErrors.js');
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
await ArtistAllocation.init();

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/bookings', await imp('routes/bookingRoutes.js'));
app.use('/api/allocation', await imp('routes/allocationRoutes.js'));
app.use('/api/artist-teams', await imp('routes/artistTeamRoutes.js'));
app.use('/api/pincodes', await imp('routes/pincodeRoutes.js'));
app.use('/api/leads', await imp('routes/leadRoutes.js'));
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;
const api = async (method, path, who, body, headers = {}) => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...headers, ...(who ? { authorization: `Bearer ${who.token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── the world ────────────────────────────────────────────────────────────────
await SlotCapacity.create({ date: null, morning: 12, evening: 6 });
const north = await Region.create({ name: 'Kerala North' });
const south = await Region.create({ name: 'Kerala South' });
const kkd = await District.create({ name: 'Kozhikode', region: north._id });
const klm = await District.create({ name: 'Kollam', region: south._id });
const PIN = { calicut: '673001', feroke: '673631', kollam: '691001', blr: '560034' };
await Pincode.create([{ code: PIN.calicut, district: kkd._id }, { code: PIN.feroke, district: kkd._id }, { code: PIN.kollam, district: klm._id }]);
await GeoCache.create([
  { key: `pin:${PIN.calicut}`, status: 'ok', lat: 11.2588, lng: 75.7804, label: 'Kozhikode' },
  { key: `pin:${PIN.feroke}`, status: 'ok', lat: 11.1786, lng: 75.8418, label: 'Feroke' },
  { key: `pin:${PIN.kollam}`, status: 'ok', lat: 8.8932, lng: 76.6141, label: 'Kollam' },
]);
// the India Post directory: Feroke (in our list) and a Bangalore pincode (not in our list, no map cache — only the directory knows it)
await PincodeDirectory.create([
  { code: PIN.feroke, area: 'Feroke S.O', district: 'Kozhikode', districtKey: 'kozhikode', state: 'Kerala', lat: 11.18, lng: 75.84, coordsFrom: 2, offices: [{ name: 'Feroke S.O', type: 'S.O', delivery: true }] },
  { code: PIN.blr, area: 'Koramangala VI Bk S.O', district: 'Bangalore', districtKey: 'bangalore', state: 'Karnataka', lat: 12.9352, lng: 77.6245, coordsFrom: 1, offices: [{ name: 'Koramangala VI Bk S.O', type: 'S.O', delivery: true }] },
]);

let n = 0;
const login = async (name, role, extra = {}) => {
  n += 1;
  const user = await User.create({ name, email: `u${n}@e2e.test`, password: 'secret123', role, ...extra });
  return { id: String(user._id), name, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const NAMES = ['Nihala', 'Irfana', 'Sandra'];
const leads = [];
const assistants = [];
for (const [i, name] of NAMES.entries()) {
  leads.push(await Employee.create({ name, phone: `92000000${i}0`, artistRole: 'artist', status: 'active', type: 'in-house', specialization: 'Bridal' }));
  assistants.push(await Employee.create({ name: `${name}'s assistant`, phone: `92000000${i}1`, artistRole: 'assistant', status: 'active', type: 'in-house' }));
}
const admin = await login('Admin', 'admin');
const crmHead = await login('Riya', 'crm_manager');
const crm = await login('Sana', 'crm');
const sales = await login('Sam', 'sales');
const sales2 = await login('Tara', 'sales_executive');
const artist = await login('Nihala', 'artist', { employeeId: leads[0]._id });

const D = addDays(istDayKey(new Date()), 14);
const iso = (day, hhmm) => `${day}T${hhmm}:00+05:30`;
let phone = 9897200000;
/** The packages as Add Booking sends them (one per line per day). */
const itemsOf = (o) => (o.items ?? [{ service: o.service ?? 'Bridal Makeup', start: o.start ?? '10:30', end: o.end ?? '12:30', districtId: o.districtId }]).map((i) => ({
  service: i.service ?? 'Bridal Makeup',
  selectedDates: [i.day ?? o.day ?? D],
  startTime: i.start,
  endTime: i.end,
  ...(i.districtId ? { districtId: String(i.districtId) } : {}),
  totalPrice: 20000,
}));
/** The draft the Artist step sends: { pincode, districtId?, selectedDates, bookingItems, assume? } */
const draftOf = (o = {}) => {
  const items = itemsOf(o);
  return { pincode: o.pin ?? PIN.calicut, selectedDates: [...new Set(items.flatMap((i) => i.selectedDates))], bookingItems: items, ...(o.assume ? { assume: o.assume } : {}) };
};
/** A booking saved from Add Booking — with the Artist step's choice when [artistAllocation] is given. */
const book = (who, o = {}) => {
  phone += 1;
  const items = itemsOf(o);
  const day = items[0].selectedDates[0];
  return api('POST', '/bookings', who, {
    customerName: o.client ?? `Client ${phone}`,
    phone: String(phone),
    email: `c${phone}@client.test`,
    service: items.map((i) => i.service).join(' + '),
    totalPrice: 20000 * items.length,
    bookingDate: day,
    selectedDates: [...new Set(items.flatMap((i) => i.selectedDates))],
    serviceStart: iso(day, items[0].startTime ?? '10:30'),
    serviceEnd: iso(day, items[items.length - 1].endTime ?? '12:30'),
    pincode: o.pin ?? PIN.calicut,
    ...(o.mapUrl ? { mapUrl: o.mapUrl } : {}),
    bookingItems: items,
    ...(o.artistAllocation ? { artistAllocation: o.artistAllocation } : {}),
  });
};
const rowOf = (bookingId) => ArtistAllocation.findOne({ bookingId, kind: 'allocation', active: true }).lean();

console.log('\n— setting up —');
let teams;
await check('teams: Nihala prefers Kozhikode, Irfana the Feroke pincode, Sandra none; the allocation on (suggest + automatic)', async () => {
  const prefs = [{ preferredDistrictIds: [String(kkd._id)] }, { preferredPincodes: [PIN.feroke] }, {}];
  for (const [i] of NAMES.entries()) {
    const r = await api('POST', '/artist-teams', crm, { leadEmployeeId: String(leads[i]._id), assistantEmployeeIds: [String(assistants[i]._id)], ...prefs[i] });
    assert.equal(r.status, 201, r.text);
  }
  teams = (await api('GET', `/artist-teams?day=${D}`, crm)).body.teams;
  assert.equal(teams.length, 3);
  await sleep(1100); // bookings from here on are "new"
  assert.equal((await api('PUT', '/allocation/settings', admin, { mode: 'suggest', autoAllocate: 'on' })).status, 200);
});
const teamId = (name) => teams.find((t) => t.name === `Team ${name}`).id;

console.log('\n— 1. the Artist step (not saved yet) —');
await check('sales get every team ranked for each package, with the ERP\'s pick preselected; an artist can\'t ask', async () => {
  const r = await api('POST', '/allocation/draft-candidates', sales, draftOf({ start: '10:30', end: '12:30' }));
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.on, r.body.canPick, r.body.canForce], [true, true, false]);
  assert.equal(r.body.units.length, 1);
  const u = r.body.units[0];
  assert.deepEqual([u.unitKey, u.fingerprint, u.auto.ok, u.auto.teamId], ['i:0', `Bridal Makeup|${D}|10:30`, true, teamId('Nihala')]);
  assert.equal(u.candidates.length, 3);
  assert.deepEqual([u.candidates[0].teamName, u.candidates[0].recommended], ['Team Nihala', true]);
  assert.equal((await api('POST', '/allocation/draft-candidates', artist, draftOf())).status, 403);
  assert.equal(await ArtistAllocation.countDocuments({}), 0, 'nothing written');
});
await check('a package priced in its own district still reads the venue\'s pincode (the preview bug of before)', async () => {
  const r = await api('POST', '/allocation/draft-candidates', sales, draftOf({ districtId: kkd._id }));
  assert.equal(r.body.units[0].days[0].place.precision, 'pincode');
  assert.equal(r.body.units[0].auto.ok, true);
  const p = await api('POST', '/allocation/preview', sales, draftOf({ districtId: kkd._id }));
  assert.deepEqual([p.body.units[0].ok, p.body.units[0].top.teamId], [true, teamId('Nihala')]);
});

console.log('\n— 2. saving with the choice —');
let first;
await check('Sam keeps the suggested team → it is put on (accepted, source create), no automatic run on top; Nihala is told', async () => {
  const draft = (await api('POST', '/allocation/draft-candidates', sales, draftOf())).body.units[0];
  const r = await book(sales, { client: 'Amina K', artistAllocation: { picks: [{ unitKey: draft.unitKey, fingerprint: draft.fingerprint, teamId: draft.auto.teamId }] } });
  assert.equal(r.status, 201, r.text);
  first = r.body;
  assert.equal(first.allocation, undefined, 'not the automatic path');
  assert.deepEqual(first.artistPick.units.map((u) => [u.status, u.teamName]), [['assigned', 'Team Nihala']]);
  assert.equal(first.artistPick.repick, false);
  assert.deepEqual(first.bookingItems[0].assignedStaff.map((s) => [s.artistName, s.roleType]), [['Nihala', 'lead'], ["Nihala's assistant", 'assistant']]);
  const row = await rowOf(first._id);
  assert.deepEqual([row.decision, row.source, row.decidedByName, row.slotKey], ['accepted', 'create', 'Sam', 'M1']);
  assert.ok(await Notification.findOne({ recipient: artist.id, type: 'artist_assigned' }).lean(), 'Nihala is told');
});
await check('Sam changes to another team with a reason → override, the reason kept', async () => {
  const draft = (await api('POST', '/allocation/draft-candidates', sales, draftOf({ day: addDays(D, 1) }))).body.units[0];
  assert.equal(draft.auto.teamId, teamId('Nihala'));
  const r = await book(sales, { day: addDays(D, 1), client: 'Bride asks Irfana', artistAllocation: { picks: [{ unitKey: draft.unitKey, fingerprint: draft.fingerprint, teamId: teamId('Irfana'), overrideReason: 'Client asked for her' }] } });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual(r.body.artistPick.units.map((u) => [u.status, u.teamName]), [['assigned', 'Team Irfana']]);
  const row = await rowOf(r.body._id);
  assert.deepEqual([row.decision, row.overrideReason], ['override', 'Client asked for her']);
});
await check('two packages: each pick matched by its own fingerprint even when the keys come swapped', async () => {
  const day = addDays(D, 2);
  const o = { day, items: [{ service: 'Bridal', start: '08:00', end: '10:00' }, { service: 'Reception', start: '17:00', end: '19:00' }] };
  const units = (await api('POST', '/allocation/draft-candidates', sales, draftOf(o))).body.units;
  const [a, b] = units;
  const r = await book(sales, { ...o, artistAllocation: { picks: [{ unitKey: b.unitKey, fingerprint: a.fingerprint, teamId: teamId('Sandra'), overrideReason: 'Better route' }, { unitKey: a.unitKey, fingerprint: b.fingerprint, teamId: teamId('Irfana'), overrideReason: 'Better route' }] } });
  assert.equal(r.status, 201, r.text);
  const byKey = Object.fromEntries(r.body.artistPick.units.map((u) => [u.label, u.teamName]));
  assert.deepEqual(byKey, { Bridal: 'Team Sandra', Reception: 'Team Irfana' });
});

let taken;
await check('the team was taken while the form was open → the booking is saved anyway, Sam chooses again (repick), then it lands', async () => {
  const day = addDays(D, 3);
  const draft = (await api('POST', '/allocation/draft-candidates', sales, draftOf({ day, start: '09:00', end: '11:00' }))).body.units[0];
  assert.equal(draft.auto.teamId, teamId('Nihala'));
  // meanwhile CRM puts Nihala on another work at that very time
  const other = await book(crm, { day, start: '09:00', end: '11:00', client: 'Got there first', artistAllocation: { picks: [{ unitKey: 'i:0', teamId: teamId('Nihala') }] } });
  assert.equal(other.body.artistPick.units[0].status, 'assigned', other.text);
  const r = await book(sales, { day, start: '09:00', end: '11:00', client: 'Second', artistAllocation: { picks: [{ unitKey: draft.unitKey, fingerprint: draft.fingerprint, teamId: draft.auto.teamId }] } });
  assert.equal(r.status, 201, r.text);
  taken = r.body;
  assert.deepEqual([taken.artistPick.units[0].status, taken.artistPick.units[0].code, taken.artistPick.repick], ['failed', 'ARTIST_CONFLICT', true]);
  assert.equal(taken.bookingItems[0].assignedStaff.length, 0, 'never forced');
  assert.equal(await Notification.countDocuments({ type: 'allocation_needed', bookingId: taken._id }), 0, 'CRM not told yet — Sam is choosing');
  // Sam may not force the clash (the header is ignored for sales)
  const forced = await api('POST', `/allocation/booking/${taken._id}/pick`, sales, { picks: [{ unitKey: 'i:0', teamId: teamId('Nihala') }] }, { 'X-Confirm-Artist-Conflict': '1' });
  assert.equal(forced.status, 409, forced.text);
  // his options, then another team
  const opts = await api('GET', `/allocation/booking/${taken._id}/pick`, sales);
  assert.equal(opts.status, 200, opts.text);
  assert.deepEqual([opts.body.canConfirm, opts.body.canForce], [true, false]);
  const ok = await api('POST', `/allocation/booking/${taken._id}/pick`, sales, { picks: [{ unitKey: 'i:0', teamId: teamId('Irfana'), overrideReason: 'Better route' }] });
  assert.equal(ok.status, 200, ok.text);
  assert.equal((await Booking.findById(taken._id).lean()).bookingItems[0].assignedStaff[0].artistName, 'Irfana');
  // the package has its artist now: Sam can't change it again
  const again = await api('POST', `/allocation/booking/${taken._id}/pick`, sales, { picks: [{ unitKey: 'i:0', teamId: teamId('Sandra') }] });
  assert.deepEqual([again.status, again.body.code], [403, 'ARTIST_LOCKED']);
});
await check('"Leave for CRM": no artist, no automatic pick, CRM is told who left it', async () => {
  const r = await book(sales, { day: addDays(D, 4), client: 'For CRM', artistAllocation: { picks: [], leave: ['i:0'] } });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual(r.body.artistPick.units.map((u) => u.status), ['left']);
  assert.equal(r.body.bookingItems[0].assignedStaff.length, 0);
  const note = await Notification.findOne({ recipient: crm.id, type: 'allocation_needed', bookingId: r.body._id }).lean();
  assert.ok(note, 'CRM is told');
  assert.match(note.body, /Left for CRM by Sam/);
  // and from the re-pick sheet: leave
  const l = await api('POST', `/allocation/booking/${r.body._id}/leave`, sales, { unitKeys: ['i:0'] });
  assert.equal(l.status, 200, l.text);
});
await check('an older app (no choice sent) gets today\'s automatic path, unchanged', async () => {
  const r = await book(sales, { day: addDays(D, 5), client: 'Old App' });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.artistPick, undefined);
  assert.deepEqual(r.body.allocation.units.map((u) => [u.status, u.teamName]), [['assigned', 'Team Nihala']]);
});
await check('the public request form ignores a choice sent with it', async () => {
  const r = await api('POST', '/bookings/public', null, { customerName: 'Web', phone: '9897299999', email: 'w@client.test', service: 'Bridal Makeup', totalPrice: 1, bookingDate: addDays(D, 6), selectedDates: [addDays(D, 6)], pincode: PIN.calicut, artistAllocation: { picks: [{ unitKey: 'b', teamId: teamId('Nihala') }] } });
  assert.ok([200, 201].includes(r.status), r.text);
  assert.equal(r.body.artistPick, undefined);
  assert.equal(await ArtistAllocation.countDocuments({ bookingId: r.body._id }), 0);
});

console.log('\n— 3. only at booking time —');
/** A booking Sam made [minAgo] minutes ago (its id carries the moment). */
const madeBySam = async (minAgo, staff = []) => {
  phone += 1;
  const day = addDays(D, 7);
  return Booking.create({
    _id: mongoose.Types.ObjectId.createFromTime(Math.floor((Date.now() - minAgo * 60_000) / 1000)),
    customerName: `Older ${phone}`, phone: String(phone), email: `o${phone}@client.test`, service: 'Bridal Makeup', totalPrice: 1, status: 'confirmed',
    bookingDate: new Date(iso(day, '00:00')), selectedDates: [day], serviceStart: new Date(iso(day, '10:00')), serviceEnd: new Date(iso(day, '12:00')),
    pincode: PIN.calicut, createdBy: sales.id, statusHistory: [{ status: 'confirmed', at: new Date() }],
    bookingItems: [{ service: 'Bridal Makeup', selectedDates: [day], startTime: '10:00', endTime: '12:00', assignedStaff: staff }],
  });
};
await check('40 minutes later Sam can\'t choose its artist any more; another salesperson never could; CRM can', async () => {
  const old = await madeBySam(40);
  for (const who of [sales, sales2]) {
    const r = await api('GET', `/allocation/booking/${old._id}/pick`, who);
    assert.deepEqual([r.status, r.body.code], [403, 'ARTIST_LOCKED'], who.name);
    const p = await api('POST', `/allocation/booking/${old._id}/pick`, who, { picks: [{ unitKey: 'i:0', teamId: teamId('Sandra') }] });
    assert.equal(p.status, 403, `${who.name}: ${p.text}`);
  }
  const fresh = await madeBySam(2);
  assert.equal((await api('GET', `/allocation/booking/${fresh._id}/pick`, sales2)).status, 403, "Tara can't choose for Sam's booking");
  const c = await api('POST', `/allocation/booking/${old._id}/pick`, crm, { picks: [{ unitKey: 'i:0', teamId: teamId('Sandra') }] });
  assert.equal(c.status, 200, c.text);
});
await check('Manage Booking: Sam saving the same people passes; Sam changing the artist is refused; CRM may', async () => {
  const lead1 = { employeeId: String(leads[1]._id), artistName: 'Irfana', roleType: 'lead' };
  const old = await madeBySam(45, [lead1]);
  const full = (await api('GET', `/bookings/${old._id}`, crm)).body;
  const same = await api('PUT', `/bookings/${old._id}`, sales, { ...full, notes: 'only a note' });
  assert.equal(same.status, 200, same.text);
  const items = full.bookingItems.map((it) => ({ ...it, assignedStaff: [{ employeeId: String(leads[2]._id), artistName: 'Sandra', roleType: 'lead' }] }));
  const changed = await api('PUT', `/bookings/${old._id}`, sales, { ...full, bookingItems: items });
  assert.deepEqual([changed.status, changed.body.code], [403, 'ARTIST_EDIT_NOT_ALLOWED']);
  const byCrm = await api('PUT', `/bookings/${old._id}`, crm, { ...full, bookingItems: items });
  assert.equal(byCrm.status, 200, byCrm.text);
});

console.log('\n— 4. the team base —');
await check('Irfana\'s base from her pincode (placed from the map cache); a pincode nobody can place is refused; Sam sees only the distance', async () => {
  const r = await api('PUT', `/artist-teams/${teamId('Irfana')}`, crm, { base: { pincode: PIN.feroke } });
  assert.equal(r.status, 200, r.text);
  const t = (await api('GET', `/artist-teams?day=${D}`, crm)).body.teams.find((x) => x.id === teamId('Irfana'));
  assert.deepEqual([t.base.pincode, t.base.lat, t.base.precision, t.base.label], [PIN.feroke, 11.1786, 'pincode', 'Feroke, Kozhikode']);
  assert.ok(!t.warnings.some((w) => /No base/.test(w)));
  assert.ok((await api('GET', `/artist-teams?day=${D}`, crm)).body.teams.find((x) => x.id === teamId('Sandra')).warnings.some((w) => /No base location/.test(w)));
  const bad = await api('PUT', `/artist-teams/${teamId('Sandra')}`, crm, { base: { pincode: '110001' } });
  assert.equal(bad.status, 400, bad.text);
  assert.match(bad.body.message, /Couldn't place pincode 110001/);
  const pin = await api('PUT', `/artist-teams/${teamId('Sandra')}`, crm, { base: { mapUrl: '8.8932, 76.6141' } });
  assert.equal(pin.status, 200, pin.text);
  assert.equal((await api('PUT', `/artist-teams/${teamId('Nihala')}`, crm, { base: { mapUrl: '11.2588, 75.7804' } })).status, 200);
});
await check('the base rule on (the CRM Head may switch it): a Feroke first work goes to Irfana (2 km from her base), shown to Sam as km only', async () => {
  const on = await api('PUT', '/allocation/settings', crmHead, { baseLocation: 'on' });
  assert.deepEqual([on.status, on.body.baseLocation], [200, 'on']);
  _resetTeamCache();
  const r = await api('POST', '/allocation/draft-candidates', sales, draftOf({ day: addDays(D, 8), pin: PIN.feroke }));
  const top = r.body.units[0].candidates[0];
  assert.equal(top.teamName, 'Team Irfana');
  assert.equal(top.base.near, true);
  assert.match(top.reason, /km from her base · prefers/);
  assert.ok(!JSON.stringify(r.body).includes('75.8418'), 'no base position is sent');
  await api('PUT', '/allocation/settings', crmHead, { baseLocation: 'off' });
  _resetTeamCache();
});

console.log('\n— 5. pincodes and their geography —');
await check('the lookup: our list first (with the post office\'s area), then the India Post directory (a suggestion) — never the map here', async () => {
  const ours = await api('GET', `/pincodes/lookup/${PIN.feroke}`, sales);
  assert.equal(ours.status, 200, ours.text);
  assert.deepEqual([ours.body.source, ours.body.district.name, ours.body.area, ours.body.postal.state], ['master', 'Kozhikode', 'Feroke', 'Kerala']);
  const blr = await api('GET', `/pincodes/lookup/${PIN.blr}`, sales);
  assert.equal(blr.status, 200, blr.text);
  assert.deepEqual([blr.body.source, blr.body.via, blr.body.found, blr.body.area, blr.body.postal.district, blr.body.postal.state, blr.body.lat], ['none', 'post_office', false, 'Koramangala VI Bk', 'Bangalore', 'Karnataka', 12.9352]);
});
await check('a district spelled differently in our list ("Kozhikkode", "Kasargod") is still found; our nearest pincodes fill a gap', async () => {
  const kgd = await District.create({ name: 'Kasargod', region: north._id });
  // the map knows these pincodes and files them as "Kasaragod" / gives only a taluk; neither is in our list
  await GeoCache.create([
    { key: 'pin:671121', status: 'ok', lat: 12.5, lng: 74.99, label: 'Kasaragod', district: 'Kasaragod' },
    { key: 'pin:691005', status: 'not_found' },
  ]);
  const a = await api('GET', '/pincodes/lookup/671121', sales);
  assert.deepEqual([a.body.source, a.body.found, a.body.district?.name], ['geocode', true, 'Kasargod'], a.text);
  // 691005: no map, no India Post row — our 691001 (Kollam) is its neighbour
  const b = await api('GET', '/pincodes/lookup/691005', sales);
  assert.deepEqual([b.body.found, b.body.district?.name, b.body.via], [true, 'Kollam', 'nearby_pincodes'], b.text);
  await District.deleteOne({ _id: kgd._id });
});
await check('a booking stores its venue\'s geography (never changing the pricing district); the customer gets hers', async () => {
  const r = await book(sales, { day: addDays(D, 9), client: 'Geo Bride', pin: PIN.feroke });
  assert.equal(r.status, 201, r.text);
  const g = r.body.venueGeo;
  assert.deepEqual([g.pincode, g.area, g.districtName, g.regionName, g.state, g.lat, g.precision, g.source], [PIN.feroke, 'Feroke', 'Kozhikode', 'Kerala North', 'Kerala', 11.1786, 'pincode', 'master']);
  assert.equal(r.body.districtId ?? null, null, 'the pricing district is what the form sent (none)');
  const cust = await Customer.findOne({ phone: r.body.phone }).lean();
  assert.deepEqual([cust.geo.pincode, cust.geo.districtName], [PIN.feroke, 'Kozhikode']);
  // a Bangalore venue: the directory places it, no district of ours
  const b = await book(sales, { day: addDays(D, 10), client: 'Bangalore Bride', pin: PIN.blr, artistAllocation: { picks: [], leave: ['i:0'] } });
  assert.equal(b.status, 201, b.text);
  assert.deepEqual([b.body.venueGeo.source, b.body.venueGeo.district, b.body.venueGeo.state, b.body.venueGeo.districtId ?? null, b.body.venueGeo.lat], ['directory', 'Bangalore', 'Karnataka', null, 12.9352]);
  // a map link wins for the position
  const m = await book(sales, { day: addDays(D, 11), client: 'Pinned', pin: PIN.calicut, mapUrl: 'https://www.google.com/maps/@11.2601,75.7811,17z', artistAllocation: { picks: [], leave: ['i:0'] } });
  assert.deepEqual([m.body.venueGeo.lat, m.body.venueGeo.precision, m.body.venueGeo.districtName], [11.2601, 'pin', 'Kozhikode']);
  // moved on Manage Booking: the geography follows
  const full = (await api('GET', `/bookings/${r.body._id}`, crm)).body;
  const moved = await api('PUT', `/bookings/${r.body._id}`, crm, { ...full, pincode: PIN.kollam });
  assert.equal(moved.status, 200, moved.text);
  assert.deepEqual([moved.body.venueGeo.pincode, moved.body.venueGeo.districtName], [PIN.kollam, 'Kollam']);
});
await check('a lead stores its pincode\'s geography too (its district for the territory unchanged)', async () => {
  const r = await api('POST', '/leads', sales, { name: 'Lead Geo', phone: '9897288888', source: 'Instagram', status: 'New', pincode: PIN.blr });
  assert.ok([200, 201].includes(r.status), r.text);
  const lead = await Lead.findById(r.body._id ?? r.body.lead?._id).lean();
  assert.deepEqual([lead.geo.pincode, lead.geo.district, lead.geo.state, lead.districtId ?? null], [PIN.blr, 'Bangalore', 'Karnataka', null]);
});

console.log('\n— 6. regions and the salesperson\'s day view (2026-12-02) —');
await check('a team\'s region: set in Artist Management (else from HR); a wrong region is refused', async () => {
  assert.equal((await api('PUT', `/artist-teams/${teamId('Sandra')}`, crm, { regionId: String(south._id) })).status, 200);
  assert.equal((await api('PUT', `/artist-teams/${teamId('Irfana')}`, crm, { regionId: String(north._id) })).status, 200);
  assert.equal((await api('PUT', `/artist-teams/${teamId('Irfana')}`, crm, { regionId: 'nope' })).status, 400);
  _resetTeamCache();
  const list = (await api('GET', `/artist-teams?day=${D}`, crm)).body.teams;
  const by = Object.fromEntries(list.map((t) => [t.name, [t.regionName, t.regionSource]]));
  assert.deepEqual(by['Team Sandra'], ['Kerala South', 'team']);
  assert.deepEqual(by['Team Nihala'], ['', ''], 'no region set and none in HR: the rule does not apply to her');
  assert.ok(list.find((t) => t.name === 'Team Nihala').warnings.some((w) => /No region set/.test(w)));
  // her region in HR fills it in
  await Employee.updateOne({ _id: leads[0]._id }, { $set: { regionId: north._id } });
  _resetTeamCache();
  const after = (await api('GET', `/artist-teams?day=${D}`, crm)).body.teams.find((t) => t.name === 'Team Nihala');
  assert.deepEqual([after.regionName, after.regionSource], ['Kerala North', 'artist']);
});
await check('a Kollam work goes on its own to the free team of the Kollam region (nobody "prefers" Kollam)', async () => {
  const day = addDays(D, 20);
  const r = await book(sales, { day, pin: PIN.kollam, start: '10:00', end: '12:00', client: 'South Bride' });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual(r.body.allocation.units.map((u) => [u.status, u.teamName]), [['assigned', 'Team Sandra']]);
  assert.match(r.body.allocation.units[0].reason, /Kerala South region/);
});
await check('a Calicut pincode (fixed in Geography) priced under Kollam by mistake still goes to a Calicut-region team, never Kollam\'s', async () => {
  const day = addDays(D, 21);
  const r = await api('POST', '/allocation/draft-candidates', sales, draftOf({ day, pin: PIN.calicut, districtId: klm._id }));
  assert.equal(r.status, 200, r.text);
  const u = r.body.units[0];
  assert.equal(u.auto.ok, true, JSON.stringify(u.auto));
  assert.notEqual(u.auto.teamId, teamId('Sandra'), 'Sandra is the Kollam (South) region team');
  assert.equal(u.candidates.find((c) => c.teamId === teamId('Sandra')).region.match, 0);
  // the day view follows the pincode too
  const v = await api('GET', `/allocation/day-view?date=${day}&districtId=${klm._id}&pincode=${PIN.calicut}`, sales);
  assert.equal(v.body.region.name, 'Kerala North');
});
await check('the day view: every team\'s slots and where each booked work is — time, place, package, never the client; the venue\'s region first', async () => {
  const v = await api('GET', `/allocation/day-view?date=${D}&districtId=${kkd._id}`, sales);
  assert.equal(v.status, 200, v.text);
  assert.deepEqual([v.body.on, v.body.region.name], [true, 'Kerala North']);
  assert.equal(v.body.teams[v.body.teams.length - 1].name, 'Team Sandra', 'the other region last');
  const booked = v.body.teams.flatMap((t) => t.slots).filter((sl) => sl.job);
  assert.ok(booked.length >= 1);
  assert.deepEqual(Object.keys(booked[0].job).sort(), ['end', 'package', 'place', 'start']);
  assert.equal(booked[0].job.package, 'Bridal Makeup');
  assert.ok(!JSON.stringify(v.body).includes('Amina K'), 'no client names');
  assert.ok(v.body.summary.planned >= 3);
  assert.equal((await api('GET', `/allocation/day-view?date=${D}`, artist)).status, 403);
  assert.equal((await api('GET', '/allocation/day-view?date=tomorrow', sales)).status, 400);
});

await check('nothing left this machine — the only outside ask was the base\'s one map lookup for 110001 (by design; blocked here)', async () => {
  assert.deepEqual(outbound.map((u) => new URL(u).searchParams.get('postalcode')), ['110001']);
});

_resetTeamCache();
await mongoose.connection.dropDatabase();
server.close();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) {
  console.log(failures.map((f) => `  - ${f}`).join('\n'));
  process.exit(1);
}
