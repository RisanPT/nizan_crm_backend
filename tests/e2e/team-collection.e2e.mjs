// End-to-end: ONE BALANCE PER WORK for the whole team (utils/collectionCheck.js teamEntered). Against a THROWAWAY local MongoDB only
// (mongod on 127.0.0.1:27099; it drops its database first):  node tests/e2e/team-collection.e2e.mjs
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
for (const k of ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'DROPBOX_REFRESH_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'RESEND_API_KEY', 'SMTP_PASS']) process.env[k] = '';
await mongoose.connect('mongodb://127.0.0.1:27099/team_collection_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const [User, Employee, Booking, Collection, Notification] = await Promise.all(['User', 'Employee', 'Booking', 'Collection', 'Notification'].map((m) => imp(`models/${m}.js`)));
const app = express();
app.use(express.json());
app.use('/api/collections', await imp('routes/collectionRoutes.js'));
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));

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

const emp = (name) => Employee.create({ name, type: 'in-house', artistRole: 'artist', phone: '9895000001', category: 'creative', department: 'Creative', role: 'Makeup Artist' });
const [fidha, malu, zoya] = [await emp('Fidha'), await emp('Malu'), await emp('Zoya')];
const login = async (name, role, employeeId = null, more = {}) => {
  const u = await User.create({ name, email: `${name.toLowerCase()}@e2e.test`, password: 'e2e-only-123', role, employeeId, ...more });
  return { u, token: jwt.sign({ id: u._id }, 'e2e-secret') };
};
const who = {
  fidha: await login('Fidha', 'artist', fidha._id),
  malu: await login('Malu', 'artist', malu._id),
  zoya: await login('Zoya', 'artist', zoya._id),
  temp: await login('Temp', 'artist', malu._id, { accessExpiresAt: new Date(Date.now() + 86400000) }),
  accounts: await login('Accounts', 'accounts'),
};
const call = async (name, method, path, body) => {
  const r = await fetch(`http://127.0.0.1:${server.address().port}/api/collections${path}`, {
    method,
    headers: { authorization: `Bearer ${who[name].token}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const now = new Date();
const member = (e, roleType) => ({ employeeId: e._id, artistName: e.name, roleType });
const book = (customerName, more = {}) =>
  Booking.create({ customerName, phone: '9000000001', service: 'Bridal', bookingDate: now, serviceStart: now, serviceEnd: now, selectedDates: [now], totalPrice: 19000, advanceAmount: 5000, status: 'confirmed', assignedStaff: [member(fidha, 'lead'), member(malu, 'assistant')], ...more });
const enter = (name, b, amount, more = {}) => call(name, 'POST', '', { bookingId: String(b._id), amount, paymentMode: 'cash', date: now, ...more });
const entered = async (name, ...list) => (await call(name, 'GET', `/entered?ids=${list.map((b) => b._id).join(',')}`)).body.items;
const count = (b) => Collection.countDocuments({ bookingId: b._id });

await check('the assistant enters it: the lead is told who, at once and without the amount; the money does not show', async () => {
  const b = await book('Ardra');
  assert.deepEqual(await entered('fidha', b), [{ bookingId: String(b._id), state: 'none', left: 14000, waiting: false, by: [] }]);
  assert.equal((await enter('malu', b, 14000)).status, 201);
  assert.deepEqual(await entered('fidha', b), [{ bookingId: String(b._id), state: 'full', left: 0, waiting: true, by: ['Malu'] }]);
  assert.deepEqual((await entered('malu', b))[0].by, ['you']);
  assert.deepEqual((await call('fidha', 'GET', `?bookingId=${b._id}`)).body, [], 'the entry itself stays Malu’s');
});

await check('a second entry of the same money is refused, for the lead and for the one who entered it; Accounts can add one', async () => {
  const b = await book('Second');
  await enter('malu', b, 14000);
  const no = await enter('fidha', b, 14000);
  assert.deepEqual([no.status, no.body.code], [409, 'ALREADY_ENTERED']);
  assert.match(no.body.message, /already entered by Malu, waiting for a check by Accounts/);
  assert.doesNotMatch(no.body.message, /14/);
  assert.match((await enter('malu', b, 500)).body.message, /by you/);
  assert.equal(await count(b), 1);
  assert.equal((await enter('accounts', b, 500, { employeeId: String(malu._id) })).status, 201);
});

await check('a part: the rest stays open for the team, then it is closed', async () => {
  const b = await book('Part');
  await enter('malu', b, 10000);
  const [e] = await entered('fidha', b);
  assert.deepEqual([e.state, e.left, e.by], ['part', 4000, ['Malu']]);
  assert.equal((await enter('fidha', b, 4000)).status, 201);
  assert.equal((await enter('malu', b, 1)).status, 409);
});

await check('rejected by Accounts: open again; verified: still closed', async () => {
  const b = await book('Rejected');
  const { body } = await enter('malu', b, 14000);
  await call('accounts', 'PUT', `/${body._id}/verify`, { status: 'rejected' });
  assert.equal((await entered('fidha', b))[0].state, 'none');
  const again = await enter('fidha', b, 14000);
  assert.equal(again.status, 201);
  await Collection.updateOne({ _id: again.body._id }, { status: 'verified' });
  const no = await enter('malu', b, 14000);
  assert.deepEqual([no.status, /waiting/.test(no.body.message)], [409, false]);
});

await check('both tap Save at the same moment: one is saved, not two', async () => {
  for (let i = 0; i < 5; i += 1) {
    const b = await book(`Race ${i}`);
    const answers = await Promise.all([enter('malu', b, 14000), enter('fidha', b, 14000), enter('malu', b, 14000)]);
    assert.deepEqual(answers.map((a) => a.status).sort(), [201, 409, 409]);
    assert.equal(await count(b), 1);
  }
});

await check('cash + UPI of one payment: the second half passes even when the cash covers the balance, but not over somebody else’s entry', async () => {
  const b = await book('Split');
  const cash = await enter('malu', b, 14000);
  assert.equal((await enter('malu', b, 500, { paymentMode: 'upi' })).status, 409, 'without the link it is a second entry');
  assert.equal((await enter('fidha', b, 500, { paymentMode: 'upi', splitOf: cash.body._id })).status, 409, 'somebody else’s half');
  assert.equal((await enter('malu', b, 500, { paymentMode: 'upi', splitOf: cash.body._id })).status, 201);
});

await check('only their own works; a temporary login gets nothing; wrong questions are refused', async () => {
  const b = await book('Private');
  await enter('malu', b, 14000);
  assert.deepEqual(await entered('zoya', b), []);
  assert.equal((await entered('accounts', b)).length, 1);
  assert.equal((await call('temp', 'GET', `/entered?ids=${b._id}`)).status, 403);
  assert.deepEqual([(await call('malu', 'GET', '/entered')).status, (await call('malu', 'GET', '/entered?ids=abc')).status], [400, 400]);
  const item = await book('By package', { assignedStaff: [], bookingItems: [{ service: 'Bridal', totalPrice: 19000, selectedDates: [now], assignedStaff: [member(zoya, 'lead')] }] });
  assert.equal((await entered('zoya', item)).length, 1, 'assigned on the package only');
});

await check('the reminder: only what is left, and nobody when the team entered it', async () => {
  const [part, full] = [await book('Remind part'), await book('Remind full')];
  await enter('malu', part, 10000);
  await enter('malu', full, 14000);
  const r = await call('accounts', 'POST', '/month-check/remind', { bookingIds: [String(part._id), String(full._id)] });
  assert.equal(r.body.reminded, 1);
  assert.deepEqual(r.body.skipped, [{ bookingId: String(full._id), reason: 'Already entered' }]);
  const n = await Notification.findOne({ type: 'collection_due', bookingId: part._id }).lean();
  assert.match(n.body, /₹4,000 still to enter/);
});

console.log(`\n${pass} passed, ${failures.length} failed`);
server.close();
await mongoose.disconnect();
process.exit(failures.length ? 1 : 0);
