// End-to-end check of the CRM's MONTHLY FORM (/api/crm-report/month, 2027-01-01): the same register rows as the weeks, the weeks' reasons
// beside the month's, how much each week still lacks, always open, and the PDF / Excel.
// December 2026 throughout: its first and last weeks are shared with November and January.
// Against a THROWAWAY local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything else, and drops its database):
//
//   node tests/e2e/crm-month-report.e2e.mjs
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
// nothing leaves this machine: every outbound service's key is blanked before the code under test loads the real .env
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN']) {
  process.env[k] = '';
}
await mongoose.connect('mongodb://127.0.0.1:27099/crm_month_report_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const mod = (p) => import(new URL(p, root));
const User = await imp('models/User.js');
const Booking = await imp('models/Booking.js');
const Review = await imp('models/Review.js');
const CrmRegisterRow = await imp('models/CrmRegisterRow.js');
const CrmMonthNote = await imp('models/CrmMonthNote.js');
const { istDayKey } = await mod('utils/istDate.js');
await CrmRegisterRow.init();

const app = express();
app.use(express.json());
app.use('/api/crm-report', await imp('routes/crmReportRoutes.js'));
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api/crm-report`;

const api = async (method, path, token, body) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};
const download = async (path, token) => {
  const res = await fetch(`${base}${path}`, { headers: { authorization: `Bearer ${token}` } });
  return { status: res.status, type: res.headers.get('content-type') ?? '', name: res.headers.get('content-disposition') ?? '', bytes: Buffer.from(await res.arrayBuffer()) };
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
const ok = (r, what) => assert.ok(r.status >= 200 && r.status < 300, `${what}: ${r.status} ${JSON.stringify(r.body)}`);

// ── people and records ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const mkUser = async (key, role, extra = {}) => {
  const user = await User.create({ name: key, email: `${key.toLowerCase()}@e2e.test`, password: 'secret123', role, ...extra });
  return { user, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const head = await mkUser('Meera', 'crm_manager');
const asha = await mkUser('Asha', 'crm');
const hr = await mkUser('Hana', 'hr');
const artist = await mkUser('Kavya', 'artist');

const M = '2026-12';
const at = (d) => new Date(`${d}T12:00:00+05:30`);
const add = async (key, cells, reason = 'Called on the office phone') => {
  const r = await api('POST', `/registers/${key}`, asha.token, { cells, reason });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.row;
};
const month = async (token = asha.token, m = M) => (await api('GET', `/month?month=${m}`, token)).body;
const client = (date, name, type = 'Follow-up') => add('support', { date, client: name, type, status: 'Closed' });

// Gopika came in two different weeks; Hiba in the last days of December, Zoya in the first of January (the same week)
await client('2026-12-08', 'Gopika', 'New enquiry');
await client('2026-12-15', 'Gopika');
await client('2026-12-30', 'Hiba');
await client('2027-01-02', 'Zoya');
const liya = await add('verification', { client: 'Liya', sentOn: '2026-12-29', filled: false }, '');

console.log('Who may see it');
await check('the CRM team and management read it; an artist and HR do not; the month must be a month', async () => {
  assert.equal((await api('GET', `/month?month=${M}`, artist.token)).status, 403);
  assert.equal((await api('GET', `/month?month=${M}`, hr.token)).status, 403);
  assert.equal((await api('GET', '/month?month=2026-13', asha.token)).status, 400);
  assert.equal((await api('PUT', '/month', asha.token, { notes: {} })).status, 400, 'nothing is saved without its month');
  const now = await api('GET', '/month', asha.token);
  ok(now, 'this month');
  assert.equal(now.body.period.month, istDayKey(new Date()).slice(0, 7));
  for (const what of ['submit', 'approve', 'reopen']) assert.equal((await api('POST', `/month/${what}`, head.token, { month: M })).status, 404, what);
});

console.log('The counts');
await check('the month counts the same rows as its weeks: a client of two weeks once, and a shared week is split between its months', async () => {
  const v = await month();
  assert.deepEqual([v.kind, v.period.label, v.canEdit, v.saved], ['month', 'December 2026', true, null]);
  assert.deepEqual([v.effective.newClients, v.effective.followUpClients, v.effective.clientsTotal], [1, 1, 2], 'Gopika once, Hiba; Zoya is January\'s');
  assert.deepEqual(v.sources.clientsTotal, { erp: 0, hand: 2 });
  const byWeek = [];
  for (const w of ['2026-12-07', '2026-12-14', '2026-12-28']) byWeek.push((await api('GET', `/week?week=${w}`, asha.token)).body.effective.clientsTotal);
  assert.deepEqual(byWeek, [1, 1, 2], 'the weeks add up to more');
  assert.equal((await month(asha.token, '2027-01')).effective.clientsTotal, 1, 'Zoya');
  // Liya's form has no reason yet
  assert.deepEqual(v.weeks.map((w) => [w.monday, w.full, w.toFill]), [
    ['2026-11-30', false, 0],
    ['2026-12-07', true, 0],
    ['2026-12-14', true, 0],
    ['2026-12-21', true, 0],
    ['2026-12-28', false, 1],
  ]);
  const d = (await api('GET', `/dashboard?period=month&month=${M}`, head.token)).body;
  assert.equal(d.figures.clients.total, v.effective.clientsTotal, 'the report shows the same number');
});

console.log('Reasons and remarks');
await check('a month that had only its remark keeps it; the remark is one, on the report and on the form; the weeks\' reasons stand beside', async () => {
  // as it was saved before the form existed: no status, nothing typed
  await CrmMonthNote.collection.insertOne({ month: M, remark: 'Season started early.', createdAt: new Date(), updatedAt: new Date() });
  let v = await month();
  assert.equal(v.typed.notes.remarks, 'Season started early.');
  ok(await api('PUT', '/week', asha.token, { week: '2026-12-07', notes: { complaintDetails: 'Shade changed after the trial', remarks: 'A calm week' } }), 'week notes');
  const s = await api('PUT', '/month', asha.token, { month: M, notes: { complaintDetails: 'One complaint, closed', remarks: 'Best December so far.' }, mainPendingReason: 'Travelling', overrides: { newClients: 99 } });
  ok(s, 'save');
  v = s.body;
  assert.deepEqual([v.typed.notes.complaintDetails, v.typed.notes.remarks, v.typed.mainPendingReason, v.saved.name], ['One complaint, closed', 'Best December so far.', 'Travelling', 'Asha']);
  assert.equal(v.effective.newClients, 1, 'a count is never typed');
  assert.deepEqual(v.weekNotes.complaintDetails, [{ week: '2026-12-07', label: 'Week 50 (7 Dec – 13 Dec)', text: 'Shade changed after the trial' }]);
  assert.equal(v.weekNotes.remarks.length, 1);
  const d = (await api('GET', `/dashboard?period=month&month=${M}`, head.token)).body;
  assert.equal(d.monthRemark, 'Best December so far.');
  ok(await api('PUT', '/month-note', asha.token, { month: M, remark: 'Best December so far!' }), 'from the report');
  v = await month();
  assert.deepEqual([v.typed.notes.remarks, v.typed.notes.complaintDetails], ['Best December so far!', 'One complaint, closed'], 'the rest stays');
  assert.equal((await api('PUT', '/month', asha.token, { month: M, notes: { remarks: 'x'.repeat(4001) } })).status, 400);
  assert.equal((await api('PUT', '/month', artist.token, { month: M, notes: {} })).status, 403);
});

console.log('Always open');
await check('a reason in the month\'s form or in the week\'s is enough; what is added later counts at once in the week, the month and the report', async () => {
  const last = async () => (await month()).weeks.at(-1).toFill;
  ok(await api('PUT', '/month', asha.token, { month: M, notes: { formsPendingReason: 'Liya is abroad' } }), 'the month\'s own reason');
  assert.equal(await last(), 0);
  ok(await api('PUT', '/month', asha.token, { month: M, notes: { formsPendingReason: '' } }), 'taken out');
  assert.equal(await last(), 1);
  ok(await api('PUT', '/week', asha.token, { week: '2026-12-28', notes: { formsPendingReason: 'Liya is abroad' } }), 'the week\'s');
  assert.equal(await last(), 0);
  assert.equal(await CrmMonthNote.countDocuments({ month: M }), 1, 'still one record for the month');
  const reviews = async () => [
    (await api('GET', '/week?week=2026-12-07', asha.token)).body.effective.reviewsReceived,
    (await month()).effective.reviewsReceived,
    (await api('GET', `/dashboard?period=month&month=${M}`, head.token)).body.figures.reviews.count,
  ];
  assert.deepEqual(await reviews(), [0, 0, 0]);
  await Review.collection.insertOne({ token: 'tok-9', booking: new mongoose.Types.ObjectId(), brideName: 'Late Bride', status: 'submitted', overall: 5, submittedAt: at('2026-12-10'), createdAt: new Date(), updatedAt: new Date() });
  assert.deepEqual(await reviews(), [1, 1, 1]);
  ok(await api('PUT', `/registers/verification/rows/${liya.id}`, asha.token, { cells: { filled: true, filledOn: '2026-12-31' } }), 'her form came back');
  assert.equal((await month()).effective.formsFilled, 1);
  ok(await api('PUT', '/month-note', head.token, { month: M, remark: 'Best December so far!!' }), 'the remark, months later');
  assert.equal((await month()).saved.name, 'Meera');
});

console.log('Files');
await check('"CRM_Monthly_Report_Dec_2026": the PDF opens with the month\'s dashboard; Excel has the form, its weeks and who saved it last', async () => {
  const pdf = await download(`/month/export?month=${M}&format=pdf`, asha.token);
  assert.equal(pdf.status, 200, pdf.bytes.toString().slice(0, 200));
  assert.match(pdf.name, /CRM_Monthly_Report_Dec_2026\.pdf/);
  const wide = [...pdf.bytes.toString('latin1').matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)].map((m) => Number(m[1]) > Number(m[2]));
  assert.deepEqual(wide.slice(0, 4), [true, true, true, false]);
  const xlsx = await download(`/month/export?month=${M}&format=xlsx`, head.token);
  assert.match(xlsx.name, /CRM_Monthly_Report_Dec_2026\.xlsx/);
  const { default: XLSX } = await import('xlsx');
  const wb = XLSX.read(xlsx.bytes, { type: 'buffer' });
  assert.equal(wb.SheetNames[0], 'Monthly form');
  const rows = XLSX.utils.sheet_to_json(wb.Sheets['Monthly form'], { header: 1 });
  assert.deepEqual(rows.find((r) => r[1] === 'New clients').slice(2, 5), [1, 0, 1]);
  assert.ok(rows.some((r) => r[0] === 'Last saved by' && r[1] === 'Meera'));
  assert.ok(rows.some((r) => r[0] === 'Weeks of the month' && r[1] === 'Week 49 (30 Nov – 6 Dec)'));
  assert.ok(rows.some((r) => r[1] === 'Complaint details and action taken · Week 50 (7 Dec – 13 Dec)' && r[2] === 'Shade changed after the trial'));
  assert.ok(rows.some((r) => r[1] === 'Complaint details and action taken · the month' && r[2] === 'One complaint, closed'));
  assert.equal((await download(`/month/export?month=${M}&format=doc`, head.token)).status, 400);
  assert.equal((await download('/month/export?format=pdf', head.token)).status, 400);
  assert.equal((await download(`/month/export?month=${M}&format=pdf`, artist.token)).status, 403);
  // the month's ordinary report
  assert.equal((await download(`/export?period=month&month=${M}&format=pdf`, head.token)).status, 200);
});

server.close();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log(`  ✖ ${f}`);
  process.exit(1);
}
