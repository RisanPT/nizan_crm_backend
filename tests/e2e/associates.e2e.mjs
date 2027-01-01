// End-to-end check of ASSOCIATES (/api/associates): the list kept apart from the employees, the fee of each work, paying one or several works,
// names typed in a booking's "Temporary staff" box, who may do what, the books, Work Profit, the CRM report, and moving the old ones over.
// Against a THROWAWAY local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything else, and drops its database first):
//
//   mkdir -p /tmp/assoc-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/assoc-e2e --fork --logpath /tmp/assoc-e2e/log
//   node tests/e2e/associates.e2e.mjs
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
// NOTHING leaves this machine: every outbound key is blanked (the code loads the real .env, which never overrides a set variable)
for (const k of [
  'NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY',
  'CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'DROPBOX_ACCESS_TOKEN', 'DROPBOX_REFRESH_TOKEN', 'DROPBOX_APP_KEY',
  'DROPBOX_APP_SECRET', 'FIREBASE_SERVICE_ACCOUNT', 'GOOGLE_APPLICATION_CREDENTIALS', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL',
]) {
  process.env[k] = '';
}
await mongoose.connect('mongodb://127.0.0.1:27099/associates_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const [User, Employee, Booking, Associate, AssociateWork, AssociateTypedName, AdminExpense, ArtistPayout, JournalEntry, DecisionPolicy] = await Promise.all(
  ['User', 'Employee', 'Booking', 'Associate', 'AssociateWork', 'AssociateTypedName', 'AdminExpense', 'ArtistPayout', 'JournalEntry', 'DecisionPolicy'].map((m) => imp(`models/${m}.js`)),
);
const { workProfitFor } = await import(new URL('services/workProfit.js', root));
const { calendarRows } = await import(new URL('services/calendarExport.js', root));
const { outsideWorks } = await import(new URL('services/associates.js', root));
const { todayIst } = await import(new URL('utils/istDate.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/accounting', await imp('routes/accountingRoutes.js'));
app.use('/api/admin-expenses', await imp('routes/adminExpenseRoutes.js'));
app.use('/api/associates', await imp('routes/associatesRoutes.js'));
app.use('/api/employees', await imp('routes/employeeRoutes.js'));
app.use('/api/decisions', await imp('routes/decisionRoutes.js'));
app.use('/api/crm-report', await imp('routes/crmReportRoutes.js'));
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;
for (const k of ['CLOUDINARY_API_SECRET', 'NODEMAILER_PASS', 'DROPBOX_REFRESH_TOKEN']) assert.equal(process.env[k], '', `SAFETY: ${k} must stay blank`);
assert.equal(process.env.JWT_SECRET, 'e2e-secret', 'SAFETY: the live .env was loaded over the test settings');

const api = async (method, path, token, body) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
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
    console.log(`  ✖ ${name}\n      ${String(e.message).split('\n').slice(0, 8).join('\n      ')}`);
  }
};

const mk = async (key, role, extra = {}) => {
  const user = await User.create({ name: key, email: `${key}@e2e.test`, password: 'secret123', role, ...extra });
  return jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET);
};
const [admin, accounts, crm, ceo, artistEmp] = [await mk('admin', 'admin'), await mk('accounts', 'accounts'), await mk('crm', 'crm'), await mk('ceo', 'ceo'), await Employee.create({ name: 'Own artist', department: 'Makeup' })];
const artist = await mk('artist', 'artist', { employeeId: artistEmp._id });
assert.equal((await api('POST', '/accounting/accounts/seed', accounts)).status, 200);

