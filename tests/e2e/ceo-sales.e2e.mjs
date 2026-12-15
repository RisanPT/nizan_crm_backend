// End-to-end check of the CEO's sales dashboard (GET /api/ceo/sales, GET /api/ceo/sales/reports): new leads today vs yesterday,
// the first-reply median, who is waiting for a first contact, the open alerts, leads this week by place, the funnel, this week's
// sales vs the same days last week; event days booked per month, the team, leads by source, days from lead to event, sales by
// region; the filters (place, source, salesperson, event type, priority), the Overview's period and the filter options; who may
// read it — and that no client's name or phone reaches it.
//
// Against a THROWAWAY local MongoDB (127.0.0.1:27099; refuses anything else, drops its database first):
//   mongod --dbpath <tmp> --port 27099 --bind_ip 127.0.0.1
//   node tests/e2e/ceo-sales.e2e.mjs
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'META_APP_SECRET', 'META_ACCESS_TOKEN']) {
  process.env[k] = '';
}
await mongoose.connect('mongodb://127.0.0.1:27099/ceo_sales_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
assert.equal(mongoose.connection.name, 'ceo_sales_e2e', 'SAFETY: not our own database');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) if (f.endsWith('.js')) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const Lead = await imp('models/Lead.js');
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
const { addDays, istWeekStart, todayIst } = await import(new URL('utils/istDate.js', root));
const { monthAfter } = await import(new URL('utils/ceoSales.js', root));
await import(new URL('utils/asyncErrors.js', root));

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/ceo', await imp('routes/ceoRoutes.js'));
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;
const call = async (method, path, who) => {
  const res = await fetch(`${base}${path}`, { method, headers: who ? { authorization: `Bearer ${who.token}` } : {} });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
};

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✔ ${name}`); } catch (e) { failures.push(name); console.log(`  ✖ ${name}\n      ${String(e.message).split('\n').slice(0, 8).join('\n      ')}`); }
};
let n = 0;
const login = async (name, role) => {
  n += 1;
  const user = await User.create({ name, email: `u${n}@e2e.test`, password: 'secret123', role });
  return { user, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const admin = await login('Admin', 'admin');
const ceo = await login('Chief', 'ceo');
const ed = await login('Director', 'executive_director');
const sana = await login('Sana Sales', 'sales');
const artist = await login('Anu Artist', 'artist');

const today = todayIst();
const yesterday = addDays(today, -1);
const weekFrom = istWeekStart(today);
const at = (day, hhmm = '11:00') => new Date(`${day}T${hhmm}:00+05:30`);
const now = new Date();
let phone = 9000000000;
const lead = (o) => Lead.create({ name: `Client ${phone}`, phone: String((phone += 1)), ...o });

// ── leads ──
// today: 3 typed in by staff (Kochi ×2, Kozhikode) — one booked, one qualified, one new
await lead({ createdAt: at(today, '09:30'), district: 'Kochi', status: 'Converted', assignedTo: sana.user._id, source: 'Instagram' });
await lead({ createdAt: at(today, '09:40'), district: 'kochi', status: 'Qualified', assignedTo: sana.user._id, source: 'WhatsApp (Organic)' });
await lead({ createdAt: at(today, '09:50'), district: 'Kozhikode', status: 'New', source: 'Instagram', enquiryDate: at(addDays(today, 45)) });
// yesterday: 2 that came in on their own (website), answered in 6 and 20 working minutes
await lead({ createdAt: at(yesterday, '10:00'), origin: 'website', status: 'Contacted', firstContactAt: at(yesterday, '10:06'), source: 'Website', district: 'Thrissur', assignedTo: sana.user._id });
await lead({ createdAt: at(yesterday, '11:00'), origin: 'website', status: 'Contacted', firstContactAt: at(yesterday, '11:20'), source: 'Website', district: 'Thrissur' });
// waiting for a first contact: came in 2 hours ago from a form, the wedding in 79 days — a client name and phone that must not leak
const waiting = await Lead.create({ name: 'Rahma Secret', phone: '9876500001', createdAt: new Date(now.getTime() - 2 * 3600 * 1000), origin: 'meta_lead_ads', status: 'New', source: 'Meta Ads', district: 'Malappuram', priority: 'Hot', enquiryDate: at(addDays(today, 79)), assignedTo: sana.user._id });
// alerts: a follow-up past its time, one in the future, a lost waiting for approval
await lead({ createdAt: at(addDays(today, -20)), status: 'Follow-up', followUpDate: new Date(now.getTime() - 3600 * 1000) });
await lead({ createdAt: at(addDays(today, -20)), status: 'Follow-up', followUpDate: new Date(now.getTime() + 24 * 3600 * 1000) });
await lead({ createdAt: at(addDays(today, -20)), status: 'Pending Lost Approval' });

// ── bookings (raw: only the fields the dashboard reads) ──
const bk = (o) => ({ status: 'confirmed', totalPrice: 0, advanceAmount: 0, createdBy: admin.user._id, selectedDates: [], ...o });
const m0 = monthAfter(today, 0);
const m1 = monthAfter(today, 1);
const m7 = monthAfter(today, 7);
await mongoose.connection.collection('bookings').insertMany([
  // made this week
  bk({ createdAt: now, totalPrice: 30000, advanceAmount: 5000, region: 'Kozhikode', selectedDates: [`${m0}-28`, `${m1}-02`] }),
  bk({ createdAt: now, totalPrice: 45000, advanceAmount: 7000, region: '', district: 'Kochi', selectedDates: [`${m1}-10`] }),
  bk({ createdAt: now, totalPrice: 99999, status: 'cancelled', region: 'Kozhikode', selectedDates: [`${m1}-11`] }), // not a sale
  // made the same weekday last week
  bk({ createdAt: at(addDays(today, -7), '10:00'), totalPrice: 20000, advanceAmount: 5000, region: 'Kochi', selectedDates: [`${m7}-01`] }), // beyond the 7 months
  // an event day on the package only
  bk({ createdAt: at(addDays(today, -40)), totalPrice: 10000, region: 'Kochi', bookingItems: [{ selectedDates: [`${m1}-15`] }] }),
]);

console.log('CEO sales dashboard');

await check('who may read it: the CEO, the Executive Director, admin — not sales, not an artist, not without a login', async () => {
  for (const who of [ceo, ed, admin]) assert.equal((await call('GET', '/ceo/sales', who)).status, 200, who.user.role);
  for (const who of [sana, artist]) assert.equal((await call('GET', '/ceo/sales', who)).status, 403, who.user.role);
  assert.equal((await call('GET', '/ceo/sales')).status, 401);
  assert.equal((await call('GET', '/ceo/sales/reports', sana)).status, 403);
});

const ov = (await call('GET', '/ceo/sales', ceo)).body;

await check('new leads today vs yesterday (a lead\'s day = leadDate, else createdAt — IST)', async () => {
  assert.equal(ov.today, today);
  assert.equal(ov.kpis.newToday, 3 + (todayIst() === today && (now.getTime() - 2 * 3600 * 1000) >= at(today, '00:00').getTime() ? 1 : 0), 'the 3 typed in + the form lead when it came in today');
  assert.equal(ov.kpis.newYesterday, 2 + ((now.getTime() - 2 * 3600 * 1000) < at(today, '00:00').getTime() ? 1 : 0));
});

await check('first reply: the median of the last 7 days\' form leads (working minutes), against the target', async () => {
  assert.equal(ov.kpis.reply.contacted, 2);
  assert.equal(ov.kpis.reply.medianMinutes, 13, '6 and 20');
  assert.equal(ov.kpis.reply.targetMinutes, 15);
  assert.equal(ov.kpis.reply.withinPct, 50);
});

await check('waiting for a first contact: the form lead — where, when, how hot, who has it; no name, no phone', async () => {
  assert.equal(ov.kpis.waiting.count, 1);
  assert.equal(ov.waiting.length, 1);
  const w = ov.waiting[0];
  assert.equal(w.id, String(waiting._id));
  assert.equal(w.place, 'Malappuram');
  assert.equal(w.eventInDays, 79);
  assert.equal(w.priority, 'Hot');
  assert.equal(w.source, 'Meta Ad', 'one of the four sources (the lead itself still says Meta Ads)');
  assert.equal(w.assignee, 'Sana Sales');
  assert.ok(Number.isFinite(w.waitingMinutes));
  const text = JSON.stringify(ov);
  assert.ok(!text.includes('Rahma Secret') && !text.includes('9876500001'), 'no client name or phone');
});

await check('open alerts: the follow-up past its time and the lost waiting for approval (not the one due tomorrow)', async () => {
  assert.deepEqual(ov.kpis.alerts, { total: 2, overdueFollowUps: 1, lostApprovals: 1 });
});

await check('this week by place and the funnel (Monday to today)', async () => {
  const kochi = ov.byPlace.find((r) => r.name === 'Kochi');
  assert.equal(kochi.count, 2, 'Kochi and kochi are one place');
  assert.equal(ov.byPlace.find((r) => r.name === 'Kozhikode').count, 1);
  const stage = (k) => ov.funnel.stages.find((s) => s.key === k).count;
  assert.ok(stage('leads') >= 3);
  assert.equal(stage('booked'), 1);
  assert.ok(stage('qualified') >= 2);
  assert.ok(stage('leads') >= stage('contacted') && stage('contacted') >= stage('qualified') && stage('qualified') >= stage('booked'));
  if (weekFrom <= yesterday) assert.equal(ov.byPlace.find((r) => r.name === 'Thrissur')?.count, 2, 'yesterday is this week too');
});

await check('this week\'s sales against the same days last week: sales only, order value, advance', async () => {
  assert.deepEqual(ov.sales.week, { bookings: 2, value: 75000, advance: 12000 });
  assert.deepEqual(ov.sales.lastWeek, { bookings: 1, value: 20000, advance: 5000 });
});

await check('reports: the last six months by default; leads by source, the team, days from lead to event', async () => {
  const r = await call('GET', '/ceo/sales/reports', ceo);
  assert.equal(r.status, 200);
  assert.equal(r.body.from, `${monthAfter(today, -5)}-01`);
  assert.equal(r.body.to, today);
  assert.ok(r.body.totals.leads >= 9);
  assert.equal(r.body.bySource.find((s) => s.name === 'Profile Awareness').count, 2, 'the two website leads');
  const sanaRow = r.body.team.find((t) => t.name === 'Sana Sales');
  assert.equal(sanaRow.booked, 1);
  assert.equal(sanaRow.medianReplyMinutes, 6, 'her one answered form lead');
  const lt = r.body.leadTime;
  assert.equal(lt.buckets.find((b) => b.label === '30 to 59').count, 1, 'the Kozhikode lead, 45 days ahead');
  assert.equal(lt.buckets.find((b) => b.label === '60 to 89').count, 1, 'the form lead, 79 days ahead');
  assert.ok(!JSON.stringify(r.body).includes('Rahma Secret'));
});

await check('reports: event days booked this month and the next six (package days too; cancelled and later months left out)', async () => {
  const r = (await call('GET', '/ceo/sales/reports', ceo)).body;
  assert.equal(r.eventDays.length, 7);
  assert.equal(r.eventDays[0].month, m0);
  const of = (m) => r.eventDays.find((x) => x.month === m).count;
  assert.equal(of(m0), 1);
  assert.equal(of(m1), 3, 'the 2nd, the 10th, and a package\'s 15th — not the cancelled 11th');
  assert.equal(r.eventDays.reduce((s, x) => s + x.count, 0), 4);
});

await check('reports: sales by region over the window (made in it), and a window that is asked for', async () => {
  const r = (await call('GET', '/ceo/sales/reports', ceo)).body;
  assert.deepEqual(r.byRegion.find((x) => x.name === 'Kochi'), { name: 'Kochi', count: 3, value: 75000 });
  assert.deepEqual(r.byRegion.find((x) => x.name === 'Kozhikode'), { name: 'Kozhikode', count: 1, value: 30000 });
  const week = (await call('GET', `/ceo/sales/reports?from=${today}&to=${today}`, ceo)).body;
  assert.equal(week.from, today);
  assert.equal(week.totals.bookings, 2);
});

await check('reports: a backwards or too-long window is refused with a reason', async () => {
  const back = await call('GET', `/ceo/sales/reports?from=${today}&to=${yesterday}`, ceo);
  assert.equal(back.status, 400);
  assert.match(back.body.message, /after the end/);
  const long = await call('GET', `/ceo/sales/reports?from=${addDays(today, -500)}&to=${today}`, ceo);
  assert.equal(long.status, 400);
});

// ── filters, the period, the filter options ──
const q = async (query, who = ceo) => (await call('GET', `/ceo/sales${query}`, who));

await check('filters: none → not "filtered"; one place narrows the leads, the waiting list and the sales (Kochi and kochi are one)', async () => {
  assert.equal(ov.filtered, false);
  const r = await q('?place=Kochi');
  assert.equal(r.status, 200);
  assert.equal(r.body.filtered, true);
  assert.equal(r.body.kpis.newToday, 2);
  assert.deepEqual(r.body.byPlace.map((x) => x.name), ['Kochi']);
  assert.equal(r.body.kpis.waiting.count, 0, 'the waiting lead is in Malappuram');
  assert.deepEqual(r.body.sales.week, { bookings: 1, value: 45000, advance: 7000 }, 'the booking with district Kochi');
  assert.deepEqual(r.body.sales.lastWeek, { bookings: 1, value: 20000, advance: 5000 });
  const two = (await q('?place=kochi,Kozhikode')).body;
  assert.equal(two.kpis.newToday, 3, 'a comma list = either place');
  const brackets = (await q(`?${encodeURIComponent('place[]')}=Kochi&${encodeURIComponent('place[]')}=Kozhikode`)).body;
  assert.equal(brackets.kpis.newToday, 3, 'place[]=…&place[]=… (what the app sends) = either place');
});

// a booking made from a lead and credited to Sana: its lead's source / place answer for it
const converted = await Lead.findOne({ status: 'Converted' });
await mongoose.connection.collection('bookings').insertOne(
  bk({ createdAt: now, totalPrice: 50000, advanceAmount: 8000, region: 'Kozhikode', leadId: converted._id, salesPersonId: sana.user._id, selectedDates: [`${m1}-20`] }),
);

await check('filters: a salesperson — the leads they have, the bookings credited to them; "__none__" = nobody', async () => {
  const s = (await q(`?salesperson=${sana.user._id}`)).body;
  assert.deepEqual(s.sales.week, { bookings: 1, value: 50000, advance: 8000 });
  assert.equal(s.kpis.waiting.count, 1, 'the form lead is hers');
  const none = (await q('?salesperson=__none__')).body;
  assert.equal(none.sales.week.bookings, 2, 'the two bookings with no one credited and no lead');
  assert.equal(none.kpis.waiting.count, 0);
});

const opts = await call('GET', '/ceo/sales/options', ceo);

await check('filter options: places, sources, salespeople (and Unassigned), event types, priorities — no client names', async () => {
  assert.equal(opts.status, 200);
  const o = opts.body;
  for (const p of ['Kochi', 'Kozhikode', 'Thrissur', 'Malappuram']) assert.ok(o.places.includes(p), p);
  assert.equal(o.places.filter((p) => p.toLowerCase() === 'kochi').length, 1, 'Kochi once');
  assert.ok(o.sources.some((s) => /instagram/i.test(s)));
  assert.deepEqual(o.sources, ['Instagram', 'WhatsApp', 'Profile Awareness', 'Meta Ad'], 'the four sources only (2026-12-08)');
  assert.deepEqual(o.salespeople.find((x) => x.id === String(sana.user._id)), { id: String(sana.user._id), name: 'Sana Sales' });
  assert.deepEqual(o.salespeople.at(-1), { id: '__none__', name: 'Unassigned' });
  assert.ok(o.priorities.includes('Hot'));
  assert.ok(!JSON.stringify(o).includes('Rahma Secret') && !JSON.stringify(o).includes('Client 9'));
  for (const who of [sana, artist]) assert.equal((await call('GET', '/ceo/sales/options', who)).status, 403);
  assert.equal((await call('GET', '/ceo/sales/options')).status, 401);
});

await check('filters: a source is the lead\'s — a booking made without a lead passes none; priority too', async () => {
  const ig = opts.body.sources.find((s) => /instagram/i.test(s));
  const r = (await q(`?source=${encodeURIComponent(ig)}`)).body;
  assert.equal(r.kpis.newToday, 2, 'the two Instagram leads of today');
  assert.deepEqual(r.sales.week, { bookings: 1, value: 50000, advance: 8000 }, 'only the booking made from an Instagram lead');
  assert.equal(r.sales.lastWeek.bookings, 0);
  const hot = (await q('?priority=Hot')).body;
  assert.equal(hot.kpis.waiting.count, 1);
  assert.equal(hot.sales.week.bookings, 0);
});

await check('reports take the same filters', async () => {
  const r = (await call('GET', '/ceo/sales/reports?place=Thrissur', ceo)).body;
  assert.equal(r.filtered, true);
  assert.equal(r.totals.leads, 2);
  assert.equal(r.bySource.find((s) => s.name === 'Profile Awareness').count, 2);
  const s = (await call('GET', `/ceo/sales/reports?salesperson=${sana.user._id}`, ceo)).body;
  assert.equal(s.totals.bookings, 1);
  assert.deepEqual(s.byRegion.map((x) => x.name), ['Kozhikode']);
});

await check('the period: today against yesterday, this month against the same days last month, your own dates', async () => {
  const t = (await q('?period=today')).body;
  assert.deepEqual([t.period.key, t.period.from, t.period.to, t.period.prevFrom, t.period.prevTo], ['today', today, today, yesterday, yesterday]);
  assert.equal(t.sales.week.bookings, 3, 'the three made today');
  assert.equal(t.sales.lastWeek.bookings, 0);
  const m = (await q('?period=month')).body;
  assert.equal(m.period.from, `${m0}-01`);
  assert.equal(m.period.prevFrom, `${monthAfter(today, -1)}-01`);
  assert.equal(m.period.label, 'This month');
  const c = (await q(`?period=custom&from=${yesterday}&to=${today}`)).body;
  assert.deepEqual([c.period.from, c.period.to, c.period.prevFrom, c.period.prevTo], [yesterday, today, addDays(today, -3), addDays(today, -2)]);
  assert.equal(ov.period.key, 'week');
  assert.equal(ov.period.from, weekFrom);
});

await check('the Overview (2026-12-08 mockup): leads today, the month so far against the same days before, conversions, revenue, its weeks, the four sources', async () => {
  const r = await q('/summary');
  assert.equal(r.status, 200);
  const s = r.body;
  assert.deepEqual([s.period.key, s.period.from, s.period.to], ['month', `${m0}-01`, today], 'this month so far by default');
  assert.equal(s.kpis.leadsToday, ov.kpis.newToday, 'the same count as Lead Analytics');
  assert.ok(s.kpis.conversions >= 1, 'the Kochi lead booked today');
  assert.deepEqual(s.sources.map((x) => x.label), ['Instagram', 'WhatsApp', 'Profile Awareness', 'Meta Ad']);
  assert.equal(s.sources.reduce((a, x) => a + x.count, 0), s.kpis.leads, 'every lead in one of the four');
  assert.equal(s.buckets[0].label, 'Week 1');
  assert.equal(s.buckets[0].from, `${m0}-01`);
  assert.ok(s.buckets.length >= 4 && s.buckets.length <= 5, 'weeks 1–7 … 29–end');
  assert.equal(s.buckets.filter((b) => !b.future).reduce((a, b) => a + b.leads, 0), s.kpis.leads, 'the weeks add up to the month so far');
  assert.ok(s.buckets.every((b) => (b.from > today) === Boolean(b.future)), 'weeks after today are marked to come');
  // revenue = bookings made, as the period's sales on the other tabs
  const m = (await q('?period=month')).body;
  assert.equal(s.kpis.revenue, m.sales.week.value);
  const t = (await q('?period=today')).body;
  assert.equal(s.revenue.today, t.sales.week.value);
  assert.ok(Array.isArray(s.insights) && s.insights.every((i) => ['good', 'bad', 'info'].includes(i.tone) && i.text));
  assert.ok(!JSON.stringify(s).includes('Rahma Secret'), 'no client name');
  // last month: the whole month before, against the one before it
  const lm = (await q('/summary?period=last_month')).body;
  assert.equal(lm.period.from, `${monthAfter(today, -1)}-01`);
  assert.ok(lm.period.to < `${m0}-01`);
  // a filter narrows it; who may open it
  const ig = (await q('/summary?source=Instagram')).body;
  assert.equal(ig.filtered, true);
  assert.equal(ig.kpis.leadsToday, 2, 'the two Instagram leads of today');
  assert.deepEqual(ig.sources.filter((x) => x.count > 0).map((x) => x.label), ['Instagram']);
  for (const who of [sana, artist]) assert.equal((await q('/summary', who)).status, 403);
  assert.equal((await call('GET', '/ceo/sales/summary')).status, 401);
  assert.equal((await q('/summary', ed)).status, 200, 'the Executive Director too');
});

await check('a period that makes no sense is refused with a reason', async () => {
  for (const bad of ['?period=custom', `?period=custom&from=${today}&to=${yesterday}`, `?period=custom&from=${today}&to=${addDays(today, 1)}`, '?period=decade']) {
    const r = await q(bad);
    assert.equal(r.status, 400, bad);
    assert.ok(r.body.message, bad);
  }
});

server.close();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
