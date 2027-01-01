// End-to-end check of an artist's "My works" list (GET /api/bookings/my-works) — against a THROWAWAY local MongoDB (needs a mongod on
// 127.0.0.1:27099; refuses to run against anything else and drops its database first):
//
//   mkdir -p /tmp/lead-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/lead-e2e --fork --logpath /tmp/lead-e2e/log
//   node tests/e2e/my-works.e2e.mjs
//
// Works entered in the WRONG order (the latest first), a three-day wedding, a package she is not on, a day that is over but never
// marked completed, a cancelled work, another artist's work; the dates are relative to today (IST) since the endpoint is.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
// NOTHING leaves this machine: the code under test loads the real .env (dotenv does not override a variable that is already set, even
// to ''), so every outbound service's key is blanked first.
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'META_APP_SECRET', 'META_SYSTEM_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'DROPBOX_ACCESS_TOKEN']) {
  process.env[k] = '';
}
// The map service is a stand-in on a host that can't exist (checked below); the office is fixed so the numbers are exact.
process.env.ORS_BASE_URL = 'https://ors.e2e.invalid';
Object.assign(process.env, { HQ_LAT: '11.25', HQ_LNG: '75.83', HQ_LABEL: 'HiLITE Business Park, Kozhikode' });
await mongoose.connect('mongodb://127.0.0.1:27099/my_works_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const Employee = await imp('models/Employee.js');
const Booking = await imp('models/Booking.js');
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
const { todayIst, addDays } = await import(new URL('utils/istDate.js', root));
await import(new URL('utils/asyncErrors.js', root));
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/bookings', await imp('routes/bookingRoutes.js'));
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const origin = `http://127.0.0.1:${server.address().port}/api/bookings`;

const get = async (who, params = {}) => {
  const res = await fetch(`${origin}/my-works?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${who.token}` } });
  const text = await res.text();
  let body = {};
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body, text };
};

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✔ ${name}`); } catch (e) { failures.push(name); console.log(`  ✖ ${name}\n      ${String(e.stack ?? e.message).split('\n').slice(0, 8).join('\n      ')}`); }
};

let n = 0;
const login = async (name, role, employee) => {
  n += 1;
  const emp = employee ?? (await Employee.create({ name, department: 'Artist', role: 'artist' }));
  const user = await User.create({ name, email: `u${n}@e2e.test`, password: 'secret123', role, employeeId: emp._id });
  return { emp, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const nihala = await login('Nihala', 'artist');
const sana = await login('Sana', 'artist');
const boss = await login('Boss', 'admin');
const staff = (who, roleType = 'lead') => ({ employeeId: who.emp._id, artistName: who.emp.name, roleType });

const T = todayIst();
const D = (k) => addDays(T, k);
const at = (day, hhmm) => new Date(`${day}T${hhmm}:00+05:30`);
const work = (customerName, days, assignedStaff, extra = {}) =>
  Booking.create({
    customerName,
    service: 'Bridal Makeup',
    district: 'Kozhikode',
    bookingDate: at(days[0], '06:00'),
    serviceStart: at(days[0], extra.start ?? '06:00'),
    serviceEnd: at(days[days.length - 1], '10:00'),
    selectedDates: days,
    status: 'confirmed',
    totalPrice: 30000,
    assignedStaff,
    ...extra,
  });

// entered in the wrong order: the furthest work first, today's last — the old list showed them newest-entered first
const far = await work('Far Away', [D(20)], [staff(nihala)], { totalPrice: 100000 });
const tmrLate = await work('Tomorrow Late', [D(1)], [staff(nihala)], { start: '15:00' });
const wedding = await work('Three Day', [D(-1), D(0), D(1)], [staff(nihala), staff(sana, 'assistant')], { totalPrice: 200000 });
const tmrEarly = await work('Tomorrow Early', [D(1)], [staff(nihala)], { start: '04:30' });
const today = await work('Today Bride', [D(0)], [staff(nihala)], { start: '09:00' });
// a two-event booking: Nihala only on the wedding (day +3), Sana on the engagement (day +2)
const twoEvents = await work('Two Events', [D(2), D(3)], [staff(nihala), staff(sana)], {
  bookingItems: [
    { service: 'Engagement', selectedDates: [D(2)], startTime: '16:00', endTime: '19:00', assignedStaff: [staff(sana)] },
    { service: 'Wedding', selectedDates: [D(3)], startTime: '05:00', endTime: '09:00', assignedStaff: [staff(nihala)] },
  ],
});
const pastOpen = await work('Past Not Marked', [D(-2)], [staff(nihala)]);
const pastDone = await work('Past Done', [D(-3)], [staff(nihala)], { status: 'completed' });
await work('Cancelled One', [D(1)], [staff(nihala)], { status: 'cancelled' });
await work('Lost One', [D(4)], [staff(nihala)], { status: 'Lost' });
await work('Pending Past', [D(-1)], [staff(nihala)], { status: 'pending' });
await work('Sana Only', [D(1)], [staff(sana)]);

const names = (b) => b.items.map((r) => `${r.booking.customerName}@${r.day}`);

console.log('\n— upcoming: soonest day first, by start time; one row per work day —');
await check('the works come back by date and time, not by when they were entered; past days and cancelled works are gone', async () => {
  const r = await get(nihala);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(names(r.body), [
    `Three Day@${D(0)}`, // 06:00
    `Today Bride@${D(0)}`, // 09:00
    `Tomorrow Early@${D(1)}`, // 04:30
    `Three Day@${D(1)}`, // 06:00
    `Tomorrow Late@${D(1)}`, // 15:00
    `Two Events@${D(3)}`, // only her package's day
    `Far Away@${D(20)}`,
  ]);
  const three = r.body.items.filter((x) => x.booking.customerName === 'Three Day');
  assert.deepEqual(three.map((x) => [x.dayIndex, x.dayCount]), [[2, 3], [3, 3]]);
  const two = r.body.items.find((x) => x.booking.customerName === 'Two Events');
  assert.deepEqual([two.start, two.end], ['05:00', '09:00']);
  assert.equal(r.body.view, 'upcoming');
  assert.equal(r.body.today, T);
  assert.ok(r.body.items.every((x) => x.autoDone === false));
  // the booking is the whole record the app already reads (phone, items, staff…)
  assert.equal(String(r.body.items[0].booking._id), String(wedding._id));
  assert.ok(Array.isArray(r.body.items[0].booking.assignedStaff));
});
await check('the figures: next work, today, tomorrow, this week, total, booking value once per booking', async () => {
  const s = (await get(nihala)).body.summary;
  assert.deepEqual(s.next, { day: D(0), start: '06:00', bookingId: String(wedding._id) });
  assert.equal(s.today, 2);
  assert.equal(s.tomorrow, 3);
  assert.equal(s.thisWeek, 6);
  assert.equal(s.total, 7);
  assert.equal(s.bookingValue, 100000 + 30000 + 200000 + 30000 + 30000 + 30000);
});
await check('paging: limit 3 → three pages, in the same order', async () => {
  const p1 = (await get(nihala, { limit: 3 })).body;
  const p3 = (await get(nihala, { limit: 3, page: 3 })).body;
  assert.deepEqual([p1.totalItems, p1.totalPages, p1.items.length, p3.items.length], [7, 3, 3, 1]);
  assert.deepEqual(names(p3), [`Far Away@${D(20)}`]);
  assert.equal(p1.summary.total, 7, 'the figures are of the whole list, not the page');
});
await check('another artist on the same booking sees her own days only', async () => {
  const r = await get(sana);
  // the 6:00 tie on day +1 goes to the booking entered first
  assert.deepEqual(names(r.body), [`Three Day@${D(0)}`, `Three Day@${D(1)}`, `Sana Only@${D(1)}`, `Two Events@${D(2)}`]);
  assert.deepEqual(r.body.items.find((x) => x.booking.customerName === 'Two Events').start, '16:00');
});

console.log('\n— completed: the month, newest day first —');
await check('a day that is over goes to Completed (autoDone, booking unchanged); pending never worked is not there', async () => {
  const month = T.slice(0, 7);
  const r = await get(nihala, { view: 'completed', month });
  assert.equal(r.status, 200, r.text);
  const expect = [
    [`Three Day@${D(-1)}`, true],
    [`Past Not Marked@${D(-2)}`, true],
    [`Past Done@${D(-3)}`, false],
  ].filter(([k]) => k.split('@')[1].startsWith(month));
  assert.deepEqual(r.body.items.map((x) => [`${x.booking.customerName}@${x.day}`, x.autoDone]), expect);
  assert.equal(r.body.summary.done, expect.length);
  assert.equal((await Booking.findById(pastOpen._id).lean()).status, 'confirmed', 'the booking itself is not changed');
  assert.equal((await Booking.findById(pastDone._id).lean()).status, 'completed');
});
await check('a work finished ahead of its day is in Completed, not Upcoming', async () => {
  await Booking.updateOne({ _id: tmrLate._id }, { status: 'completed' });
  const up = (await get(nihala)).body;
  assert.ok(!names(up).includes(`Tomorrow Late@${D(1)}`));
  const done = (await get(nihala, { view: 'completed', month: D(1).slice(0, 7) })).body;
  assert.ok(names(done).includes(`Tomorrow Late@${D(1)}`));
  await Booking.updateOne({ _id: tmrLate._id }, { status: 'confirmed' });
});

console.log('\n— the travel strip counts every day of a multi-day work —');
await check('day +1 has three works (the wedding\'s last day included): each knows its place and the next one, at that day\'s times', async () => {
  const ids = [wedding, tmrEarly, tmrLate, today].map((b) => String(b._id)).join(',');
  const res = await fetch(`${origin}/next-work?ids=${ids}`, { headers: { authorization: `Bearer ${nihala.token}` } });
  assert.equal(res.status, 200);
  const body = await res.json();
  const h = (b, day) => body.dayHints[String(b._id)]?.[day];
  // today: the wedding (6:00) then Today Bride (9:00)
  assert.deepEqual([h(wedding, D(0)).position, h(wedding, D(0)).total, h(wedding, D(0)).next.customerName], [1, 2, 'Today Bride']);
  assert.deepEqual([h(today, D(0)).position, h(today, D(0)).total, h(today, D(0)).next], [2, 2, null]);
  // tomorrow: Tomorrow Early 4:30 → the wedding's day 3 at 6:00 → Tomorrow Late 15:00 — three, not two
  assert.deepEqual([h(tmrEarly, D(1)).position, h(tmrEarly, D(1)).total], [1, 3]);
  const toWedding = h(tmrEarly, D(1)).next;
  assert.equal(toWedding.customerName, 'Three Day');
  assert.equal(new Date(toWedding.serviceStart).toISOString(), at(D(1), '06:00').toISOString(), 'the wedding at ITS time that day, not its first day');
  assert.deepEqual([h(wedding, D(1)).position, h(wedding, D(1)).total, h(wedding, D(1)).next.customerName], [2, 3, 'Tomorrow Late']);
  assert.deepEqual([h(tmrLate, D(1)).position, h(tmrLate, D(1)).total, h(tmrLate, D(1)).next], [3, 3, null]);
  // older app builds still get one hint per work: its first day
  assert.equal(body.hints[String(wedding._id)].dayKey, D(-1));
  assert.equal(body.hints[String(tmrEarly._id)].dayKey, D(1));
  assert.equal(body.distanceReady, false, 'no map service on this machine: places and order only');
  // 2026-12-24: the road INTO each work — her first from the office, the others from the work before (not measured here)
  assert.deepEqual(h(tmrEarly, D(1)).from, { kind: 'office', label: 'HiLITE Business Park, Kozhikode', km: null, durationMin: 0, approximate: true, note: 'not_configured' });
  assert.deepEqual([h(wedding, D(1)).from.kind, h(wedding, D(1)).from.bookingId, h(wedding, D(1)).from.note], ['work', String(tmrEarly._id), 'not_configured']);
  assert.equal(new Date(h(tmrLate, D(1)).from.serviceStart).toISOString(), at(D(1), '06:00').toISOString(), 'from the wedding, at its time that day');
  assert.equal(body.office.label, 'HiLITE Business Park, Kozhikode');
});

// ── the office → first work → next work, measured (2026-12-24, the user: "first work show the HiLITE Business Park to first work,
// then the second work the time and distance from the first … if n works") ──
// A stand-in map: 0.01° = 1 km, 2 min a km. Only requests to the stand-in host are answered; anything else goes on as normal.
const realFetch = globalThis.fetch;
let mapCalls = 0;
const withMap = async (fn) => {
  process.env.ORS_API_KEY = 'e2e-stand-in';
  globalThis.fetch = async (url, opts) => {
    const u = new URL(String(url));
    if (u.hostname !== 'ors.e2e.invalid') return realFetch(url, opts);
    mapCalls += 1;
    const [a, b] = [u.searchParams.get('start'), u.searchParams.get('end')].map((p) => p.split(',').map(Number)); // lng,lat
    const km = Math.round((Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1])) * 100 * 10) / 10;
    return new Response(JSON.stringify({ features: [{ properties: { summary: { distance: km * 1000, duration: km * 120 } } }] }), { status: 200 });
  };
  try {
    return await fn();
  } finally {
    globalThis.fetch = realFetch;
    process.env.ORS_API_KEY = '';
  }
};
const ammu = await login('Ammu', 'artist');
const pin = (lat, lng) => ({ mapUrl: `https://www.google.com/maps?q=${lat},${lng}` });
const a1 = await work('Ammu First', [D(5)], [staff(ammu)], { start: '09:00', ...pin(11.3, 75.83) }); // 5 km from the office
const a2 = await work('Ammu Second', [D(5)], [staff(ammu)], { start: '14:00', ...pin(11.3, 75.93) }); // 10 km on from the first
const a3 = await work('Ammu Alone', [D(6)], [staff(ammu)], { start: '10:00', ...pin(11.25, 75.88) }); // her only work that day, 5 km
const ArtistDayRoute = await imp('models/ArtistDayRoute.js');
const nextWork = async (who, list) => (await fetch(`${origin}/next-work?ids=${list.map((b) => String(b._id)).join(',')}`, { headers: { authorization: `Bearer ${who.token}` } })).json();
const dayRoutes = async (who, date, emps) => fetch(`${origin}/day-routes?date=${date}&employeeIds=${emps.map((e) => String(e.emp._id)).join(',')}`, { headers: { authorization: `Bearer ${who.token}` } });

