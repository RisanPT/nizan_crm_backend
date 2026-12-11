// The agent settings service, handlers and routes against a real MongoDB. Skipped unless a test database is given:
//   AGENT_TEST_MONGO_URI=mongodb://127.0.0.1:27018/nizan_agent_test node --test tests/agentSettings.db.test.js
// It refuses (fails loudly) any database that is not on this machine or whose name does not contain "test", and it clears only the two
// agent-settings collections.
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const uri = process.env.AGENT_TEST_MONGO_URI;
const skip = uri ? false : 'AGENT_TEST_MONGO_URI is not set';
if (uri && !/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[^/?]*test[^/?]*(\?.*)?$/i.test(uri)) {
  throw new Error('Refusing to run: the database must be on this machine (127.0.0.1 or localhost) and its name must contain "test".');
}

const admin = { _id: '64b000000000000000000001', name: 'Test Admin', role: 'admin' };
const res = () => {
  const r = { code: 200, body: null };
  r.status = (c) => ((r.code = c), r);
  r.json = (b) => ((r.body = b), r);
  return r;
};

let mongoose;
let svc;
let ctl;
let AgentSettings;
let AgentSettingsChange;

before(async () => {
  if (skip) return;
  mongoose = (await import('mongoose')).default;
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  svc = await import('../services/agentSettings.js');
  ctl = await import('../controllers/agentSettingsController.js');
  AgentSettings = (await import('../models/AgentSettings.js')).default;
  AgentSettingsChange = (await import('../models/AgentSettingsChange.js')).default;
});

beforeEach(async () => {
  if (skip) return;
  await AgentSettings.deleteMany({});
  await AgentSettingsChange.deleteMany({});
});

after(async () => {
  if (mongoose) await mongoose.disconnect();
});

test('an empty database gives the defaults', { skip }, async () => {
  const { settings } = await svc.loadAgentSettings();
  assert.equal(settings.bookingWindowDays.bangalore, 120);
  assert.equal(settings.quoteValidityDays, 3);
  assert.equal(settings.modes.sales.chennai, 'manual');
});

test('a change needs a reason; with one it is stored and its history row says who, from, to and why', { skip }, async () => {
  const noReason = await svc.saveAgentSettings({ bookingWindowDays: { bangalore: 117 } }, admin, '  ');
  assert.equal(noReason.ok, false);
  assert.equal((await svc.loadAgentSettings()).settings.bookingWindowDays.bangalore, 120);

  const r = await svc.saveAgentSettings({ bookingWindowDays: { bangalore: 117 } }, admin, 'management reduced the buffer');
  assert.equal(r.ok, true);
  assert.equal(r.changed, 1);
  assert.equal((await svc.loadAgentSettings()).settings.bookingWindowDays.bangalore, 117);
  const [row] = await svc.listAgentSettingsChanges();
  assert.equal(row.field, 'bookingWindowDays.bangalore');
  assert.equal(row.from, 120);
  assert.equal(row.to, 117);
  assert.equal(row.reason, 'management reduced the buffer');
  assert.equal(row.byName, 'Test Admin');
});

test('saving the same value again changes nothing and adds no history', { skip }, async () => {
  await svc.saveAgentSettings({ lockMinutes: 12 }, admin, 'longer lock');
  const again = await svc.saveAgentSettings({ lockMinutes: 12 }, admin, 'same again');
  assert.equal(again.ok, true);
  assert.equal(again.changed, 0);
  assert.equal((await svc.listAgentSettingsChanges()).length, 1);
});

test('one bad value refuses the whole patch and stores nothing', { skip }, async () => {
  const r = await svc.saveAgentSettings({ lockMinutes: 12, bookingWindowDays: { bangalore: 5 } }, admin, 'try');
  assert.equal(r.ok, false);
  assert.equal((await svc.loadAgentSettings()).settings.lockMinutes, 10);
  assert.equal((await svc.listAgentSettingsChanges()).length, 0);
});

test('the admin stop and resume are logged and switch a function to manual and back', { skip }, async () => {
  await svc.saveAgentSettings({ modes: { sales: { bangalore: 'automatic' } } }, admin, 'go live');
  const { effectiveMode } = await import('../utils/agentSettings.js');
  await svc.setStopped(['sales'], true, admin, 'wrong price seen');
  let { settings } = await svc.loadAgentSettings();
  assert.equal(settings.stopped.sales, true);
  assert.equal(effectiveMode(settings, 'sales', 'bangalore'), 'manual');
  assert.equal(settings.stopped.marketing, false);
  await svc.setStopped('all', false, admin, 'fixed');
  settings = (await svc.loadAgentSettings()).settings;
  assert.equal(effectiveMode(settings, 'sales', 'bangalore'), 'automatic');
  const fields = (await svc.listAgentSettingsChanges()).map((c) => `${c.field}:${c.to}`);
  assert.ok(fields.includes('stopped.sales:true'));
  assert.ok(fields.includes('stopped.sales:false'));
});

test('history is newest first and the limit is respected', { skip }, async () => {
  for (const n of [11, 12, 13]) await svc.saveAgentSettings({ lockMinutes: n }, admin, `to ${n}`);
  const rows = await svc.listAgentSettingsChanges(2);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].to, 13);
  assert.equal(rows[1].to, 12);
});

test('the handlers answer 400 with the reasons for a bad change, and 200 for a good one', { skip }, async () => {
  const bad = res();
  await ctl.updateSettings({ user: admin, body: { changes: { lockMinutes: 1 }, reason: 'x' } }, bad);
  assert.equal(bad.code, 400);
  assert.ok(bad.body.errors.length > 0);
  const good = res();
  await ctl.updateSettings({ user: admin, body: { changes: { lockMinutes: 15 }, reason: 'testing the lock' } }, good);
  assert.equal(good.code, 200);
  assert.equal(good.body.settings.lockMinutes, 15);
  const stop = res();
  await ctl.stopAgents({ user: admin, body: { functions: 'all', reason: 'drill' } }, stop);
  assert.equal(stop.body.settings.stopped.marketing, true);
});

test('only the write routes need the admin check; reading needs a signed-in user only', { skip }, async () => {
  const router = (await import('../routes/agentSettingsRoutes.js')).default;
  const routes = router.stack.filter((l) => l.route).map((l) => ({
    method: Object.keys(l.route.methods)[0].toUpperCase(),
    path: l.route.path,
    guards: l.route.stack.map((s) => s.handle.name),
  }));
  const find = (m, p) => routes.find((r) => r.method === m && r.path === p);
  for (const [m, p] of [['PUT', '/'], ['POST', '/stop'], ['POST', '/resume']]) assert.ok(find(m, p).guards.includes('admin'), `${m} ${p}`);
  for (const [m, p] of [['GET', '/'], ['GET', '/history']]) assert.ok(!find(m, p).guards.includes('admin'), `${m} ${p}`);
  assert.equal(router.stack[0].name, 'protect'); // every route is behind the sign-in check
});