const at = (day, hh = 10) => new Date(`${day}T${String(hh).padStart(2, '0')}:00:00+05:30`);
const FROM = '2026-11-01';
const TO = '2026-11-30';
const RANGE = `from=${FROM}&to=${TO}`;
let bn = 0;
const work = (extra) => {
  bn += 1;
  return Booking.create({ bookingNumber: `BK-T${bn}`, customerName: `Bride ${bn}`, service: 'Bridal', bookingDate: at('2026-10-01'), serviceStart: at('2026-11-10'), serviceEnd: at('2026-11-10', 18), selectedDates: ['2026-11-10'], status: 'confirmed', totalPrice: 20000, district: 'Kozhikode', ...extra });
};
const b1 = await work({ customerName: 'Anjali', selectedDates: ['2026-11-10', '2026-11-11'], assignedStaff: [{ employeeId: artistEmp._id, artistName: 'Own artist', roleType: 'lead' }] });
const b2 = await work({ customerName: 'Fathima', serviceStart: at('2026-11-20'), serviceEnd: at('2026-11-20', 18), selectedDates: ['2026-11-20'] });
const b3 = await work({ customerName: 'Typed bride', serviceStart: at('2026-11-22'), serviceEnd: at('2026-11-22', 18), selectedDates: ['2026-11-22'], temporaryStaffDetails: 'Rinu (hair), Chairs' });
const b4 = await work({ customerName: 'To cancel', serviceStart: at('2026-11-25'), serviceEnd: at('2026-11-25', 18), selectedDates: ['2026-11-25'] });
const works = async (q = '', token = accounts) => (await api('GET', `/associates/works?${RANGE}${q}`, token)).body;
const on = (b, a, body, token = crm) => api('PUT', `/associates/booking/${b._id}/${a}`, token, body);
const pay = (associateId, items, extra = {}, token = accounts) => api('POST', '/associates/pay', token, { requestId: `r${Math.random()}`, associateId, items, paidOn: '2026-11-28', paymentMode: 'upi', ...extra });
const row = (o, name, client) => o.items.find((r) => r.associateName === name && r.customerName === client);
const costsOf = async () => {
  const w = (await workProfitFor({ from: FROM, to: TO })).works;
  return (b) => w.find((x) => String(x.booking._id) === String(b._id))?.row.costs;
};
let safa;
let meera;