await check('two works: the first is 5 km · 10 min from the office, the second 10 km · 20 min from the first', async () => {
  const body = await withMap(() => nextWork(ammu, [a1, a2]));
  const first = body.dayHints[String(a1._id)][D(5)];
  const second = body.dayHints[String(a2._id)][D(5)];
  assert.deepEqual(first.from, { kind: 'office', label: 'HiLITE Business Park, Kozhikode', km: 5, durationMin: 10, approximate: false, note: '' });
  assert.deepEqual([second.from.kind, second.from.bookingId, second.from.km, second.from.durationMin], ['work', String(a1._id), 10, 20]);
  assert.equal(first.next.km, 10, 'the road on to the next work is unchanged');
  assert.equal(body.distanceReady, true);
  const stored = await ArtistDayRoute.findOne({ employeeId: ammu.emp._id, dayKey: D(5) }).lean();
  assert.deepEqual(stored.legs.map((l) => [l.fromStart, l.fromBookingId && String(l.fromBookingId), String(l.toBookingId), l.km]), [
    [true, null, String(a1._id), 5],
    [false, String(a1._id), String(a2._id), 10],
  ]);
});
await check('asked again, the stored day answers — the map is not asked again', async () => {
  const before = mapCalls;
  const body = await withMap(() => nextWork(ammu, [a1, a2]));
  assert.equal(body.dayHints[String(a2._id)][D(5)].from.km, 10);
  assert.equal(mapCalls, before);
});
await check('the works screen does not measure a day with one work; the calendar does: 5 km from the office', async () => {
  const before = mapCalls;
  const mine = await withMap(() => nextWork(ammu, [a3]));
  assert.deepEqual([mine.dayHints[String(a3._id)][D(6)].total, mine.dayHints[String(a3._id)][D(6)].from], [1, null]);
  assert.equal(mapCalls, before, 'nothing looked up for the works screen');
  const res = await withMap(() => dayRoutes(boss, D(6), [ammu]));
  assert.equal(res.status, 200);
  const cal = await res.json();
  assert.deepEqual(cal.artists[String(ammu.emp._id)][String(a3._id)], {
    position: 1, total: 1, from: { kind: 'office', label: 'HiLITE Business Park, Kozhikode', km: 5, durationMin: 10, approximate: false, note: '' },
  });
  assert.equal(cal.office.label, 'HiLITE Business Park, Kozhikode');
});
await check('the calendar\'s day: every work of each artist named, in order, with the road into it', async () => {
  const cal = await (await withMap(() => dayRoutes(boss, D(5), [ammu, nihala]))).json();
  const day = cal.artists[String(ammu.emp._id)];
  assert.deepEqual(Object.keys(day), [String(a1._id), String(a2._id)]);
  assert.deepEqual([day[String(a1._id)].from.kind, day[String(a1._id)].from.km, day[String(a2._id)].from.kind, day[String(a2._id)].from.km], ['office', 5, 'work', 10]);
  assert.equal(cal.artists[String(nihala.emp._id)], undefined, 'Nihala has no work that day');
});
await check('the calendar\'s day: an artist sees only her own; a bad date is refused; moving a venue measures again', async () => {
  const sneaky = await (await dayRoutes(sana, D(5), [ammu])).json();
  assert.deepEqual(sneaky.artists, {});
  const own = await (await dayRoutes(ammu, D(6), [ammu])).json();
  assert.equal(own.artists[String(ammu.emp._id)][String(a3._id)].from.km, 5);
  assert.equal((await dayRoutes(boss, '2026-13-01', [ammu])).status, 400);
  await Booking.updateOne({ _id: a1._id }, { $set: pin(11.35, 75.83) }); // 10 km from the office now, 15 km to the second
  const moved = await (await withMap(() => dayRoutes(boss, D(5), [ammu]))).json();
  const day = moved.artists[String(ammu.emp._id)];
  assert.deepEqual([day[String(a1._id)].from.km, day[String(a2._id)].from.km], [10, 15]);
});
await check('another artist\'s work is not counted in her day; a cancelled one is not either', async () => {
  const res = await fetch(`${origin}/next-work?ids=${String(tmrEarly._id)}`, { headers: { authorization: `Bearer ${nihala.token}` } });
  const body = await res.json();
  // Sana Only (day +1) and Cancelled One (day +1) are not hers / dead
  assert.equal(body.dayHints[String(tmrEarly._id)][D(1)].total, 3);
});

