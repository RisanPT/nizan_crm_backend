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
