// End-to-end check of BOOKING INTELLIGENCE (2026-12-02):
//   1. one capacity truth: team slots minus leave, every package on every date, trials with a team's artist; levels per region
//   2. the old studio-wide count against the new one (shadow report); postponed bookings no longer hold their date
//   3. the date chip for leads, with alternatives near a full date
//   4. the "Leads for open dates" worklist: dated open leads only, in working order, an executive sees only her own; offered + cooldown;
//      the waitlist
//   5. a booking cancelled / moved / postponed / deleted: the date-change log, the cancel stamp, freed slots, allocation rows released
//   6. the dead-slot sweep: empty team slots, quiet days, slots freed late; offered / filler; filled when booked; alerts when switched on
//   7. settings, auspicious days, who may do what
// Against a THROWAWAY local MongoDB (127.0.0.1:27099; refuses anything else, drops its database first). No outside request is allowed.
//   node tests/e2e/booking-intel.e2e.mjs
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'META_APP_SECRET', 'META_SYSTEM_TOKEN', 'DROPBOX_ACCESS_TOKEN', 'ARTIST_ALLOCATION', 'ARTIST_ASSIGNMENT_GUARD', 'ARTIST_AUTO_ALLOCATE', 'ARTIST_EDIT_LOCK', 'BOOKING_INTEL_SWEEP']) {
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
await mongoose.connect('mongodb://127.0.0.1:27099/booking_intel_e2e');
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
const Lead = await imp('models/Lead.js');
const Region = await imp('models/Region.js');
const District = await imp('models/District.js');
const Pincode = await imp('models/Pincode.js');
const ArtistTeam = await imp('models/ArtistTeam.js');
const ArtistAllocation = await imp('models/ArtistAllocation.js');
const LeaveRequest = await imp('models/LeaveRequest.js');
const Trial = await imp('models/Trial.js');
const SlotCapacity = await imp('models/SlotCapacity.js');
const FreedSlot = await imp('models/FreedSlot.js');
const DeadSlot = await imp('models/DeadSlot.js');
const Notification = await imp('models/Notification.js');
const { ensureDefaultRoles } = await mod('controllers/roleController.js');
const { sanitizeErrorResponses, errorHandler } = await mod('middleware/errorMiddleware.js');
const { _resetTeamCache } = await mod('services/artistTeams.js');
const { _resetIntelCaches, sweepDeadSlots } = await mod('services/bookingIntel.js');
const { bumpCapacity } = await mod('services/capacity.js');
const { addDays, istDayKey } = await mod('utils/istDate.js');
await mod('utils/asyncErrors.js');
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/bookings', await imp('routes/bookingRoutes.js'));
app.use('/api/leads', await imp('routes/leadRoutes.js'));
app.use('/api/slots', await imp('routes/slotRoutes.js'));
app.use('/api/booking-intel', await imp('routes/bookingIntelRoutes.js'));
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
const fresh = () => {
  bumpCapacity();
  _resetIntelCaches();
  _resetTeamCache();
};

// ── the world ────────────────────────────────────────────────────────────────
const TODAY = istDayKey(new Date());
const D = addDays(TODAY, 14);
await SlotCapacity.create({ date: null, morning: 3, evening: 3 });
const north = await Region.create({ name: 'Kerala North' });
const south = await Region.create({ name: 'Kerala South' });
const kkd = await District.create({ name: 'Kozhikode', region: north._id });
const klm = await District.create({ name: 'Kollam', region: south._id });
const PIN = { calicut: '673001', feroke: '673631', kollam: '691001' };
await Pincode.create([{ code: PIN.calicut, district: kkd._id }, { code: PIN.feroke, district: kkd._id }, { code: PIN.kollam, district: klm._id }]);
const GeoCache = await imp('models/GeoCache.js');
await GeoCache.create([
  { key: `pin:${PIN.calicut}`, status: 'ok', lat: 11.2588, lng: 75.7804, label: 'Kozhikode' },
  { key: `pin:${PIN.feroke}`, status: 'ok', lat: 11.1786, lng: 75.8418, label: 'Feroke' },
  { key: `pin:${PIN.kollam}`, status: 'ok', lat: 8.8932, lng: 76.6141, label: 'Kollam' },
]);

let n = 0;
const login = async (name, role) => {
  n += 1;
  const user = await User.create({ name, email: `u${n}@e2e.test`, password: 'secret123', role });
  return { id: String(user._id), name, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const artist = (name, i) => Employee.create({ name, phone: `92000004${i}0`, artistRole: 'artist', status: 'active', type: 'in-house', specialization: 'Bridal' });
const irfana = await artist('Irfana', 1);
const nihala = await artist('Nihala', 2);
const sandra = await artist('Sandra', 3);
const tIrfana = await ArtistTeam.create({ name: 'Team Irfana', leadEmployeeId: irfana._id, regionId: north._id, rotationOrder: 1 });
await ArtistTeam.create({ name: 'Team Nihala', leadEmployeeId: nihala._id, regionId: north._id, rotationOrder: 2 });
const tSandra = await ArtistTeam.create({ name: 'Team Sandra', leadEmployeeId: sandra._id, regionId: south._id, rotationOrder: 3 });
// Nihala is on leave all of day D
await LeaveRequest.collection.insertOne({ employeeId: nihala._id, fromDate: new Date(`${D}T00:00:00+05:30`), toDate: new Date(`${D}T00:00:00+05:30`), halfDay: 'none', status: 'approved', createdAt: new Date() });
// a trial for Sandra on D at 15:00 (her evening)
await Trial.create({ trialNumber: 'T-1', clientName: 'Trial Bride', phone: '9800000001', trialDate: D, startTime: '15:00', endTime: '16:30', status: 'scheduled', assignedStaff: [{ employeeId: sandra._id, artistName: 'Sandra', roleType: 'lead' }] });

const admin = await login('Admin', 'admin');
const crm = await login('Sana', 'crm');
const salesMgr = await login('Maya', 'sales_manager');
const sales1 = await login('Sam', 'sales_executive');
const sales2 = await login('Tara', 'sales_executive');
const marketing = await login('Mira', 'marketing_manager');
const artistUser = await login('Nihala', 'artist');

const iso = (day, hhmm) => `${day}T${hhmm}:00+05:30`;
let phone = 9897300000;
const book = (who, { days = [D], pin = PIN.calicut, start = '10:00', end = '12:00', lead = null, status } = {}) => {
  phone += 1;
  const items = days.map((day) => ({
    service: 'Bridal Makeup', selectedDates: [day], startTime: start, endTime: end, totalPrice: 20000,
    ...(lead ? { assignedStaff: [{ employeeId: String(lead._id), artistName: lead.name, roleType: 'lead' }] } : {}),
  }));
  return api('POST', '/bookings', who, {
    customerName: `Client ${phone}`, phone: String(phone), email: `c${phone}@client.test`, service: 'Bridal Makeup', totalPrice: 20000 * items.length,
    bookingDate: days[0], selectedDates: days, serviceStart: iso(days[0], start), serviceEnd: iso(days[0], end), pincode: pin, bookingItems: items, ...(status ? { status } : {}),
  });
};
const regionRow = (day, rid) => day.regions.find((r) => r.regionId === String(rid));
const gridOn = async (who, from, to = from) => {
  fresh();
  const r = await api('GET', `/booking-intel/grid?from=${from}&to=${to}`, who);
  assert.equal(r.status, 200, r.text);
  return r.body;
};

const b1 = await book(crm, { lead: irfana });
const b2 = await book(crm, { days: [D, addDays(D, 1), addDays(D, 2)], pin: PIN.feroke });
assert.equal(b1.status, 201, b1.text);
assert.equal(b2.status, 201, b2.text);

console.log('\n— 1. one capacity truth —');
await check('team slots minus leave: north has only Irfana on D (2 + 1); booked = every package on every date; the trial takes Sandra\'s evening', async () => {
  const g = await gridOn(salesMgr, D, addDays(D, 2));
  const d0 = g.days[0];
  const n0 = regionRow(d0, north._id);
  assert.deepEqual([n0.total.planned, n0.total.booked, n0.total.free], [3, 2, 1]);
  assert.equal(n0.level, 'last_slots');
  const nihalaRow = d0.teams.find((t) => t.name === 'Team Nihala');
  assert.deepEqual([nihalaRow.morning.of, nihalaRow.evening.of, nihalaRow.leave], [0, 0, 'none']);
  const irfanaRow = d0.teams.find((t) => t.name === 'Team Irfana');
  assert.deepEqual([irfanaRow.morning.used, irfanaRow.morning.free], [1, 1]);
  // the 3-date booking counts on all three dates
  assert.equal(regionRow(g.days[1], north._id).total.booked, 1);
  assert.equal(regionRow(g.days[2], north._id).total.booked, 1);
  assert.equal(regionRow(g.days[1], north._id).level, 'quiet');
  const s0 = regionRow(d0, south._id);
  assert.deepEqual([s0.evening.booked, s0.total.free], [1, 2]);
  const sandraRow = d0.teams.find((t) => t.name === 'Team Sandra');
  assert.equal(sandraRow.evening.free, 0, 'the trial holds her evening');
  assert.equal(d0.trials, 1);
});

console.log('\n— 2. the old count against the new one —');
await check('shadow report: the studio-wide count (one per booking, 3 + 3) disagrees with team slots', async () => {
  fresh();
  const r = await api('GET', `/booking-intel/shadow?from=${D}&to=${addDays(D, 1)}`, salesMgr);
  assert.equal(r.status, 200, r.text);
  const [d0, d1] = r.body.rows;
  assert.deepEqual([d0.old.planned, d0.old.booked], [6, 2]);
  assert.deepEqual([d0.new.planned, d0.new.booked], [6, 3], 'north 3 (leave) + south 3; 2 bookings + the trial');
  assert.deepEqual([d1.old.booked, d1.new.booked], [0, 1], 'the old count misses the 3-date booking\'s second day');
  assert.equal(r.body.differing >= 2, true);
});
await check('a postponed booking no longer holds its date in the studio-wide count', async () => {
  const day = addDays(D, 5);
  const b = await book(crm, { days: [day] });
  const month = async () => (await api('GET', `/slots/month?year=${Number(day.slice(0, 4))}&month=${Number(day.slice(5, 7))}`, crm)).body;
  const before = await month();
  const findDay = (m) => (m.days ?? []).find((x) => x.date === day);
  const bookedOf = (x) => x?.total?.booked ?? -99;
  const was = bookedOf(findDay(before));
  assert.equal(was, 1, JSON.stringify(findDay(before)));
  const put = await api('PUT', `/bookings/${b.body._id}`, crm, { status: 'postponed' });
  assert.equal(put.status, 200, put.text);
  assert.equal(bookedOf(findDay(await month())), was - 1);
  const f = await FreedSlot.find({ bookingId: b.body._id }).lean();
  assert.deepEqual(f.map((x) => [x.day, x.cause]), [[day, 'postponed']]);
});

console.log('\n— 3. the date chip —');
await check('a lead\'s date: the level of its region, and alternatives near a date with few or no slots', async () => {
  fresh();
  const r = await api('POST', '/booking-intel/day-status', sales1, { items: [{ key: 'a', day: D, districtId: String(kkd._id) }, { key: 'b', day: D, pincode: PIN.kollam }, { key: 'c', day: D }] });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.a.level, 'last_slots');
  assert.equal(r.body.a.regionName, 'Kerala North');
  assert.ok(r.body.a.alternatives.some((x) => x.day === addDays(D, 1)), JSON.stringify(r.body.a.alternatives));
  assert.equal(r.body.b.level, 'quiet');
  assert.equal(r.body.c.regionKnown, false, 'no place: the all-regions level');
});

console.log('\n— 4. leads for open dates —');
let L1;
let L2;
let L4;
await check('dated open leads on days with free slots, in working order; undated and lost leads left out; executives see their own', async () => {
  const mk = (o) => Lead.create({ phone: String(9000000000 + (n += 1)), leadDate: new Date(), source: 'Instagram', ...o });
  L1 = await mk({ name: 'Lead Hot North', enquiryDate: new Date(`${addDays(D, 1)}T00:00:00+05:30`), districtId: kkd._id, priority: 'Hot', assignedTo: sales1.id });
  L2 = await mk({ name: 'Lead Warm North', enquiryDate: new Date(`${D}T00:00:00+05:30`), location: 'Feroke, Kozhikode', priority: 'Warm', assignedTo: sales2.id });
  await mk({ name: 'Lead No Date', priority: 'Hot', assignedTo: sales1.id }); // enquiryDate = today by default
  L4 = await mk({ name: 'Lead Cold South', enquiryDate: new Date(`${D}T00:00:00+05:30`), location: 'Kollam', priority: 'Cold', assignedTo: sales1.id });
  await mk({ name: 'Lead Lost', enquiryDate: new Date(`${D}T00:00:00+05:30`), districtId: kkd._id, priority: 'Hot', status: 'Lost', assignedTo: sales1.id });
  assert.equal((await Lead.findOne({ name: 'Lead No Date' })).enquiryDateKnown, false, 'a lead with no date given is marked');
  fresh();
  const own = await api('GET', '/booking-intel/open-date-leads', sales1);
  assert.equal(own.status, 200, own.text);
  assert.deepEqual(own.body.items.map((i) => i.name), ['Lead Hot North', 'Lead Cold South']);
  const all = await api('GET', '/booking-intel/open-date-leads', salesMgr);
  assert.deepEqual(all.body.items.map((i) => [i.name, i.level]), [['Lead Hot North', 'quiet'], ['Lead Cold South', 'quiet'], ['Lead Warm North', 'last_slots']]);
  assert.equal(all.body.items[2].regionName, 'Kerala North', 'the region from the place text');
});
await check('offered: not offered again for 3 days; an executive can\'t act on another\'s lead', async () => {
  const r = await api('POST', `/booking-intel/leads/${L1._id}/offered`, sales1, { channel: 'call' });
  assert.equal(r.status, 200, r.text);
  fresh();
  const own = await api('GET', '/booking-intel/open-date-leads', sales1);
  assert.equal(own.body.items.find((i) => i.name === 'Lead Hot North').offerable, false);
  assert.equal((await api('POST', `/booking-intel/leads/${L2._id}/offered`, sales1, {})).status, 403);
});
await check('waitlist: a lead waits for a date; listed on her row', async () => {
  const r = await api('POST', `/booking-intel/leads/${L2._id}/waitlist`, salesMgr, { day: D });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.waitlist, [D]);
  const l = await Lead.findById(L2._id).lean();
  assert.equal(l.waitlist[0].regionId, String(north._id));
});

console.log('\n— 5. changes to a booking —');
await check('a cancellation 14 days out: the cancel stamp and reason, a freed slot with its region and lead time', async () => {
  const put = await api('PUT', `/bookings/${b1.body._id}`, crm, { status: 'cancelled', cancelReason: 'family' });
  assert.equal(put.status, 200, put.text);
  const b = await Booking.findById(b1.body._id).lean();
  assert.ok(b.cancelledAt);
  assert.equal(b.cancelReason, 'family');
  const f = await FreedSlot.find({ bookingId: b1.body._id }).lean();
  assert.deepEqual(f.map((x) => [x.day, x.half, x.regionId, x.cause, x.leadDays]), [[D, 'morning', String(north._id), 'cancelled', 14]]);
});
await check('a booking moved to other dates: the date-change log, and the days it left freed', async () => {
  const b = await Booking.findById(b2.body._id).lean();
  const items = b.bookingItems.map((i, k) => ({ ...i, selectedDates: [addDays(D, k + 1)] }));
  const put = await api('PUT', `/bookings/${b2.body._id}`, crm, { bookingItems: items, selectedDates: [addDays(D, 1), addDays(D, 2), addDays(D, 3)], bookingDate: addDays(D, 1) });
  assert.equal(put.status, 200, put.text);
  const after = await Booking.findById(b2.body._id).lean();
  assert.equal(after.dateChanges?.length, 1, JSON.stringify(after.dateChanges));
  assert.deepEqual(after.dateChanges[0].fromDays, [D, addDays(D, 1), addDays(D, 2)]);
  const f = await FreedSlot.find({ bookingId: b2.body._id }).lean();
  assert.deepEqual(f.map((x) => [x.day, x.cause]), [[D, 'moved']]);
});
await check('a deleted booking releases its allocation rows and records its freed slot', async () => {
  const day = addDays(D, 6);
  const b = await book(crm, { days: [day], lead: irfana });
  await ArtistAllocation.collection.insertOne({ kind: 'allocation', bookingId: new mongoose.Types.ObjectId(b.body._id), unitKey: 'i:0', day, half: 'morning', teamId: tIrfana._id, slotKey: `${tIrfana._id}|${day}|M1`, active: true, holdsSlot: true, createdAt: new Date() });
  const del = await api('DELETE', `/bookings/${b.body._id}`, admin);
  assert.equal(del.status, 200, del.text);
  const row = await ArtistAllocation.findOne({ bookingId: b.body._id }).lean();
  assert.deepEqual([row.active, row.releasedReason], [false, 'deleted']);
  assert.deepEqual((await FreedSlot.find({ bookingId: b.body._id }).lean()).map((x) => x.cause), ['deleted']);
});

console.log('\n— 6. the dead-slot sweep —');
const BUSY = addDays(D, 8);
await check('empty team slots on a busy day, quiet days (their team slots folded in), the slots freed late (with the waitlisted lead)', async () => {
  // a busy north day: Irfana and Nihala each take both mornings, their evenings stay free
  for (const [lead, start, end] of [[irfana, '07:00', '09:00'], [irfana, '10:30', '12:30'], [nihala, '07:00', '09:00'], [nihala, '10:30', '12:30']]) {
    assert.equal((await book(crm, { days: [BUSY], start, end, lead })).status, 201);
  }
  fresh();
  const r = await api('GET', '/booking-intel/dead-slots', crm);
  assert.equal(r.status, 200, r.text);
  const late = r.body.items.filter((i) => i.kind === 'late_freed');
  // the cancelled and the moved booking both freed D's morning; the postponed one D+5, the deleted one D+6 — all within 21 days
  assert.deepEqual(late.map((i) => [i.day, i.half, i.regionName]), [[D, 'morning', 'Kerala North'], [D, 'morning', 'Kerala North'], [addDays(D, 5), 'morning', 'Kerala North'], [addDays(D, 6), 'morning', 'Kerala North']], JSON.stringify(late.map((i) => [i.day, i.half, i.regionName])));
  assert.equal(late[0].waitlisted, 1);
  assert.equal(late[2].waitlisted, 0);
  const busyTeams = r.body.items.filter((i) => i.kind === 'team_slot' && i.day === BUSY).map((i) => [i.teamName, i.half]).sort();
  assert.deepEqual(busyTeams, [['Team Irfana', 'evening'], ['Team Nihala', 'evening']]);
  assert.ok(r.body.items.some((i) => i.kind === 'quiet_day' && i.regionName === 'Kerala South' && i.day === D));
  assert.ok(!r.body.items.some((i) => i.kind === 'team_slot' && i.teamName === 'Team Sandra' && i.day === D), 'a quiet day\'s team slots fold into it');
  assert.ok(!r.body.items.some((i) => i.kind === 'team_slot' && i.day > addDays(TODAY, 30)), 'team slots only within 30 days');
});
await check('offered and filler work; a filled quiet day closes by itself on the next sweep', async () => {
  const list = (await api('GET', '/booking-intel/dead-slots', crm)).body.items;
  const quiet = list.find((i) => i.kind === 'quiet_day' && i.regionName === 'Kerala South' && i.day === D);
  const off = await api('POST', `/booking-intel/dead-slots/${quiet.id}/action`, marketing, { action: 'offered', note: 'Instagram story' });
  assert.deepEqual([off.status, off.body.status], [200, 'offered']);
  // Sandra's two mornings on D get booked: south D is full (the trial holds her evening)
  assert.equal((await book(crm, { days: [D], pin: PIN.kollam, start: '07:00', end: '09:00', lead: sandra })).status, 201);
  assert.equal((await book(crm, { days: [D], pin: PIN.kollam, start: '10:30', end: '12:30', lead: sandra })).status, 201);
  fresh();
  await sweepDeadSlots();
  assert.equal((await DeadSlot.findById(quiet.id).lean()).status, 'filled');
  const irf = list.find((i) => i.kind === 'team_slot' && i.teamName === 'Team Irfana' && i.day === BUSY);
  const fill = await api('POST', `/booking-intel/dead-slots/${irf.id}/action`, crm, { action: 'filler', note: 'Portfolio shoot' });
  assert.deepEqual([fill.status, fill.body.status], [200, 'filler']);
  assert.equal((await api('POST', `/booking-intel/dead-slots/${irf.id}/action`, crm, { action: 'nope' })).status, 400);
  assert.equal((await api('POST', `/booking-intel/dead-slots/${irf.id}/action`, artistUser, { action: 'note', note: 'x' })).status, 403);
});
await check('alerts (when switched on): one notification per slot freed late, to sales, CRM and the Artist Head', async () => {
  const on = await api('PUT', '/booking-intel/settings', salesMgr, { alertsOn: true });
  assert.deepEqual([on.status, on.body.alertsOn], [200, true]);
  const day = addDays(D, 3);
  const b = await book(crm, { days: [day], pin: PIN.kollam, lead: sandra });
  fresh();
  await sweepDeadSlots();
  await api('PUT', `/bookings/${b.body._id}`, crm, { status: 'cancelled' });
  fresh();
  await sweepDeadSlots();
  const notes = await Notification.find({ type: 'slot_freed' }).lean();
  assert.ok(notes.length >= 1, 'notified');
  const forSales = notes.filter((x) => String(x.recipient) === sales1.id);
  assert.equal(forSales.length, 1, 'one per person per day');
  assert.equal(forSales[0].link, '/booking-intel?tab=slots');
});

console.log('\n— 7. settings, auspicious days, access —');
await check('settings: managers edit, an executive can\'t; auspicious days show on the grid', async () => {
  assert.equal((await api('PUT', '/booking-intel/settings', sales1, { quietShare: 0.5 })).status, 403);
  const aus = await api('POST', '/booking-intel/auspicious', salesMgr, { day: addDays(D, 1), name: 'Muhurtham' });
  assert.equal(aus.status, 200, aus.text);
  const g = await gridOn(sales1, addDays(D, 1));
  assert.equal(g.days[0].auspicious?.name, 'Muhurtham');
  assert.equal((await api('POST', '/booking-intel/auspicious', sales1, { day: D, name: 'x' })).status, 403);
  assert.equal((await api('DELETE', `/booking-intel/auspicious/${addDays(D, 1)}`, salesMgr)).status, 200);
});
await check('access: an artist can\'t see it; HR / marketing can read; bad ranges are refused', async () => {
  assert.equal((await api('GET', '/booking-intel/grid', artistUser)).status, 403);
  assert.equal((await api('GET', '/booking-intel/dead-slots', marketing)).status, 200);
  assert.equal((await api('GET', `/booking-intel/grid?from=${D}&to=${addDays(D, 200)}`, salesMgr)).status, 200, 'capped to 120 days, not refused');
  assert.equal((await api('GET', '/booking-intel/grid?from=tomorrow&to=x', salesMgr)).status, 400);
});

console.log('\n— 8. the calendar\'s works list (filters) —');
await check('every package on every day, with its place, team, status, event type and client type; cancelled kept; a repeat client', async () => {
  const again = await api('POST', '/bookings', crm, {
    customerName: 'Client again', phone: '+91 98973 00001', email: 'again@client.test', service: 'Engagement', totalPrice: 15000,
    bookingDate: addDays(D, 1), selectedDates: [addDays(D, 1)], serviceStart: iso(addDays(D, 1), '17:00'), serviceEnd: iso(addDays(D, 1), '19:00'), pincode: PIN.kollam,
    bookingItems: [{ service: 'Engagement', selectedDates: [addDays(D, 1)], startTime: '17:00', endTime: '19:00', totalPrice: 15000, assignedStaff: [{ employeeId: String(sandra._id), artistName: 'Sandra', roleType: 'lead' }] }],
  });
  assert.equal(again.status, 201, again.text);
  const r = await api('GET', `/booking-intel/works?from=${D}&to=${addDays(D, 2)}`, crm);
  assert.equal(r.status, 200, r.text);
  const w1 = r.body.works.find((w) => w.bookingId === String(b1.body._id));
  assert.ok(w1, 'the cancelled booking is listed (the calendar counts it)');
  assert.equal(w1.status, 'cancelled');
  assert.equal(w1.teamId, String(tIrfana._id));
  assert.equal(w1.regionId, String(north._id));
  assert.equal(w1.districtId, String(kkd._id));
  assert.deepEqual(w1.artists, ['Irfana']);
  assert.equal(w1.unassigned, false);
  assert.equal(w1.repeat, false, 'her first booking');
  assert.match(w1.client, /^Client /);
  const w2 = r.body.works.filter((w) => w.bookingId === String(b2.body._id));
  assert.deepEqual(w2.map((w) => w.day), [addDays(D, 1), addDays(D, 2)], 'one row per package per day — moved to D+1..D+3 in 5, so two of them here');
  assert.ok(w2.every((w) => w.unassigned && w.eventType === 'Bridal Makeup' && w.half === 'morning'));
  const wa = r.body.works.find((w) => w.bookingId === String(again.body._id));
  assert.equal(wa.repeat, true, 'the same phone booked before, typed differently');
  assert.equal(wa.half, 'evening');
  assert.equal(wa.teamId, String(tSandra._id));
  assert.equal(wa.regionId, String(south._id));
  assert.ok(r.body.teams.some((t) => t.id === String(tIrfana._id) && t.people.some((p) => p.name === 'Irfana')));
  assert.ok(r.body.districts.some((d) => d.name === 'Kozhikode'));
  assert.ok(!('phone' in w1), 'no phone numbers in the list');
});
await check('works list: HR sees initials only; an artist is refused; bad dates are refused', async () => {
  const hr = await login('Hana', 'hr');
  const r = await api('GET', `/booking-intel/works?from=${D}&to=${D}`, hr);
  assert.equal(r.status, 200, r.text);
  assert.ok(r.body.works.length > 0);
  assert.ok(r.body.works.every((w) => !w.client.startsWith('Client ')), 'initials, not names');
  assert.equal((await api('GET', `/booking-intel/works?from=${D}&to=${D}`, artistUser)).status, 403);
  assert.equal((await api('GET', '/booking-intel/works?from=x&to=y', crm)).status, 400);
});

console.log('\n— 9. the Today board, the dead-slot table, Results, the data check —');
await check('dead slots carry the money at risk and the leads who could fill them (names only for those who act)', async () => {
  fresh();
  const r = await api('GET', '/booking-intel/dead-slots', crm);
  assert.equal(r.status, 200, r.text);
  assert.ok(r.body.slotValue?.value > 0, 'what one slot is worth');
  const live = r.body.items.filter((i) => ['open', 'offered'].includes(i.status));
  assert.ok(live.length > 0);
  assert.ok(live.every((i) => i.atRisk === i.free * r.body.slotValue.value));
  assert.equal(r.body.atRiskTotal, live.reduce((n, i) => n + i.atRisk, 0));
  assert.ok(live.every((i) => typeof i.leadCount === 'number' && Array.isArray(i.leads)));
  const withLeads = live.find((i) => i.leadCount > 0);
  assert.ok(withLeads, 'some slot has leads near its date');
  assert.ok(withLeads.leads.every((l) => l.name !== undefined && Math.abs(l.daysAway) <= 3));
  const hr = await login('Hema', 'hr');
  const h = await api('GET', '/booking-intel/dead-slots', hr);
  assert.equal(h.status, 200, h.text);
  assert.ok(h.body.items.every((i) => i.leads.length === 0), 'HR sees how many leads, not who');
  assert.ok(h.body.items.some((i) => i.leadCount > 0));
});
await check('bulk: one action on many slots; filler work needs a note; HR can\'t act', async () => {
  const r = await api('GET', '/booking-intel/dead-slots', crm);
  const ids = r.body.items.filter((i) => i.status === 'open').slice(0, 2).map((i) => i.id);
  assert.equal(ids.length, 2);
  const ok = await api('POST', '/booking-intel/dead-slots/bulk', crm, { ids, action: 'offered' });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.done, 2);
  assert.equal((await api('POST', '/booking-intel/dead-slots/bulk', crm, { ids, action: 'filler' })).status, 400);
  assert.equal((await api('POST', '/booking-intel/dead-slots/bulk', crm, { ids: [], action: 'offered' })).status, 400);
  const hr = await login('Hari', 'hr');
  assert.equal((await api('POST', '/booking-intel/dead-slots/bulk', hr, { ids, action: 'offered' })).status, 403);
  const after = await api('GET', '/booking-intel/dead-slots', crm);
  assert.ok(ids.every((id) => after.body.items.find((i) => i.id === id)?.status === 'offered'));
});
await check('Today: slots freed late, this week\'s quiet days with their leads, Hot leads on last slots, the money at risk', async () => {
  fresh();
  const r = await api('GET', '/booking-intel/today', salesMgr);
  assert.equal(r.status, 200, r.text);
  for (const k of ['lateFreed', 'soon', 'hotLastSlots', 'waitlistReady']) assert.ok(Array.isArray(r.body[k]), k);
  assert.ok(r.body.atRisk.next30 >= r.body.atRisk.next7);
  assert.ok(r.body.soon.every((i) => i.kind !== 'late_freed' && i.daysOut <= 6));
  assert.ok(r.body.hotLastSlots.every((l) => l.priority === 'Hot' && l.level === 'last_slots'));
  assert.ok('fillRate' in r.body.month);
  const mine = await api('GET', '/booking-intel/today', sales1);
  assert.equal(mine.status, 200, mine.text);
  assert.ok([...mine.body.hotLastSlots, ...mine.body.waitlistReady].every((l) => l.assignedToName === '' || l.assignedToName === 'Sam'), 'an executive: her own leads');
});
await check('Results: 8 weeks by default, each week found = filled + filler + expired + open; offers counted by person', async () => {
  const r = await api('GET', '/booking-intel/results', crm);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.weeks.length, 8);
  assert.ok(r.body.weeks.every((w) => w.found === w.filled + w.filler + w.expired + w.open));
  assert.ok(r.body.topOfferers.some((o) => o.name === 'Sana' && o.count >= 2), 'the bulk offers above');
  assert.equal((await api('GET', '/booking-intel/results?weeks=3', crm)).body.weeks.length, 3);
});
await check('the data check: a team with no region is named; regions with works but no team are listed', async () => {
  const stray = await artist('Rasha', 7);
  await ArtistTeam.create({ name: 'Team Rasha', leadEmployeeId: stray._id, rotationOrder: 9 });
  fresh();
  const r = await api('GET', '/booking-intel/health', marketing);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.teamsNoRegion.map((t) => t.name), ['Team Rasha']);
  assert.ok(Array.isArray(r.body.regionsWithoutTeams));
  assert.equal((await api('GET', '/booking-intel/health', artistUser)).status, 403);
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