console.log('\n— who sees what —');
await check('an artist cannot read another artist\'s works; admin can with employeeId', async () => {
  const sneaky = await get(sana, { employeeId: String(nihala.emp._id) });
  assert.ok(!names(sneaky.body).some((x) => x.startsWith('Far Away')), 'the artist still sees only her own');
  const admin = await get(boss, { employeeId: String(nihala.emp._id) });
  assert.equal(admin.body.totalItems, 7);
});
// 2026-12-24: Manage Booking's "Today's works" card shows the road between the artist's works to whoever opens the booking
await check('the road between her works: a CRM login may name the artist; another artist naming her still gets her own day', async () => {
  const crm = await login('Crm Desk', 'crm', await Employee.create({ name: 'Crm Desk', department: 'CRM', role: 'crm' }));
  const ids = [tmrEarly, tmrLate].map((b) => String(b._id)).join(',');
  const ask = async (who) => (await fetch(`${origin}/next-work?ids=${ids}&employeeId=${String(nihala.emp._id)}`, { headers: { authorization: `Bearer ${who.token}` } })).json();
  const staff = await ask(crm);
  assert.deepEqual([staff.dayHints[String(tmrEarly._id)][D(1)].position, staff.dayHints[String(tmrEarly._id)][D(1)].total], [1, 3]);
  const other = await ask(sana);
  assert.deepEqual(other.dayHints, {}, 'Sana is on neither work: nothing of Nihala\'s day');
});
// 2026-12-31: associates (outside artists) are not staff, so they are not on the booking's team: the row names them, on their own day
await check('the associates of the same work that day come with the row: name, part and phone, never the fee', async () => {
  const Associate = await imp('models/Associate.js');
  const AssociateWork = await imp('models/AssociateWork.js');
  const safa = await Associate.create({ name: 'Safa', phone: '9000011111', parts: ['Hair'] });
  await AssociateWork.create({ _id: `${wedding._id}_${safa._id}`, bookingId: wedding._id, associateId: safa._id, associateName: 'Safa', parts: ['Hair'], days: [D(1)], fee: 4321 });
  const r = await get(nihala);
  assert.equal(r.status, 200, r.text);
  const three = r.body.items.filter((x) => x.booking.customerName === 'Three Day');
  assert.deepEqual(three.map((x) => x.associates), [[], [{ name: 'Safa', phone: '9000011111', parts: ['Hair'] }]]);
  assert.ok(r.body.items.filter((x) => x.booking.customerName !== 'Three Day').every((x) => x.associates.length === 0));
  assert.ok(!r.text.includes('4321'), 'the fee must not reach an artist');
});
await check('a login with no staff profile sees nothing', async () => {
  n += 1;
  const user = await User.create({ name: 'Loose', email: `u${n}@e2e.test`, password: 'secret123', role: 'artist' });
  const r = await get({ token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.items.length, r.body.summary.total, r.body.summary.next], [0, 0, null]);
});
await check('no token → 401', async () => {
  const res = await fetch(`${origin}/my-works`);
  assert.equal(res.status, 401);
});

void far; void twoEvents;
server.close();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed${failures.length ? `: ${failures.join(' | ')}` : ''}`);
process.exit(failures.length ? 1 : 0);