await check('the CRM adds an associate: on their own list, and no employee or login is made', async () => {
  const [e, u] = [await Employee.countDocuments(), await User.countDocuments()];
  const r = await api('POST', '/associates', crm, { name: 'Safa', phone: '98950 11223', parts: ['Hair'], place: 'Vadakara' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  safa = r.body.associate.id;
  meera = (await api('POST', '/associates', crm, { name: 'Meera' })).body.associate.id;
  assert.deepEqual([await Employee.countDocuments(), await User.countDocuments()], [e, u]);
  const staff = (await api('GET', '/employees?page=1&limit=100', admin)).body.items.map((x) => x.name);
  assert.ok(!staff.includes('Safa'), staff.join());
});

await check('the same number or the same name again is the same person; the number under another name is refused', async () => {
  const again = await api('POST', '/associates', crm, { name: 'safa', phone: '+919895011223' });
  assert.deepEqual([again.status, again.body.existing, again.body.associate.id], [200, true, safa]);
  assert.equal((await api('POST', '/associates', crm, { name: 'Meera' })).body.existing, true);
  assert.equal((await api('POST', '/associates', crm, { name: 'Somebody', phone: '9895011223' })).status, 409);
  assert.equal((await api('PUT', `/associates/${meera}`, crm, { phone: '9895011223' })).status, 409);
  assert.equal(await Associate.countDocuments(), 2);
});

await check('the CRM puts them on a booking with the fee of that work; the booking itself is not written', async () => {
  const before = JSON.stringify(await Booking.findById(b1._id).lean());
  const r = await on(b1, safa, { parts: ['Hair'], days: ['2026-11-11'], fee: 3500 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.items.map((i) => [i.name, i.fee, i.days, i.feeLocked, i.paid]), [['Safa', 3500, ['2026-11-11'], false, undefined]]);
  assert.equal((await on(b2, safa, { parts: ['Hair'] })).body.items[0].fee, null, 'a second work starts with no fee: the first one is not copied');
  await on(b2, meera, { fee: 2000 });
  assert.equal(JSON.stringify(await Booking.findById(b1._id).lean()), before);
});

await check('the Works list: fees, what is left, typed names by themselves', async () => {
  const o = await works();
  assert.deepEqual([o.summary.works, o.summary.fee, o.summary.paid, o.summary.left, o.summary.noFee, o.summary.typed], [5, 5500, 0, 5500, 1, 2]);
  assert.deepEqual([row(o, 'Safa', 'Anjali').state, row(o, 'Safa', 'Fathima').state, row(o, 'Rinu', 'Typed bride').state], ['owed', 'none', 'typed']);
  assert.deepEqual((await works('&state=topay')).items.length, 2);
  assert.deepEqual((await works(`&search=safa fathima`)).items.length, 1);
  assert.equal((await works('&export=1')).items.length, 5);
});

await check('who sees what: the CRM sees the works without money, leadership reads only, an artist sees nothing', async () => {
  const o = await works('', crm);
  assert.equal(o.items.length, 5);
  assert.ok(o.items.every((r) => r.fee === null && r.paid === null && r.left === null && r.list.length === 0 && r.cost === null));
  assert.deepEqual([o.summary.fee, o.summary.left, o.canSeeMoney, o.canPay], [undefined, undefined, false, false]);
  assert.equal((await works('', ceo)).summary.fee, 5500);
  assert.equal((await on(b1, safa, { fee: 1 }, ceo)).status, 403);
  assert.equal((await pay(safa, [{ bookingId: String(b1._id), amount: 1 }], {}, ceo)).status, 403);
  assert.equal((await pay(safa, [{ bookingId: String(b1._id), amount: 1 }], {}, crm)).status, 403);
  for (const p of [`/associates/works?${RANGE}`, `/associates?${RANGE}`, '/associates?pick=1', `/associates/booking/${b1._id}`, '/associates/typed', '/associates/old']) assert.equal((await api('GET', p, artist)).status, 403, p);
  assert.equal((await on(b1, safa, { fee: 1 }, artist)).status, 403);
});

await check('part payment: one Associate Expenses entry in the books, the rest still to pay', async () => {
  const r = await pay(safa, [{ bookingId: String(b1._id), amount: 1000 }], { paymentRef: 'UPI-77', receiptImage: 'https://example.test/proof.jpg' });
  assert.deepEqual([r.status, r.body.paid], [200, 1], JSON.stringify(r.body));
  const e = await AdminExpense.findOne({ source: 'associate' }).lean();
  assert.deepEqual([e.expenseHead, e.amount, e.status, e.vendor, e.receiptImage], ['ASC-01', 1000, 'approved', 'Safa', 'https://example.test/proof.jpg']);
  assert.match(e.costTag, /Anjali · BK-T1/);
  const j = await JournalEntry.findOne({ 'source.model': 'AdminExpense', 'source.id': e._id }).lean();
  assert.ok(j, 'in the books');
  const x = row(await works(), 'Safa', 'Anjali');
  assert.deepEqual([x.state, x.paid, x.left, x.list.length], ['part', 1000, 2500, 1]);
});

await check('more than what is left, a work with no fee, and a bad payment are refused, and nothing is written', async () => {
  const n = await AdminExpense.countDocuments();
  const id = (b) => String(b._id);
  assert.equal((await pay(safa, [{ bookingId: id(b1), amount: 2501 }])).status, 409);
  const mixed = await pay(safa, [{ bookingId: id(b1), amount: 2500 }, { bookingId: id(b2), amount: 100 }]);
  assert.equal(mixed.status, 409);
  assert.match(mixed.body.message, /fee first/);
  assert.equal((await pay(safa, [{ bookingId: id(b1), amount: 1 }], { paidOn: '2099-01-01' })).status, 400);
  assert.equal((await pay(safa, [{ bookingId: id(b1), amount: 1 }], { paymentMode: 'gold' })).status, 400);
  assert.equal((await pay(safa, [{ bookingId: id(b1), amount: 1 }, { bookingId: id(b1), amount: 1 }])).status, 400);
  assert.equal((await pay(safa, [])).status, 400);
  assert.equal(await AdminExpense.countDocuments(), n);
});

await check('Accounts adds the missing fee; the CRM cannot change a fee Accounts set or paid', async () => {
  assert.equal((await on(b2, safa, { fee: 3000 }, accounts)).status, 200);
  assert.equal((await on(b2, safa, { fee: 100 })).status, 409);
  assert.equal((await on(b1, safa, { fee: 100 })).status, 409);
  assert.equal((await on(b2, safa, { parts: ['Makeup'] })).status, 200, 'the CRM can still correct the part');
  assert.equal((await on(b1, safa, { fee: 900 }, accounts)).status, 409, 'less than what was paid');
  assert.equal((await on(b2, meera, { fee: 2200 })).status, 200, 'not checked yet: the CRM may correct it');
});

await check('several works paid together: one entry for each booking', async () => {
  const r = await pay(safa, [{ bookingId: String(b1._id), amount: 2500 }, { bookingId: String(b2._id), amount: 3000 }]);
  assert.deepEqual([r.status, r.body.paid], [200, 2], JSON.stringify(r.body));
  const o = await works();
  assert.deepEqual([row(o, 'Safa', 'Anjali').state, row(o, 'Safa', 'Fathima').state], ['paid', 'paid']);
  assert.deepEqual([o.summary.paid, o.summary.left], [6500, 2200]);
  const p = (await api('GET', `/associates?${RANGE}`, accounts)).body.items.find((x) => x.name === 'Safa');
  assert.deepEqual([p.works, p.paid, p.left], [2, 6500, 0]);
});

await check('a double tap and two people at the same moment never pay twice', async () => {
  const same = { requestId: 'tap-1' };
  const item = [{ bookingId: String(b2._id), amount: 1200 }];
  const two = await Promise.all([pay(meera, item, same), pay(meera, item, same)]);
  assert.ok(two.every((r) => r.status === 200), JSON.stringify(two.map((r) => r.body)));
  assert.equal(await AdminExpense.countDocuments({ vendor: 'Meera' }), 1);
  const race = await Promise.all([1, 2, 3].map(() => pay(meera, [{ bookingId: String(b2._id), amount: 1000 }])));
  assert.equal(race.filter((r) => r.status === 200).length, 1, JSON.stringify(race.map((r) => [r.status, r.body.message])));
  assert.equal((await AdminExpense.find({ vendor: 'Meera' }).lean()).reduce((s, e) => s + e.amount, 0), 2200);
});

await check('a payment taken back is out of the books and owed again; Administrative Expenses cannot change its amount', async () => {
  const e = await AdminExpense.findOne({ vendor: 'Meera', amount: 1000 }).lean();
  assert.equal((await api('PUT', `/admin-expenses/${e._id}`, accounts, { amount: 5 })).status, 409);
  assert.equal((await api('PUT', `/admin-expenses/${e._id}`, accounts, { notes: 'by UPI' })).status, 200, 'a note is fine');
  assert.equal((await api('DELETE', `/associates/payments/${e._id}`, crm)).status, 403);
  assert.equal((await api('DELETE', `/associates/payments/${e._id}`, accounts)).status, 200);
  assert.equal(await JournalEntry.countDocuments({ 'source.model': 'AdminExpense', 'source.id': e._id }), 0);
  assert.deepEqual([row(await works(), 'Meera', 'Fathima').left], [1000]);
  const other = await AdminExpense.findOne({ vendor: 'Meera' }).lean();
  assert.equal((await api('DELETE', `/admin-expenses/${other._id}`, accounts)).status, 200);
  assert.deepEqual([row(await works(), 'Meera', 'Fathima').left], [2200], 'deleted from Administrative Expenses: owed again too');
});

await check('a paid work cannot be taken off the booking; an unpaid one can', async () => {
  assert.equal((await api('DELETE', `/associates/booking/${b1._id}/${safa}`, crm)).status, 409);
  assert.equal((await api('DELETE', `/associates/booking/${b2._id}/${meera}`, crm)).body.items.length, 1);
  assert.equal((await api('DELETE', `/associates/${safa}`, crm)).status, 409, 'somebody with works is not deleted');
  await on(b2, meera, { fee: 2200 });
});

await check('above the CEO limit the payment waits for the CEO: not paid, not in the books, and not left to pay', async () => {
  await DecisionPolicy.findOneAndUpdate({ key: 'default' }, { $set: { 'spendLimits.expense': 2000 } }, { upsert: true });
  const r = await pay(meera, [{ bookingId: String(b2._id), amount: 2200 }]);
  assert.deepEqual([r.status, r.body.paid, r.body.waiting], [200, 0, 1], JSON.stringify(r.body));
  const e = await AdminExpense.findOne({ vendor: 'Meera' }).lean();
  assert.equal(e.status, 'pending');
  assert.equal(await JournalEntry.countDocuments({ 'source.model': 'AdminExpense', 'source.id': e._id }), 0);
  let x = row(await works(), 'Meera', 'Fathima');
  assert.deepEqual([x.state, x.paid, x.waiting, x.left], ['waiting', 0, 2200, 0]);
  const d = (await api('GET', '/decisions/queue?status=pending', ceo)).body;
  const item = (d.items ?? d.pending ?? []).find((i) => i.amount === 2200);
  assert.ok(item, JSON.stringify(d).slice(0, 300));
  const ok = await api('POST', `/decisions/${item.id ?? item._id}/decide`, ceo, { action: 'approve', decision: 'approve', version: item.version, rev: item.rev, amount: item.amount });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  x = row(await works(), 'Meera', 'Fathima');
  assert.deepEqual([x.state, x.paid], ['paid', 2200]);
  assert.equal(await JournalEntry.countDocuments({ 'source.model': 'AdminExpense', 'source.id': e._id }), 1);
  await DecisionPolicy.updateOne({ key: 'default' }, { $set: { 'spendLimits.expense': null } });
});

await check('a cancelled booking: an unpaid fee is not owed any more; a part-paid one stays until the money is taken back', async () => {
  await on(b4, safa, { fee: 4000 });
  assert.equal((await works()).summary.left, 4000);
  await Booking.collection.updateOne({ _id: b4._id }, { $set: { status: 'cancelled' } });
  assert.equal(row(await works(), 'Safa', 'To cancel'), undefined);
  await Booking.collection.updateOne({ _id: b4._id }, { $set: { status: 'confirmed' } });
  await pay(safa, [{ bookingId: String(b4._id), amount: 500 }]);
  await Booking.collection.updateOne({ _id: b4._id }, { $set: { status: 'cancelled' } });
  const o = await works();
  assert.deepEqual([row(o, 'Safa', 'To cancel').state, o.summary.left, o.summary.settle], ['settle', 0, 1]);
  assert.equal(row(await works('', crm), 'Safa', 'To cancel'), undefined, 'the CRM is not shown why it is still there');
  assert.equal((await pay(safa, [{ bookingId: String(b4._id), amount: 100 }])).status, 409);
});

await check('Work Profit: the fee is a cost of its booking, once', async () => {
  const cost = await costsOf();
  assert.deepEqual([cost(b1).freelance.total, cost(b1).freelance.byCategory.associate], [3500, 3500]);
  assert.equal(cost(b2).freelance.total, 5200);
});

await check('a typed name: say who it is once, for every booking; "Not a name" goes away; the text stays as it was', async () => {
  let t = (await api('GET', '/associates/typed', crm)).body;
  assert.deepEqual(t.waiting.map((x) => x.name).sort(), ['Chairs', 'Rinu']);
  const key = (n) => t.waiting.find((x) => x.name === n).key;
  assert.equal((await api('POST', '/associates/typed', crm, { key: key('Chairs'), action: 'skip' })).status, 200);
  const r = await api('POST', '/associates/typed', crm, { key: key('Rinu'), action: 'new', name: 'Rinu P', phone: '9000012345', parts: ['Hair'] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.waiting.length, 0);
  assert.equal((await Booking.findById(b3._id).lean()).temporaryStaffDetails, 'Rinu (hair), Chairs');
  const o = await works();
  assert.deepEqual([row(o, 'Rinu P', 'Typed bride').state, o.summary.typed], ['none', 0]);
  const rinu = row(o, 'Rinu P', 'Typed bride').associateId;
  assert.equal((await on(b3, rinu, { fee: 1500 }, accounts)).status, 201, 'the first fee makes the work');
  assert.equal((await works()).items.filter((x) => x.customerName === 'Typed bride').length, 1);
  const undo = await api('POST', '/associates/typed', crm, { key: 'rinu', action: 'undo' });
  assert.equal(undo.status, 409, 'it has a fee now');
  t = (await api('POST', '/associates/typed', crm, { key: 'chairs', action: 'undo' })).body;
  assert.deepEqual([(t.waiting ?? []).length, await AssociateTypedName.countDocuments()], [1, 1]);
});

await check('the CRM report counts them as outsource works, and the calendar and its export name them', async () => {
  const names = (await outsideWorks(FROM, TO)).map((x) => `${x.associateName}/${x.customerName}`).sort();
  assert.deepEqual(names, ['Meera/Fathima', 'Rinu P/Typed bride', 'Safa/Anjali', 'Safa/Fathima']);
  const reg = (await api('GET', `/crm-report/registers/outsource?period=custom&${RANGE}`, crm)).body;
  assert.equal(reg.rows.length, 4, JSON.stringify(reg).slice(0, 400));
  const cal = (await api('GET', `/associates/calendar?${RANGE}`, crm)).body.items;
  assert.deepEqual(cal.filter((c) => c.bookingId === String(b1._id)).map((c) => [c.name, c.days]), [['Safa', ['2026-11-11']]]);
  const user = await User.findOne({ role: 'crm' }).lean();
  const file = async (artistFilter) => (await calendarRows({ from: FROM, to: TO, types: ['works'], artist: artistFilter, user })).works;
  assert.equal((await file('associates')).length, 4, 'Anjali has two days');
  assert.equal((await file(safa)).length, 3);
  const anjali = (await file('all')).filter((r) => r[2].startsWith('Anjali'));
  assert.deepEqual(anjali.map((r) => r[4].includes('Safa (Associate)')), [false, true], 'only on the day she is there');
});

await check('the old ones saved as staff: moved only when an admin chooses, with their works and paid payouts, and the books stay', async () => {
  const asha = await Employee.create({ name: 'Asha', phone: '9000000001', department: 'Operations', type: 'outsource', isAssociate: true, artistRole: 'assistant', specialization: 'Hair', status: 'active' });
  const binu = await Employee.create({ name: 'Binu', department: 'Operations', type: 'outsource', isAssociate: true, artistRole: 'assistant', status: 'active' });
  const o1 = await work({ customerName: 'Old bride', serviceStart: at('2026-11-05'), serviceEnd: at('2026-11-05', 18), selectedDates: ['2026-11-05'], assignedStaff: [{ employeeId: artistEmp._id, artistName: 'Own artist', roleType: 'lead' }, { employeeId: asha._id, artistName: 'Asha', roleType: 'assistant', role: 'Hair' }] });
  await work({ customerName: 'Binu bride', assignedStaff: [{ employeeId: binu._id, artistName: 'Binu', roleType: 'assistant' }] });
  await ArtistPayout.create({ employeeId: asha._id, employeeName: 'Asha', bookingId: o1._id, amount: 1800, status: 'paid', date: at('2026-11-06') });
  await ArtistPayout.create({ employeeId: binu._id, employeeName: 'Binu', amount: 500, status: 'pending', date: at('2026-11-06') });
  assert.equal((await api('GET', '/associates/old', accounts)).status, 403);
  const list = (await api('GET', '/associates/old', admin)).body.items;
  assert.deepEqual(list.map((x) => [x.name, x.works, x.unpaid]), [['Asha', 1, 0], ['Binu', 1, 1]]);
  const price = (await Booking.findById(o1._id).lean()).totalPrice;
  const costBefore = (await costsOf())(o1);
  assert.equal(costBefore.freelance.total, 1800);
  const r = await api('POST', '/associates/old/move', admin, { employeeIds: [String(asha._id), String(binu._id)] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.results.map((x) => [x.name, x.moved]).sort(), [['Asha', true], ['Binu', false]]);
  const b = await Booking.findById(o1._id).lean();
  assert.deepEqual([b.assignedStaff.map((s) => s.artistName), b.totalPrice], [['Own artist'], price]);
  const x = row(await works(), 'Asha', 'Old bride');
  assert.deepEqual([x.state, x.paid, x.old, x.cost], ['paid', 1800, 1800, 0]);
  assert.deepEqual((await costsOf())(o1), costBefore, 'the cost of the booking did not change');
  const staff = (await api('GET', '/employees?page=1&limit=100', admin)).body.items.map((e) => e.name);
  assert.deepEqual([staff.includes('Asha'), staff.includes('Binu')], [false, true]);
  const again = await api('POST', '/associates/old/move', admin, { employeeIds: [String(asha._id)] });
  assert.deepEqual([again.status, again.body.results], [200, []]);
  const kept = await Associate.findOne({ name: 'Asha' }).lean();
  assert.equal(kept.moved.assignments[0].onBooking[0].role, 'Hair', 'the team row taken off is kept');
});

await check('bad ids and ranges', async () => {
  assert.equal((await api('GET', '/associates/works?from=2026-12-01&to=2026-11-01', accounts)).status, 400);
  assert.equal((await api('GET', '/associates/works?from=2024-01-01&to=2026-11-01', accounts)).status, 400);
  assert.equal((await api('GET', '/associates/booking/nope', crm)).status, 404);
  assert.equal((await on(b1, '000000000000000000000000', {})).status, 404);
  assert.equal((await api('PUT', '/associates/nope', crm, { name: 'xx' })).status, 404);
  assert.equal((await api('GET', '/associates', accounts)).body.from.slice(0, 7), todayIst().slice(0, 7), 'no range = this month');
});

console.log(`\n${pass} passed, ${failures.length} failed${failures.length ? `: ${failures.join(' | ')}` : ''}`);
await mongoose.connection.dropDatabase();
await mongoose.disconnect();
server.close();
process.exit(failures.length ? 1 : 0);
