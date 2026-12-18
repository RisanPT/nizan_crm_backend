// End-to-end check of Portfolio Management → Celebrities and Vendors (and the shoots and gallery that read them), against a THROWAWAY
// local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything else, and drops its database first):
//
//   mkdir -p /tmp/mkt-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/mkt-e2e --fork --logpath /tmp/mkt-e2e/log
//   node tests/e2e/marketing-celebrities-vendors.e2e.mjs
//
// Not part of `node --test tests/*.test.js` (those are pure; this one needs a database).
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET']) {
  process.env[k] = '';
}
await mongoose.connect('mongodb://127.0.0.1:27099/marketing_contacts_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const Employee = await imp('models/Employee.js');
const Asset = await imp('models/MarketingAsset.js');
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
const { istDay, addDays } = await import(new URL('utils/marketingTeamStats.js', root));
await import(new URL('utils/asyncErrors.js', root));
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/marketing/portfolio', await imp('routes/marketingPortfolioRoutes.js'));
app.use('/api/marketing/socials', await imp('routes/marketingSocialsRoutes.js'));
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const origin = `http://127.0.0.1:${server.address().port}/api/marketing`;

const call = async (method, path, who, body) => {
  const res = await fetch(`${origin}${path}`, { method, headers: { 'content-type': 'application/json', ...(who ? { authorization: `Bearer ${who.token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json };
};
const pf = (m, p, w, b) => call(m, `/portfolio${p}`, w, b);

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✔ ${name}`); } catch (e) { failures.push(name); console.log(`  ✖ ${name}\n      ${String(e.message).split('\n').slice(0, 10).join('\n      ')}`); }
};

let n = 0;
const login = async (key, role) => {
  n += 1;
  const emp = await Employee.create({ name: key, department: 'Marketing' });
  const user = await User.create({ name: key, email: `${key}${n}@e2e.test`, password: 'secret123', role, employeeId: emp._id });
  return { id: String(user._id), name: key, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const boss = await login('boss', 'marketing_admin');
const outsider = await login('outsider', 'crm');
const { default: Role } = await import(new URL('models/Role.js', root));
await Role.updateOne({ key: 'marketing_staff' }, { $setOnInsert: { key: 'marketing_staff', label: 'Marketing staff', permissions: ['marketing'] } }, { upsert: true });
const staff = await login('Preethi', 'marketing_staff');

const today = istDay(new Date());
const WIN = `from=${addDays(today, -10)}&to=${addDays(today, 20)}`;
const S = {};

await check('only Marketing opens the lists', async () => {
  assert.equal((await pf('GET', '/celebrities', outsider)).status, 403);
  assert.equal((await pf('GET', '/vendors', outsider)).status, 403);
  assert.equal((await pf('GET', '/celebrities', staff)).status, 200);
});

await check('a team member adds celebrities and vendors; a name already there is refused', async () => {
  const c = await pf('POST', '/celebrities', staff, { name: 'Anaswara Rajan', profession: 'actress', status: 'in_talks', instagram: 'anaswara.rajan', managerName: 'Rahul', managerPhone: '9847011111', feeMin: 50000, feeMax: 150000 });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.equal(c.body.instagram, '@anaswara.rajan');
  // the fee and the manager's phone are kept, but read back only by managers, the CD, Finance and admins (Talent privacy, 2026-12-17)
  assert.equal(c.body.feeText, '');
  assert.equal(c.body.managerPhone, '');
  S.celeb = c.body.id;
  const asBoss = await pf('GET', `/celebrities/${S.celeb}`, boss);
  assert.equal(asBoss.body.feeText, '₹50,000 – ₹1,50,000');
  assert.equal(asBoss.body.managerPhone, '9847011111');
  S.celeb2 = (await pf('POST', '/celebrities', staff, { name: 'Sanju Samson', profession: 'sports' })).body.id;
  const dup = await pf('POST', '/celebrities', staff, { name: 'anaswara rajan' });
  assert.equal(dup.status, 409);
  assert.match(dup.body.message, /already in the celebrities list/);
  const v = await pf('POST', '/vendors', staff, { name: 'Lens & Light', type: 'photographer', rate: 15000, rateUnit: 'per_day', rating: 4, phone: '9847022222' });
  assert.equal(v.status, 201, JSON.stringify(v.body));
  assert.equal(v.body.rateText, '₹15,000 a day');
  S.vendor = v.body.id;
  S.vendor2 = (await pf('POST', '/vendors', staff, { name: 'Kalyan Temple Jewels', type: 'jewellery' })).body.id;
  assert.equal((await pf('POST', '/vendors', staff, { name: 'No Type' })).status, 400);
});

await check('the shoot form lists them; a shoot names celebrities and vendors (with what they do and the amount)', async () => {
  const setup = await pf('GET', '/setup', staff);
  assert.deepEqual(setup.body.celebrities.map((c) => c.name), ['Anaswara Rajan', 'Sanju Samson']);
  assert.deepEqual(setup.body.vendors.map((v) => [v.name, v.typeLabel]), [['Kalyan Temple Jewels', 'Jewellery'], ['Lens & Light', 'Photographer']]);
  const s = await pf('POST', '/shoots', staff, { title: 'Celebrity bridal editorial', shootDate: addDays(today, 3), celebrityIds: [S.celeb], vendors: [{ vendorId: S.vendor, service: 'Stills', amount: 30000 }, { vendorId: S.vendor2, service: 'Temple set', amount: '' }] });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  assert.equal(s.body.celebrity, true);
  assert.equal(s.body.vendorCount, 2);
  S.shoot = s.body.id;
  S.plain = (await pf('POST', '/shoots', staff, { title: 'Studio reels', shootDate: addDays(today, 4), vendors: [{ vendorId: S.vendor, service: 'Reels', amount: 12000 }] })).body.id;
  const d = await pf('GET', `/shoots/${S.shoot}`, staff);
  assert.deepEqual(d.body.celebrities.map((c) => [c.name, c.profession]), [['Anaswara Rajan', 'Actress']]);
  assert.deepEqual(d.body.vendors.map((v) => [v.name, v.service, v.amount]), [['Lens & Light', 'Stills', 30000], ['Kalyan Temple Jewels', 'Temple set', null]]);
  assert.equal(d.body.vendorTotal, 30000);
});

await check('the planner: celebrity shoots only, or one celebrity’s, or one vendor’s', async () => {
  const all = await pf('GET', `/shoots?${WIN}`, staff);
  assert.equal(all.body.total, 2);
  assert.deepEqual(all.body.items.find((x) => x.id === S.shoot).celebrities.map((c) => c.name), ['Anaswara Rajan']);
  assert.deepEqual((await pf('GET', `/shoots?${WIN}&celebrity=1`, staff)).body.items.map((x) => x.id), [S.shoot]);
  assert.deepEqual((await pf('GET', `/shoots?${WIN}&celebrityId=${S.celeb2}`, staff)).body.items, []);
  assert.equal((await pf('GET', `/shoots?${WIN}&vendorId=${S.vendor}`, staff)).body.total, 2);
});

await check('a shoot cannot name someone not in the list, or an archived one it did not already name', async () => {
  assert.equal((await pf('PUT', `/shoots/${S.plain}`, staff, { celebrityIds: ['64b000000000000000000099'] })).status, 400);
  await pf('PUT', `/celebrities/${S.celeb2}`, staff, { archived: true });
  const r = await pf('PUT', `/shoots/${S.plain}`, staff, { celebrityIds: [S.celeb2] });
  assert.equal(r.status, 400);
  assert.match(r.body.message, /archived/);
  await pf('PUT', `/celebrities/${S.celeb2}`, staff, { archived: false });
  // an edit that does not send the lists leaves them as they are
  await pf('PUT', `/shoots/${S.shoot}`, staff, { location: 'Studio 2' });
  assert.equal((await pf('GET', `/shoots/${S.shoot}`, staff)).body.vendors.length, 2);
});

await check('a celebrity’s page: their shoots, their portfolio (the shoots’ gallery items) and every contact', async () => {
  await Asset.create({ title: 'Editorial still 1', url: 'https://cdn.example/1.jpg', media: 'image', kind: 'still', stage: 'approved', shootId: S.shoot, isFinal: true });
  await Asset.create({ title: 'Studio reel', url: 'https://cdn.example/2.mp4', media: 'video', kind: 'reel', shootId: S.plain });
  const add = await pf('POST', `/celebrities/${S.celeb}/interactions`, staff, { kind: 'call', note: 'Spoke to the manager about dates' });
  assert.equal(add.status, 201);
  assert.equal((await pf('POST', `/celebrities/${S.celeb}/interactions`, staff, { date: addDays(today, 2), kind: 'call', note: 'x' })).status, 400, 'not in the future');
  const d = await pf('GET', `/celebrities/${S.celeb}`, staff);
  assert.equal(d.body.shoots, 1);
  assert.deepEqual(d.body.shootList.map((s) => s.title), ['Celebrity bridal editorial']);
  assert.deepEqual(d.body.assets.map((a) => a.title), ['Editorial still 1']);
  assert.equal(d.body.portfolio, 1);
  assert.equal(d.body.interactions[0].note, 'Spoke to the manager about dates');
  assert.equal(d.body.interactions[0].mine, true);
  assert.equal(d.body.canDelete, false, 'a shoot names them');
  assert.equal(d.body.canManage, false, 'a team member removes only their own entries');
  assert.equal((await pf('GET', `/celebrities/${S.celeb}`, boss)).body.canManage, true);
  const list = await pf('GET', '/celebrities?status=in_talks', staff);
  assert.deepEqual(list.body.items.map((c) => [c.name, c.shoots, c.portfolio, c.lastContact]), [['Anaswara Rajan', 1, 1, today]]);
  assert.equal(list.body.counts.all, 2);
  // someone else cannot remove the entry; a manager can
  const other = await login('Other', 'marketing_staff');
  assert.equal((await pf('DELETE', `/celebrities/${S.celeb}/interactions/${add.body.key}`, other)).status, 403);
  assert.equal((await pf('DELETE', `/celebrities/${S.celeb}/interactions/${add.body.key}`, boss)).status, 200);
});

await check('a vendor’s page: the shoots they worked on, what they did, the amounts agreed', async () => {
  const d = await pf('GET', `/vendors/${S.vendor}`, staff);
  assert.deepEqual(d.body.jobs.map((j) => [j.shoot.title, j.service, j.amount]).sort(), [['Celebrity bridal editorial', 'Stills', 30000], ['Studio reels', 'Reels', 12000]]);
  assert.equal(d.body.shoots, 2);
  assert.equal(d.body.agreedTotal, 42000);
  const list = await pf('GET', '/vendors?type=photographer', staff);
  assert.deepEqual(list.body.items.map((v) => [v.name, v.shoots, v.agreedTotal]), [['Lens & Light', 2, 42000]]);
  assert.equal(list.body.counts.jewellery, 1);
  // a cancelled shoot no longer counts (a shoot's status is a manager's to change — audit Q4 default)
  assert.equal((await pf('PUT', `/shoots/${S.plain}`, staff, { status: 'cancelled' })).status, 403);
  assert.equal((await pf('PUT', `/shoots/${S.plain}`, boss, { status: 'cancelled' })).status, 200);
  assert.equal((await pf('GET', `/vendors/${S.vendor}`, staff)).body.agreedTotal, 30000);
});

await check('the gallery: celebrity work only, with the celebrity’s name on the item; the toggle is counted', async () => {
  const all = await call('GET', '/socials/assets', staff);
  assert.equal(all.status, 200, JSON.stringify(all.body));
  assert.equal(all.body.total, 2);
  assert.equal(all.body.facets.celebrity, 1);
  const celeb = await call('GET', '/socials/assets?celebrity=1', staff);
  assert.deepEqual(celeb.body.items.map((a) => [a.title, a.celebrities]), [['Editorial still 1', ['Anaswara Rajan']]]);
  assert.equal((await call('GET', `/socials/assets?celebrityId=${S.celeb2}`, staff)).body.total, 0);
});

await check('deleting: a manager only, and never someone a shoot names (archive instead)', async () => {
  assert.equal((await pf('DELETE', `/celebrities/${S.celeb2}`, staff)).status, 403);
  const named = await pf('DELETE', `/celebrities/${S.celeb}`, boss);
  assert.equal(named.status, 409);
  assert.match(named.body.message, /Archive/);
  assert.equal((await pf('DELETE', `/celebrities/${S.celeb2}`, boss)).status, 200);
  assert.equal((await pf('DELETE', `/vendors/${S.vendor}`, boss)).status, 409);
  await pf('PUT', `/vendors/${S.vendor}`, staff, { archived: true });
  assert.equal((await pf('GET', '/vendors', staff)).body.items.some((v) => v.id === S.vendor), false, 'archived → out of the list');
  assert.equal((await pf('GET', '/vendors?archived=1', staff)).body.items[0].id, S.vendor);
  assert.equal((await pf('GET', '/setup', staff)).body.vendors.some((v) => v.id === S.vendor), false, 'and out of the picker');
  // the shoot keeps its line
  assert.equal((await pf('GET', `/shoots/${S.shoot}`, staff)).body.vendors[0].name, 'Lens & Light');
});

console.log(`\n${pass} passed, ${failures.length} failed`);
await mongoose.connection.dropDatabase();
await mongoose.disconnect();
server.close();
process.exit(failures.length ? 1 : 0);
