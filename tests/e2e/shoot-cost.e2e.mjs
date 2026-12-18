// End-to-end check of a shoot's Cost & Approval (Portfolio Management → a shoot → Cost & Approval; Finance → Project budgets →
// Marketing shoots) against a THROWAWAY local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything else, and
// drops its database first):
//
//   mkdir -p /tmp/mkt-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/mkt-e2e --fork --logpath /tmp/mkt-e2e/log
//   node tests/e2e/shoot-cost.e2e.mjs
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
await mongoose.connect('mongodb://127.0.0.1:27099/shoot_cost_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const Employee = await imp('models/Employee.js');
const Notification = await imp('models/Notification.js');
const MarketingActivity = await imp('models/MarketingActivity.js');
const { MarketingTeamMember } = await import(new URL('models/MarketingEod.js', root));
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
const { istDay, addDays } = await import(new URL('utils/marketingTeamStats.js', root));
const { syncShootFromLogs } = await import(new URL('services/marketingShootSync.js', root));
await import(new URL('utils/asyncErrors.js', root));
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/marketing/portfolio', await imp('routes/marketingPortfolioRoutes.js'));
app.use('/api/shoot-costs', await imp('routes/shootCostRoutes.js'));
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const origin = `http://127.0.0.1:${server.address().port}/api`;

const call = async (method, path, who, body) => {
  const res = await fetch(`${origin}${path}`, { method, headers: { 'content-type': 'application/json', ...(who ? { authorization: `Bearer ${who.token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json };
};
const pf = (m, p, w, b) => call(m, `/marketing/portfolio${p}`, w, b);
const fin = (m, p, w, b) => call(m, `/shoot-costs${p}`, w, b);

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✔ ${name}`); } catch (e) { failures.push(name); console.log(`  ✖ ${name}\n      ${String(e.message).split('\n').slice(0, 10).join('\n      ')}`); }
};

let n = 0;
const login = async (key, role, department = 'Marketing') => {
  n += 1;
  const emp = await Employee.create({ name: key, department });
  const user = await User.create({ name: key, email: `${key}${n}@e2e.test`, password: 'secret123', role, employeeId: emp._id });
  return { id: String(user._id), name: key, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const boss = await login('boss', 'marketing_admin');
const { default: Role } = await import(new URL('models/Role.js', root));
await Role.updateOne({ key: 'marketing_staff' }, { $setOnInsert: { key: 'marketing_staff', label: 'Marketing staff', permissions: ['marketing'] } }, { upsert: true });
const staff = await login('Preethi', 'marketing_staff');
const fh = await login('Fathima', 'finance_head', 'Accounts');
const accounts = await login('Anu', 'accounts', 'Accounts');
const admin = await login('Admin', 'admin', 'Management');
const outsider = await login('outsider', 'crm', 'CRM');

const today = istDay(new Date());
const S = {};
const shootOf = async (id, who = staff) => (await pf('GET', `/shoots/${id}`, who)).body;
const notes = async (type, who) => Notification.find({ type, recipient: who.id }).sort({ createdAt: 1 }).lean();

await check('setup: a vendor and two shoots (one with a vendor amount, one with no cost)', async () => {
  const v = await pf('POST', '/vendors', staff, { name: 'Lens & Light', type: 'photographer' });
  assert.equal(v.status, 201, JSON.stringify(v.body));
  S.vendor = v.body.id;
  const s = await pf('POST', '/shoots', staff, { title: 'Bridal editorial', shootDate: addDays(today, 3), vendors: [{ vendorId: S.vendor, service: 'Stills', amount: 20000 }] });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  S.shoot = s.body.id;
  assert.equal(s.body.costState, 'draft');
  assert.equal(s.body.costTotal, 20000);
  S.free = (await pf('POST', '/shoots', staff, { title: 'Phone reels', shootDate: addDays(today, 2) })).body.id;
});

await check('a shoot with no cost goes into production freely (a manager moves the status — audit Q4 default)', async () => {
  const refused = await pf('PUT', `/shoots/${S.free}`, staff, { status: 'in_production' });
  assert.equal(refused.status, 403, 'a member does not move a shoot\'s status by hand');
  const r = await pf('PUT', `/shoots/${S.free}`, boss, { status: 'in_production' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.costState, 'none');
});

await check('a shoot with a cost does not: it must be sent and approved first', async () => {
  const r = await pf('PUT', `/shoots/${S.shoot}`, boss, { status: 'in_production' });
  assert.equal(r.status, 409);
  assert.match(r.body.message, /\(₹20,000\) has not been sent to the Finance Head/);
  // other changes go through
  assert.equal((await pf('PUT', `/shoots/${S.shoot}`, boss, { status: 'pre_production' })).status, 200);
});

await check('cost lines: refused when wrong, saved when right; the shoot shows the parts and the total', async () => {
  const badLine = await pf('PUT', `/shoots/${S.shoot}/cost`, staff, { costLines: [{ category: 'travel', amount: '' }] });
  assert.equal(badLine.status, 400);
  assert.match(badLine.body.message, /Cost line 1: type the amount/);
  const r = await pf('PUT', `/shoots/${S.shoot}/cost`, staff, { costLines: [{ category: 'studio', label: 'Studio 1 · half day', amount: '6,000' }, { category: 'food', amount: 1500 }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.cost.state, 'draft');
  assert.deepEqual([r.body.cost.vendors, r.body.cost.other, r.body.cost.total], [20000, 7500, 27500]);
  assert.equal(r.body.cost.lines[0].categoryLabel, 'Studio / location');
  assert.equal(r.body.cost.canSend, true);
  const d = await shootOf(S.shoot);
  assert.equal(d.cost.total, 27500);
  assert.equal(d.cost.mayProduce, false);
});

await check('only Marketing changes or sends a shoot’s cost', async () => {
  assert.equal((await pf('PUT', `/shoots/${S.shoot}/cost`, outsider, { costLines: [] })).status, 403);
  assert.equal((await pf('POST', `/shoots/${S.shoot}/cost/request`, outsider, {})).status, 403);
  assert.equal((await pf('POST', `/shoots/${S.free}/cost/request`, staff, {})).status, 400, 'no cost → nothing to send');
});

await check('sending: the shoot waits; the Finance Head is told; sending twice is refused', async () => {
  const r = await pf('POST', `/shoots/${S.shoot}/cost/request`, staff, {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.cost.state, 'pending');
  assert.equal(r.body.cost.asked, 27500);
  assert.equal(r.body.cost.requestedByName, 'Preethi');
  assert.equal(r.body.cost.history[0].action, 'sent');
  const told = await notes('shoot_cost_request', fh);
  assert.equal(told.length, 1);
  assert.match(String(told[0].title), /Shoot cost waiting for approval: Bridal editorial/, JSON.stringify(told[0]));
  assert.equal(told[0].link, '/project-budgets');
  assert.equal((await pf('POST', `/shoots/${S.shoot}/cost/request`, staff, {})).status, 409);
  // still held
  assert.match((await pf('PUT', `/shoots/${S.shoot}`, boss, { status: 'in_production' })).body.message, /waiting for the Finance Head/);
});

await check('while it waits, a change (a line or a vendor amount) updates what is asked', async () => {
  await pf('PUT', `/shoots/${S.shoot}/cost`, staff, { costLines: [{ category: 'studio', amount: 6000 }, { category: 'food', amount: 1500 }, { category: 'travel', amount: 2500 }] });
  assert.equal((await shootOf(S.shoot)).cost.asked, 30000);
  await pf('PUT', `/shoots/${S.shoot}`, staff, { vendors: [{ vendorId: S.vendor, service: 'Stills', amount: 22000 }] });
  const d = await shootOf(S.shoot);
  assert.equal(d.cost.asked, 32000);
  assert.equal(d.cost.state, 'pending');
});

await check('the queue: Finance sees it (with vendors and lines); only the Finance Head may decide; others are refused', async () => {
  assert.equal((await fin('GET', '/pending', staff)).status, 403);
  assert.equal((await fin('GET', '/pending', outsider)).status, 403);
  const a = await fin('GET', '/pending', accounts);
  assert.equal(a.status, 200);
  assert.equal(a.body.items[0].canDecide, false);
  const q = await fin('GET', '/pending', fh);
  assert.equal(q.status, 200);
  assert.equal(q.body.items.length, 1);
  const row = q.body.items[0];
  assert.equal(row.title, 'Bridal editorial');
  assert.deepEqual([row.asked, row.vendorsTotal, row.otherTotal, row.isChange, row.canDecide], [32000, 22000, 10000, false, true]);
  assert.deepEqual(row.vendors[0], { name: 'Lens & Light', type: 'Photographer', service: 'Stills', amount: 22000 });
  assert.equal(row.lines.length, 3);
  assert.equal((await fin('POST', `/${S.shoot}/decision`, accounts, { decision: 'approve' })).status, 403);
  assert.equal((await fin('POST', `/${S.shoot}/decision`, staff, { decision: 'approve' })).status, 403);
});

await check('a decision on an amount that changed meanwhile is refused; approving more than asked is refused', async () => {
  const stale = await fin('POST', `/${S.shoot}/decision`, fh, { decision: 'approve', seen: 27500 });
  assert.equal(stale.status, 409);
  assert.match(stale.body.message, /changed while you were looking — it is now ₹32,000/);
  assert.equal((await fin('POST', `/${S.shoot}/decision`, fh, { decision: 'approve', amount: 40000, seen: 32000 })).status, 400);
});

await check('sent back: the team is told what to change; the shoot is still held; sent again after the change', async () => {
  const r = await fin('POST', `/${S.shoot}/decision`, fh, { decision: 'return', note: 'Travel is too high — share a cab', seen: 32000 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.cost.state, 'returned');
  assert.equal(r.body.cost.decision.approved, false);
  const told = await notes('shoot_cost_decision', staff);
  assert.equal(told.length, 1);
  assert.match(told[0].body, /Travel is too high — share a cab\. Change the cost and send it again/);
  assert.match(told[0].link, /tab=planner&shoot=/);
  assert.equal((await fin('GET', '/pending', fh)).body.items.length, 0, 'out of the queue');
  assert.match((await pf('PUT', `/shoots/${S.shoot}`, boss, { status: 'in_production' })).body.message, /sent the shoot's cost back — Travel is too high/);
  assert.equal((await fin('POST', `/${S.shoot}/decision`, fh, { decision: 'approve' })).status, 409, 'not waiting any more');
  await pf('PUT', `/shoots/${S.shoot}/cost`, staff, { costLines: [{ category: 'studio', amount: 6000 }, { category: 'food', amount: 1500 }, { category: 'travel', amount: 1000 }] });
  assert.equal((await pf('POST', `/shoots/${S.shoot}/cost/request`, staff, {})).status, 200);
});

await check('approved for less than asked: the shoot may go into production; the cost reads as over the approved amount', async () => {
  const r = await fin('POST', `/${S.shoot}/decision`, fh, { decision: 'approve', amount: 28000, note: 'Keep food within ₹1,000', seen: 30500 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.cost.approved, 28000);
  assert.equal(r.body.cost.state, 'over');
  assert.equal(r.body.cost.mayProduce, true);
  const told = (await notes('shoot_cost_decision', staff)).at(-1);
  assert.match(told.body, /₹28,000 approved of the ₹30,500 asked — Keep food within ₹1,000\. The shoot can go into production/);
  const moved = await pf('PUT', `/shoots/${S.shoot}`, boss, { status: 'in_production' });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
});

await check('after approval: a rise needs a reason; the approved amount stays the limit while the change waits', async () => {
  await pf('PUT', `/shoots/${S.shoot}/cost`, staff, { costLines: [{ category: 'studio', amount: 6000 }, { category: 'food', amount: 1500 }, { category: 'travel', amount: 1000 }, { category: 'equipment', label: 'Drone', amount: 4000 }] });
  const noWhy = await pf('POST', `/shoots/${S.shoot}/cost/request`, staff, {});
  assert.equal(noWhy.status, 400);
  assert.match(noWhy.body.message, /Say why the cost went up/);
  const r = await pf('POST', `/shoots/${S.shoot}/cost/request`, staff, { reason: 'The client wants aerial shots' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.cost.history[0].action, 'changed');
  assert.equal(r.body.cost.approved, 28000);
  const row = (await fin('GET', '/pending', fh)).body.items[0];
  assert.deepEqual([row.isChange, row.approved, row.asked, row.changeReason, row.inProduction], [true, 28000, 34500, 'The client wants aerial shots', true]);
  assert.match((await notes('shoot_cost_request', fh)).at(-1).title, /Shoot cost change waiting/);
  // moving on between production stages is never held by a waiting change
  assert.equal((await pf('PUT', `/shoots/${S.shoot}`, boss, { status: 'post_production' })).status, 200);
});

await check('nobody decides a cost they sent themselves — an administrator can', async () => {
  const own = await login('FH2', 'finance_head', 'Accounts');
  const s = await pf('POST', '/shoots', boss, { title: 'Festive campaign', shootDate: addDays(today, 6), vendors: [{ vendorId: S.vendor, service: 'Stills', amount: 9000 }] });
  S.festive = s.body.id;
  // the finance head who sent it (through the shoot's Marketing route they cannot reach, so set it as if they had)
  const MarketingShoot = mongoose.model('MarketingShoot');
  await MarketingShoot.updateOne({ _id: S.festive }, { $set: { costStatus: 'pending', costRequested: 9000, costRequestedBy: own.id, costRequestedByName: 'FH2' } });
  const q = (await fin('GET', '/pending', own)).body.items.find((i) => i.id === S.festive);
  assert.equal(q.canDecide, false);
  assert.equal((await fin('POST', `/${S.festive}/decision`, own, { decision: 'approve' })).status, 403);
  assert.equal((await fin('GET', '/pending', fh)).body.items.find((i) => i.id === S.festive).canDecide, true);
  assert.equal((await fin('POST', `/${S.festive}/decision`, admin, { decision: 'approve' })).status, 200);
});

await check('a cost brought to nothing while waiting withdraws the request; a cancelled shoot leaves the queue', async () => {
  const s = await pf('POST', '/shoots', staff, { title: 'Temple set test', shootDate: addDays(today, 8) });
  await pf('PUT', `/shoots/${s.body.id}/cost`, staff, { costLines: [{ category: 'props', amount: 2000 }] });
  await pf('POST', `/shoots/${s.body.id}/cost/request`, staff, {});
  const w = await pf('PUT', `/shoots/${s.body.id}/cost`, staff, { costLines: [] });
  assert.equal(w.body.cost.state, 'none');
  assert.equal(w.body.cost.history[0].action, 'withdrawn');
  await pf('PUT', `/shoots/${s.body.id}/cost`, staff, { costLines: [{ category: 'props', amount: 2000 }] });
  await pf('POST', `/shoots/${s.body.id}/cost/request`, staff, {});
  assert.ok((await fin('GET', '/pending', fh)).body.items.some((i) => i.id === s.body.id));
  await pf('PUT', `/shoots/${s.body.id}`, boss, { status: 'cancelled' });
  assert.equal((await fin('GET', '/pending', fh)).body.items.some((i) => i.id === s.body.id), false);
  assert.equal((await fin('POST', `/${s.body.id}/decision`, fh, { decision: 'approve' })).status, 409);
  assert.equal((await pf('PUT', `/shoots/${s.body.id}/cost`, staff, { costLines: [] })).status, 409, 'cancelled: no cost planning');
});

await check('work logged before approval is kept, but moves the shoot no further than Pre-production (audit CP-6)', async () => {
  const s = await pf('POST', '/shoots', staff, { title: 'Logged early', shootDate: addDays(today, 1), vendors: [{ vendorId: S.vendor, service: 'Stills', amount: 5000 }] });
  const member = await MarketingTeamMember.create({ name: 'Preethi', shortName: 'PR', email: 'p-log@e2e.test' });
  await MarketingActivity.create({ memberId: member._id, entryDate: today, workedOn: 'Shot the stills', shootId: s.body.id, shootStage: 'production', status: 'completed', loggedAt: new Date() });
  await syncShootFromLogs(s.body.id);
  const d = await shootOf(s.body.id);
  assert.equal(d.status, 'pre_production');
  assert.equal(d.cost.unapprovedProduction, false);
  assert.ok(d.milestones.find((m) => m.key === 'production')?.doneAt, 'the logged milestone still counts');
  // the planner rows say where the cost stands
  const list = await pf('GET', `/shoots?from=${addDays(today, -5)}&to=${addDays(today, 20)}&limit=50`, staff);
  const row = list.body.items.find((i) => i.id === s.body.id);
  assert.deepEqual([row.costState, row.costTotal], ['draft', 5000]);
});

console.log(`\n${pass} passed, ${failures.length} failed`);
await mongoose.connection.dropDatabase();
await mongoose.disconnect();
server.close();
process.exit(failures.length ? 1 : 0);
