// End-to-end check of the CRM report's rules found wanting in the audit of 2027-01-01 (/api/crm-report): new and follow-up clients, postponed
// works, nothing counted twice, two people in one form, everything can be put right later and counts at once, and the files with long texts
// and Malayalam. The report's everyday flow is crm-report.e2e.mjs.
// Against a THROWAWAY local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything else, and drops its database):
//
//   node tests/e2e/crm-report-rules.e2e.mjs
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
await mongoose.connect('mongodb://127.0.0.1:27099/crm_report_rules_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const mod = (p) => import(new URL(p, root));
const User = await imp('models/User.js');
const Employee = await imp('models/Employee.js');
const Booking = await imp('models/Booking.js');
const Review = await imp('models/Review.js');
const CrmBookingCare = await imp('models/CrmBookingCare.js');
const Conversation = await imp('models/Conversation.js');
const Message = await imp('models/Message.js');
const CrmRegisterRow = await imp('models/CrmRegisterRow.js');
const CrmWeekReport = await imp('models/CrmWeekReport.js');
const { addDays, istDayKey, istWeekStart } = await mod('utils/istDate.js');
const { isoWeekOf } = await mod('utils/crmReportFigures.js');
await CrmRegisterRow.init();

const app = express();
app.use(express.json());
app.use('/api/crm-report', await imp('routes/crmReportRoutes.js'));
app.use('/api/bookings', await imp('routes/bookingRoutes.js'));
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

// ── people and records ─────────────────────────────────────────────────────────
const mkUser = async (key, role) => {
  const user = await User.create({ name: key, email: `${key.toLowerCase()}@rules.test`, password: 'secret123', role });
  return { user, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const head = await mkUser('Meera', 'crm_manager');
const asha = await mkUser('Asha', 'crm');
const binu = await mkUser('Binu', 'crm');
const admin = await mkUser('Boss', 'admin');

const today = istDayKey(new Date());
const thisMon = istWeekStart(today);
// two whole weeks that are over
const W1 = addDays(thisMon, -14);
const W2 = addDays(thisMon, -7);
const d1 = (n) => addDays(W1, n);
const d2 = (n) => addDays(W2, n);
const at = (d, t = '12:00') => new Date(`${d}T${t}:00+05:30`);
const wk = (d) => `period=week&week=${d}`;

const kavya = await Employee.create({ name: 'Kavya', artistRole: 'artist', status: 'active' });
const rani = await Employee.create({ name: 'Rani Outside', artistRole: 'artist', isAssociate: true, status: 'active' });
const devi = await Employee.create({ name: 'Devi Outside', artistRole: 'artist', isAssociate: true, status: 'active' });
let no = 0;
const raw = async (fields) => {
  const first = fields.selectedDates?.[0] ?? W1;
  no += 1;
  const r = await Booking.collection.insertOne({
    bookingNumber: `R-${no}`, service: 'Bridal', totalPrice: 1, status: 'confirmed', company: 'team_n', serviceStart: at(first), serviceEnd: at(first), bookingDate: at(first),
    createdAt: at(addDays(W1, -60)), updatedAt: new Date(), ...fields,
  });
  return String(r.insertedId);
};
const week = async (d, who = asha) => {
  const r = await api('GET', `/week?week=${d}`, who.token);
  ok(r, `week ${d}`);
  return r.body;
};
const rowsOf = async (key, d, who = asha) => {
  const r = await api('GET', `/registers/${key}?${wk(d)}&limit=200`, who.token);
  ok(r, `${key} ${d}`);
  return r.body.rows;
};
const report = async (q) => {
  const r = await api('GET', `/dashboard?${q}`, asha.token);
  ok(r, `report ${q}`);
  return r.body;
};
const note = (key, refId, cells, who = asha) => api('PUT', `/registers/${key}/notes`, who.token, { refId, cells });
const add = (key, cells, who = asha) => api('POST', `/registers/${key}`, who.token, { cells, reason: 'Told on the phone' });

// ── new clients ────────────────────────────────────────────────────────────────
console.log('New and follow-up clients');
await check('a client who wrote first and booked later is a new client that week; after the booking she is a follow-up — however her number was written', async () => {
  let n = 0;
  const chat = async (name, clientPhone, days) => {
    n += 1;
    const c = await Conversation.create({ clientUserId: new mongoose.Types.ObjectId(), clientName: name, clientPhone, lastMessageAt: at(days[0]) });
    for (const d of days) await Message.collection.insertOne({ conversationId: c._id, senderType: 'staff', senderId: asha.user._id, senderName: 'Asha', text: 'Hello!', createdAt: at(d, '10:00') });
  };
  await chat('New Then Booked', '9895200001', [d1(0), d2(2)]);
  await raw({ customerName: 'New Then Booked', phone: '+919895200001', selectedDates: [addDays(today, 50)], createdAt: at(d1(3)), statusHistory: [{ status: 'confirmed', from: '', at: at(d1(3)) }] });
  await chat('Booked Long Ago', '+91 98952 00002', [d1(1)]);
  await raw({ customerName: 'Booked Long Ago', phone: '09895200002', selectedDates: [addDays(today, 51)] });
  // her request waited until the next week to be confirmed: still new before that
  await chat('Request First', '9895200003', [d1(2)]);
  await raw({ customerName: 'Request First', phone: '9895200003', selectedDates: [addDays(today, 52)], createdAt: at(d1(0)), statusHistory: [{ status: 'pending', from: '', at: at(d1(0)) }, { status: 'confirmed', from: 'pending', at: at(d2(0)) }] });
  const a = (await week(W1)).effective;
  assert.deepEqual([a.newClients, a.followUpClients], [2, 1]);
  const b = (await week(W2)).effective;
  assert.deepEqual([b.newClients, b.followUpClients], [0, 1]);
});

// ── cancelled and postponed ────────────────────────────────────────────────────
console.log('Cancelled and postponed works');
let moved;
await check('a postponed work stays postponed in its week after the new date is fixed, with both dates; changed through the booking itself', async () => {
  moved = await raw({ customerName: 'Moved Bride', phone: '9895300001', email: 'moved@client.test', selectedDates: [addDays(today, 20)], createdAt: at(addDays(W1, -20)) });
  const save = async (fields) => {
    const full = await (await fetch(`${base.replace('/crm-report', '')}/bookings/${moved}`, { headers: { authorization: `Bearer ${admin.token}` } })).json();
    const r = await fetch(`${base.replace('/crm-report', '')}/bookings/${moved}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ ...full, ...fields }),
    });
    assert.equal(r.status, 200, await r.text());
  };
  await save({ status: 'postponed' });
  let row = (await rowsOf('changes', today)).find((r) => r.cells.client === 'Moved Bride');
  assert.deepEqual([row.refId, row.cells.type, row.cells.originalDate, row.cells.newDate, row.cells.changedOn], [moved, 'Postponed', addDays(today, 20), '', today]);
  ok(await note('changes', moved, { reason: 'Family function' }), 'the reason');
  await save({ status: 'confirmed', bookingDate: addDays(today, 33), selectedDates: [addDays(today, 33)] });
  const list = (await rowsOf('changes', today)).filter((r) => r.cells.client === 'Moved Bride');
  assert.deepEqual(list.map((r) => [r.cells.type, r.cells.originalDate, r.cells.newDate, r.cells.reason]), [['Postponed', addDays(today, 20), addDays(today, 33), 'Family function']]);
  assert.equal((await week(today)).effective.postponed, 1);
  // cancelled later: the postponing stays, the cancelling is a row of its own with its own note
  await save({ status: 'cancelled' });
  const both = (await rowsOf('changes', today)).filter((r) => r.cells.client === 'Moved Bride');
  assert.deepEqual(both.map((r) => r.cells.type).sort(), ['Cancelled', 'Postponed']);
  const gone = both.find((r) => r.cells.type === 'Cancelled');
  assert.equal(gone.refId, `${moved}|Cancelled|${today}`);
  ok(await note('changes', gone.refId, { reason: 'Went abroad' }), 'its own note');
  const after = (await rowsOf('changes', today)).filter((r) => r.cells.client === 'Moved Bride');
  assert.deepEqual(after.map((r) => `${r.cells.type}: ${r.cells.reason}`).sort(), ['Cancelled: Went abroad', 'Postponed: Family function']);
  assert.equal((await note('changes', `${moved}|Cancelled|2020-01-01`, { reason: 'x' })).status, 404);
});
await check('a request that was cancelled before anybody confirmed it is neither booked nor cancelled', async () => {
  const before = (await week(W2)).effective;
  await raw({ customerName: 'Only Asked', selectedDates: [d2(3)], createdAt: at(d2(1)), status: 'cancelled', cancelledAt: at(d2(2)), statusHistory: [{ status: 'pending', from: '', at: at(d2(1)) }, { status: 'cancelled', from: 'pending', at: at(d2(2)) }] });
  const v = (await week(W2)).effective;
  assert.deepEqual([v.bookedTotal, v.cancelled], [before.bookedTotal, before.cancelled]);
});
await check('a cancelled work typed by hand in one week and in the ERP in another counts once — the same on the form and on the Report', async () => {
  const typed = await add('changes', { client: 'Twice Told', originalDate: addDays(today, 15), type: 'Cancelled', changedOn: d1(6) });
  ok(typed, 'by hand first');
  assert.equal((await week(W1)).effective.cancelled, 1);
  await raw({ customerName: 'twice  told', selectedDates: [addDays(today, 15)], status: 'cancelled', cancelledAt: at(d2(1)), statusHistory: [{ status: 'cancelled', from: 'confirmed', at: at(d2(1)) }] });
  const forms = [(await week(W1)).effective.cancelled, (await week(W2)).effective.cancelled];
  assert.deepEqual(forms, [0, 1]);
  const both = await report(`period=custom&from=${W1}&to=${addDays(W2, 6)}`);
  assert.equal(both.figures.changes.cancelled, 1, 'the Report says what the two forms say');
  const again = await add('changes', { client: 'Twice Told', originalDate: addDays(today, 15), type: 'Cancelled', changedOn: d1(5) });
  assert.equal(again.status, 409);
  assert.match(again.body.message, /already in the register from the ERP/);
  ok(await api('DELETE', `/registers/changes/rows/${typed.body.row.id}`, asha.token), 'removed');
});

// ── counted twice ──────────────────────────────────────────────────────────────
console.log('Counted once');
await check('a Nizan bride who is in Bookings cannot be added by hand too; one added before is marked and not counted', async () => {
  const typed = await add('bookings', { bride: 'Nizan Bride', owner: 'Nizan', workDate: d2(1) });
  ok(typed, 'before the booking is in the ERP');
  const was = (await week(W2)).effective.completedNizan;
  await raw({ customerName: 'Nizan Bride', company: 'nizan', selectedDates: [d2(1)] });
  assert.equal((await week(W2)).effective.completedNizan, was, 'still one');
  assert.ok((await rowsOf('bookings', W2)).find((r) => r.id === typed.body.row.id).dupOf);
  assert.equal((await add('bookings', { bride: 'NIZAN BRIDE', owner: 'Nizan', workDate: d2(1) })).status, 409);
  ok(await add('bookings', { bride: 'Another Nizan Bride', owner: 'Nizan', workDate: d2(1) }), 'another bride');
});
await check('two outside artists on one bride are one work, with both names', async () => {
  const staff = [rani, devi].map((e) => ({ employeeId: e._id, artistName: e.name, roleType: 'lead' }));
  await raw({ customerName: 'Shared Bride', selectedDates: [d2(4)], assignedStaff: staff });
  const f = (await report(wk(W2))).figures.outsource;
  assert.deepEqual([f.total, f.whole, f.partial, f.byArtist.length], [1, 1, 0, 2]);
  assert.equal((await week(W2)).effective.outsourceTotal, 1);
});
await check('a one-star review added by hand is negative without a tick, and asks for the team member and the action', async () => {
  const r = await add('reviews', { date: d2(2), client: 'Unhappy', stars: 1, comment: 'Late' });
  ok(r, 'added');
  const v = await week(W2);
  assert.equal(v.effective.negativeComments, 1);
  assert.ok(v.missing.some((m) => /1 or 2 star review/.test(m) && /Unhappy/.test(m)));
  ok(await api('PUT', `/registers/reviews/rows/${r.body.row.id}`, asha.token, { cells: { member: 'Kavya', action: 'Called her' } }), 'answered');
});
await check('photos the booking says were collected count, also after a pending reason was typed', async () => {
  const id = await raw({ customerName: 'Photo Bride', selectedDates: [d2(0)], assignedStaff: [{ employeeId: kavya._id, artistName: 'Kavya', roleType: 'lead' }] });
  ok(await note('photos', id, { pendingReason: 'Travelling', received: false }), 'the reason first');
  const before = (await week(W2)).effective.photosSent;
  await CrmBookingCare.collection.insertOne({ bookingId: new mongoose.Types.ObjectId(id), photos: [{ at: new Date() }], createdAt: new Date(), updatedAt: new Date() });
  assert.equal((await week(W2)).effective.photosSent, before + 1);
});

// ── days that are not days ─────────────────────────────────────────────────────
console.log('Days');
await check('a day that is not in the calendar is refused, and so is a count on a day that has not come', async () => {
  for (const q of ['/week?week=2026-13-45', '/week?week=2026-02-31', '/dashboard?period=week&week=2026-02-30', '/dashboard?period=custom&from=2026-02-30&to=2026-03-02']) assert.equal((await api('GET', q, asha.token)).status, 400, q);
  const odd = await add('support', { date: '2026-02-31', client: 'Nobody', type: 'Follow-up' });
  assert.deepEqual([odd.status, odd.body.message], [400, 'Date: choose a date.']);
  const soon = addDays(today, 2);
  for (const cells of [{ workDate: soon }, { bookedOn: soon }, { startMsgOn: soon }]) assert.match((await add('bookings', { bride: 'Soon', owner: 'Nizan', ...cells })).body.message, /^That day has not come yet/);
  assert.match((await note('bookings', moved, { startMsgOn: soon })).body.message, /^That day has not come yet/);
  assert.match((await add('trials', { bride: 'x' })).body.message, /^Trials come from the ERP/);
  assert.match((await add('leave', { appliedBy: 'x' })).body.message, /^Leave comes from HR/);
});

// ── two people, one form ───────────────────────────────────────────────────────
console.log('Two people in one form');
const save = (who, notes, base, path = '/week', key = { week: W2 }) => api('PUT', path, who.token, { ...key, notes, ...(base ? { base: { notes: base } } : {}) });
await check('each saves her own boxes: neither wipes the other\'s', async () => {
  ok(await save(asha, { complaintDetails: 'Asha wrote this' }, { complaintDetails: '' }), 'Asha');
  ok(await save(binu, { staffWhy: 'Binu wrote this' }, { staffWhy: '' }), 'Binu, who opened the form before Asha saved');
  const n = (await week(W2)).typed.notes;
  assert.deepEqual([n.complaintDetails, n.staffWhy], ['Asha wrote this', 'Binu wrote this']);
});
await check('the same box: the second one is told who changed it, sees both texts, and nothing is lost', async () => {
  const r = await save(binu, { complaintDetails: 'Binu wrote this', remarks: 'Binu too' }, { complaintDetails: '', remarks: '' });
  assert.equal(r.status, 409);
  assert.deepEqual(r.body.conflicts, [{ key: 'complaintDetails', label: 'Complaint details and action taken', saved: 'Asha wrote this' }]);
  assert.equal(r.body.changedBy, 'Asha');
  assert.match(r.body.message, /^Asha changed “Complaint details and action taken” while you were typing\. Nothing was saved/);
  const n = (await week(W2)).typed.notes;
  assert.deepEqual([n.complaintDetails, n.remarks ?? ''], ['Asha wrote this', '']);
  ok(await save(binu, { complaintDetails: 'Asha and Binu wrote this' }, { complaintDetails: 'Asha wrote this' }), 'after looking at both');
  // typing the same words is no conflict
  ok(await save(asha, { complaintDetails: 'Asha and Binu wrote this' }, { complaintDetails: 'Asha wrote this' }), 'the same text');
});
await check('the form saves by itself while somebody types: her saves are one line of its history, and every answer says it is the newest', async () => {
  const of = async (day) => (await CrmWeekReport.findOne({ weekFrom: day }).lean()).history.map((h) => [h.byName, h.note]);
  const day = addDays(W1, -7 * 30);
  let over = '';
  let at = '';
  for (const text of ['Two', 'Two artists', 'Two artists short on Sunday']) {
    const r = await save(asha, { remarks: text }, { remarks: over }, '/week', { week: day });
    ok(r, text);
    assert.ok(r.body.saved.at > at, 'each save is later than the one before');
    [over, at] = [text, r.body.saved.at];
  }
  ok(await save(asha, { staffWhy: 'Season' }, { staffWhy: '' }, '/week', { week: day }), 'another box');
  assert.deepEqual(await of(day), [['Asha', 'Remarks · Why more staff are needed']]);
  ok(await save(binu, { leaveComment: 'Ok' }, { leaveComment: '' }, '/week', { week: day }), 'Binu');
  const last = await save(asha, { remarks: 'Solved' }, { remarks: over }, '/week', { week: day });
  assert.deepEqual([last.body.saved.name, await of(day)], ['Asha', [['Asha', 'Remarks · Why more staff are needed'], ['Binu', 'Leave reason / HR comment'], ['Asha', 'Remarks']]]);
  // the month's form, and its remark typed on the report, in the same way
  const month = { month: '2026-03' };
  for (const text of ['A', 'A fine', 'A fine month']) ok(await save(asha, { remarks: text }, undefined, '/month', month), text);
  ok(await api('PUT', '/month-note', asha.token, { ...month, remark: 'A very fine month', base: 'A fine month' }), 'from the report');
  const m = await mongoose.connection.collection('crmmonthnotes').findOne(month);
  assert.deepEqual([m.remark, m.history.map((h) => [h.byName, h.note])], ['A very fine month', [['Asha', 'Remarks']]]);
});
await check('ten people save at the same moment: every box is kept; on one box only one of them wins', async () => {
  const boxes = ['formsPendingReason', 'negativeAction', 'photosPendingDetails', 'leaveComment', 'changesReasons', 'remarks'];
  const all = await Promise.all(boxes.map((b, i) => save(i % 2 ? asha : binu, { [b]: `text ${b}` }, { [b]: '' })));
  assert.deepEqual(all.map((r) => r.status), boxes.map(() => 200));
  const n = (await week(W2)).typed.notes;
  for (const b of boxes) assert.equal(n[b], `text ${b}`);
  const race = await Promise.all(Array.from({ length: 8 }, (_, i) => save(i % 2 ? asha : binu, { remarks: `race ${i}` }, { remarks: 'text remarks' })));
  assert.equal(race.filter((r) => r.status === 200).length, 1);
  assert.equal(race.filter((r) => r.status === 409).length, 7);
  // a form nobody saved before: two first saves at once
  const fresh = await Promise.all(['remarks', 'staffWhy', 'leaveComment'].map((b) => save(asha, { [b]: 'first' }, { [b]: '' }, '/week', { week: addDays(W1, -7) })));
  assert.deepEqual(fresh.map((r) => r.status), [200, 200, 200]);
  const f = (await week(addDays(W1, -7))).typed;
  assert.deepEqual([f.notes, f.mainPendingReason], [{ remarks: 'first', staffWhy: 'first', leaveComment: 'first' }, '']);
});
await check('what the app sends — only the changed boxes or columns of a form or a row, or a row\'s reason alone — leaves the rest as it was', async () => {
  const week = addDays(W1, -7 * 20);
  const put = async (path, body) => {
    const r = await api('PUT', path, asha.token, body);
    ok(r, path);
    return r.body;
  };
  await put('/week', { notes: { staffWhy: 'Season' }, mainPendingReason: 'Other', week, base: { notes: { staffWhy: '' }, mainPendingReason: '' } });
  await put('/week', { notes: {}, mainPendingReason: '', week, base: { notes: {}, mainPendingReason: 'Other' } });
  const form = await put('/week', { notes: {}, week, base: { notes: {} } });
  assert.deepEqual([form.typed.notes.staffWhy, form.typed.mainPendingReason], ['Season', '']);
  const made = await api('POST', '/registers/support', asha.token, { cells: { date: addDays(week, 1), client: 'Partial', type: 'New enquiry' }, reason: 'Called the studio' });
  ok(made, 'the row is added');
  const path = `/registers/support/rows/${made.body.row.id}`;
  const one = (await put(path, { cells: { type: 'Follow-up' } })).row;
  assert.deepEqual([one.cells.client, one.cells.type, one.reason], ['Partial', 'Follow-up', 'Called the studio']);
  const two = (await put(path, { cells: {}, reason: 'Came to the studio' })).row;
  assert.deepEqual([two.cells.client, two.cells.type, two.reason], ['Partial', 'Follow-up', 'Came to the studio']);
  ok(await api('DELETE', path, asha.token), 'the row is removed');
});

await check('the month\'s form and the month\'s remark on the Report keep the same rule; an older app (no base) still saves', async () => {
  const M = W2.slice(0, 7);
  ok(await save(asha, { remarks: 'A fine month', staffWhy: 'More brides' }, { remarks: '', staffWhy: '' }, '/month', { month: M }), 'month');
  const stale = await api('PUT', '/month-note', binu.token, { month: M, remark: 'Binu\'s remark', base: '' });
  assert.deepEqual([stale.status, stale.body.conflicts[0].saved], [409, 'A fine month']);
  ok(await api('PUT', '/month-note', binu.token, { month: M, remark: 'Binu\'s remark', base: 'A fine month' }), 'after looking');
  ok(await api('PUT', '/month-note', binu.token, { month: M, remark: 'Typed in an older app' }), 'no base');
  const t = (await api('GET', `/month?month=${M}`, asha.token)).body.typed.notes;
  assert.deepEqual([t.remarks, t.staffWhy], ['Typed in an older app', 'More brides']);
});

// ── put right later ────────────────────────────────────────────────────────────
console.log('What becomes known later');
let request;
await check('photos, a form, the new date, management\'s answer, a starting message, the owner: filled in later, counted at once', async () => {
  const bride = await raw({ customerName: 'Album Bride', phone: '9895400001', selectedDates: [d1(2)], createdAt: at(addDays(W1, -40)), assignedStaff: [{ employeeId: kavya._id, artistName: 'Kavya', roleType: 'lead' }] });
  await raw({ customerName: 'Waiting Bride', phone: '9895400002', status: 'postponed', selectedDates: [d1(5)], createdAt: at(addDays(W1, -40)), statusHistory: [{ status: 'postponed', from: 'confirmed', at: at(d1(3)), byName: 'Asha', workDate: d1(5) }] });
  ok(await add('verification', { client: 'Form Bride', sentOn: d1(1), pendingReason: 'Awaiting reply' }), 'form');
  const staff = await add('staff', { raisedOn: d1(1), role: 'Assistant', count: 1, reason: 'December' });
  ok(staff, 'staff request');
  request = staff.body.row.id;
  const before = (await week(W1)).effective;
  const waiting = (await rowsOf('changes', W1)).find((r) => r.cells.client === 'Waiting Bride');
  const form = (await rowsOf('verification', W1)).find((r) => r.cells.client === 'Form Bride');
  ok(await note('photos', bride, { requestedOn: d1(3), received: true, receivedOn: today }), 'photos');
  ok(await api('PUT', `/registers/verification/rows/${form.id}`, asha.token, { cells: { ...form.cells, filled: true, filledOn: today }, reason: form.reason }), 'form');
  ok(await note('changes', waiting.refId, { newDate: addDays(today, 60), dateNotFixed: false }), 'new date');
  ok(await api('PUT', `/registers/staff/rows/${request}`, admin.token, { cells: { decision: 'Approved' } }), 'management answers');
  ok(await note('bookings', bride, { owner: 'Nizan', startMsgOn: d1(4) }), 'owner and message');
  const now = (await week(W1)).effective;
  assert.deepEqual(
    ['photosSent', 'formsFilled', 'postponed', 'completedNizan', 'completedTeam', 'sentNizan'].map((k) => now[k] - before[k]),
    [1, 1, 0, 1, -1, 1]
  );
  const d = await report(wk(W1));
  assert.deepEqual([d.figures.photos.received, d.figures.verification.filled], [now.photosSent, now.formsFilled], 'the report shows the same');
  ok(await api('DELETE', `/registers/verification/rows/${form.id}`, asha.token), 'a row added by mistake goes');
  assert.equal((await week(W1)).effective.formsFilled, before.formsFilled);
});
await check('a staff request management answered: the CRM can neither change nor remove it', async () => {
  const more = await api('PUT', `/registers/staff/rows/${request}`, asha.token, { cells: { count: 50 } });
  assert.equal(more.status, 409);
  assert.match(more.body.message, /^Management has already answered/);
  assert.equal((await api('DELETE', `/registers/staff/rows/${request}`, asha.token)).status, 409);
  const open = await add('staff', { raisedOn: d2(1), role: 'Driver', count: 1, reason: 'x' });
  ok(await api('PUT', `/registers/staff/rows/${open.body.row.id}`, asha.token, { cells: { count: 2 } }), 'one nobody answered yet');
  ok(await api('PUT', `/registers/staff/rows/${open.body.row.id}`, admin.token, { cells: { decision: 'Rejected' } }), 'management');
  ok(await api('PUT', `/registers/staff/rows/${open.body.row.id}`, admin.token, { cells: { count: 3 } }), 'management may still change it');
});

// ── the files ──────────────────────────────────────────────────────────────────
console.log('Files');
await check('long remarks and Malayalam: every file is made, each week\'s remark on a row of its own', async () => {
  const long = 'വധു യാത്രയിലാണ് — photos next week. '.repeat(100).trim();
  const weeks = Array.from({ length: 12 }, (_, i) => addDays(W1, -7 * (i + 2)));
  await CrmWeekReport.insertMany(weeks.map((w) => ({ weekFrom: w, weekTo: addDays(w, 6), typed: { notes: { remarks: long } } })));
  const q = `period=custom&from=${weeks.at(-1)}&to=${today}`;
  const x = await download(`/export?${q}&format=xlsx`, head.token);
  assert.equal(x.status, 200);
  const { default: XLSX } = await import('xlsx');
  const rows = XLSX.utils.sheet_to_json(XLSX.read(x.bytes).Sheets.Summary, { header: 1 });
  const from = rows.findIndex((r) => r[0] === '14. Remarks');
  assert.ok(rows.slice(from).filter((r) => r[2] === long).length >= 12);
  for (const path of [`/export?${q}&format=pdf`, `/week/export?week=${weeks[0]}&format=pdf`, `/month/export?month=${W1.slice(0, 7)}&format=pdf`, `/week/export?week=${weeks[0]}&format=xlsx`]) {
    const f = await download(path, head.token);
    assert.equal(f.status, 200, path);
    assert.ok(f.bytes.length > 2000, path);
  }
});

server.close();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log(`  ✖ ${f}`);
  process.exit(1);
}
