// The audit log, bot clients and login, alerts, lead upsert and availability — through the real routers and a real MongoDB. Skipped unless a
// test database is given:
//   AGENT_TEST_MONGO_URI=mongodb://127.0.0.1:27018/nizan_agent_test node --test tests/agentBot.db.test.js
// It refuses (fails loudly) any database that is not on this machine or whose name does not contain "test". It clears only the agent
// collections and the rows it made itself (its own test users, leads on its own test phone numbers, its own test bookings and dates).
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const uri = process.env.AGENT_TEST_MONGO_URI;
const skip = uri ? false : 'AGENT_TEST_MONGO_URI is not set';
if (uri && !/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[^/?]*test[^/?]*(\?.*)?$/i.test(uri)) {
  throw new Error('Refusing to run: the database must be on this machine (127.0.0.1 or localhost) and its name must contain "test".');
}

// Throwaway values for this test run only (set before the app code is loaded, which reads them).
process.env.JWT_SECRET = 'test-only-secret-not-used-anywhere-else';
process.env.BOT_RATE_LIMIT_MAX = '8';
process.env.BOT_LOGIN_MAX = '4';

const TEST_PHONES = /^90000000\d\d$/; // sample numbers made for these tests; nothing real
const TEST_EMAIL = /@agent-bot-test\.example$/;

let mongoose, jwt, server, base;
let M = {}; // models
let svc = {};
let limiters;
let util;
const users = {};

const api = async (method, path, { token, body } = {}) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json, headers: res.headers };
};

const staffToken = (u) => jwt.sign({ id: String(u._id) }, process.env.JWT_SECRET, { expiresIn: '1h' });

const makeClient = async (scopes = ['leads:write', 'availability:read', 'alerts:write']) => {
  const r = await api('POST', '/api/agent-bot-clients', { token: users.adminToken, body: { name: 'Test bot', scopes } });
  assert.equal(r.status, 201);
  const login = await api('POST', '/api/bot/login', { body: { clientId: r.body.client.id, secret: r.body.secret } });
  assert.equal(login.status, 200);
  return { id: r.body.client.id, secret: r.body.secret, token: login.body.token };
};

const auditRows = (filter = {}) => M.AgentAuditLog.find(filter).sort({ at: 1 }).lean();

before(async () => {
  if (skip) return;
  mongoose = (await import('mongoose')).default;
  jwt = (await import('jsonwebtoken')).default;
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  const express = (await import('express')).default;
  const names = ['AgentAuditLog', 'AgentBotClient', 'AgentAlert', 'AgentSettings', 'AgentSettingsChange', 'Lead', 'User', 'Booking', 'SlotCapacity', 'SlotHold', 'BlockedDate'];
  for (const n of names) M[n] = (await import(`../models/${n}.js`)).default;
  svc.settings = await import('../services/agentSettings.js');
  limiters = await import('../middleware/botAuthMiddleware.js');
  util = { slots: await import('../utils/slots.js'), ist: await import('../utils/istDate.js') };

  const app = express();
  app.use(express.json());
  app.use('/api/agent-settings', (await import('../routes/agentSettingsRoutes.js')).default);
  app.use('/api/agent-audit', (await import('../routes/agentAuditRoutes.js')).default);
  app.use('/api/agent-alerts', (await import('../routes/agentAlertRoutes.js')).default);
  app.use('/api/agent-bot-clients', (await import('../routes/agentBotClientRoutes.js')).default);
  app.use('/api/bot', (await import('../routes/botRoutes.js')).default);
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;

  await M.User.deleteMany({ email: TEST_EMAIL });
  for (const role of ['admin', 'manager', 'sales_manager', 'sales']) {
    users[role] = await M.User.create({ name: `Test ${role}`, email: `${role}@agent-bot-test.example`, password: 'test-password-1', role });
    users[`${role}Token`] = staffToken(users[role]);
  }
});

const clean = async () => {
  await M.AgentAuditLog.collection.deleteMany({}); // the model refuses deletes on purpose; this is the test database only
  await M.AgentBotClient.deleteMany({});
  await M.AgentAlert.deleteMany({});
  await M.AgentSettings.deleteMany({});
  await M.AgentSettingsChange.deleteMany({});
  await M.Lead.deleteMany({ phone: TEST_PHONES });
  await M.Booking.collection.deleteMany({ bookingNumber: /^TEST-BOT-/ });
  await M.SlotCapacity.deleteMany({ note: 'agent bot test' });
  await M.BlockedDate.deleteMany({ reason: 'agent bot test' });
  await M.SlotHold.deleteMany({ clientUserId: new mongoose.Types.ObjectId('64b0000000000000000000ff') });
  limiters.apiLimiter.reset();
  limiters.loginLimiter.reset();
  limiters.loginIpLimiter.reset();
};

beforeEach(async () => {
  if (skip) return;
  await clean();
});

after(async () => {
  if (skip) return;
  await clean();
  await M.User.deleteMany({ email: TEST_EMAIL });
  await new Promise((r) => server.close(r));
  await mongoose.disconnect();
});

// ── audit log ───────────────────────────────────────────────────────────────

test('the audit log is append-only: an entry can be added, never changed or removed', { skip }, async () => {
  const row = await M.AgentAuditLog.create({ actorType: 'system', action: 'test.entry', summary: 'x' });
  await assert.rejects(M.AgentAuditLog.updateOne({ _id: row._id }, { $set: { summary: 'y' } }), /append-only/);
  await assert.rejects(M.AgentAuditLog.findOneAndUpdate({ _id: row._id }, { summary: 'y' }), /append-only/);
  await assert.rejects(M.AgentAuditLog.deleteOne({ _id: row._id }), /append-only/);
  await assert.rejects(M.AgentAuditLog.deleteMany({}), /append-only/);
  const again = await M.AgentAuditLog.findById(row._id);
  again.summary = 'changed';
  await assert.rejects(again.save(), /append-only/);
  assert.equal((await M.AgentAuditLog.findById(row._id).lean()).summary, 'x');
});

test('settings changes, stop and resume write to the audit log, refused ones too', { skip }, async () => {
  const t = users.adminToken;
  const bad = await api('PUT', '/api/agent-settings', { token: t, body: { changes: { lockMinutes: 1 }, reason: 'x' } });
  assert.equal(bad.status, 400);
  const ok = await api('PUT', '/api/agent-settings', { token: t, body: { changes: { bookingWindowDays: { bangalore: 117 } }, reason: 'management reduced the buffer' } });
  assert.equal(ok.status, 200);
  assert.equal((await api('POST', '/api/agent-settings/stop', { token: t, body: { functions: ['sales'], reason: 'drill' } })).status, 200);
  assert.equal((await api('POST', '/api/agent-settings/resume', { token: t, body: { functions: 'all', reason: 'drill over' } })).status, 200);

  const rows = await auditRows();
  assert.deepEqual(rows.map((r) => `${r.action}:${r.result}`), ['settings.update:refused', 'settings.update:ok', 'settings.stop:ok', 'settings.resume:ok']);
  assert.equal(rows[1].actorType, 'staff');
  assert.equal(rows[1].actorName, 'Test admin');
  assert.match(rows[1].summary, /bookingWindowDays\.bangalore 120 -> 117/);
  assert.match(rows[1].summary, /management reduced the buffer/);
});

test('GET /api/agent-audit: admin and manager read it, others cannot; filters and the limit work; there is no way to change it', { skip }, async () => {
  for (let i = 0; i < 3; i += 1) await M.AgentAuditLog.create({ actorType: i === 0 ? 'bot' : 'staff', action: i === 0 ? 'bot.login' : 'settings.update', summary: `n${i}`, at: new Date(2026, 0, i + 1) });
  assert.equal((await api('GET', '/api/agent-audit')).status, 401);
  assert.equal((await api('GET', '/api/agent-audit', { token: users.salesToken })).status, 403);
  assert.equal((await api('GET', '/api/agent-audit', { token: users.sales_managerToken })).status, 403);
  const all = await api('GET', '/api/agent-audit', { token: users.managerToken });
  assert.equal(all.status, 200);
  assert.deepEqual(all.body.items.map((i) => i.summary), ['n2', 'n1', 'n0']); // newest first
  assert.deepEqual(Object.keys(all.body.items[0]).sort(), ['action', 'actorId', 'actorName', 'actorType', 'at', 'id', 'ip', 'result', 'summary', 'targetId', 'targetType']);
  assert.equal((await api('GET', '/api/agent-audit?actorType=bot', { token: users.adminToken })).body.items.length, 1);
  assert.equal((await api('GET', '/api/agent-audit?action=settings.update&limit=1', { token: users.adminToken })).body.items.length, 1);
  assert.equal((await api('GET', `/api/agent-audit?before=${new Date(2026, 0, 3).toISOString()}`, { token: users.adminToken })).body.items.length, 2);
  for (const m of ['PUT', 'PATCH', 'DELETE', 'POST']) {
    const r = await api(m, `/api/agent-audit/${all.body.items[0].id}`, { token: users.adminToken, body: {} });
    assert.equal(r.status, 404, m);
  }
});

// ── bot clients and login ───────────────────────────────────────────────────

test('a bot client: the secret is shown once and only its hash is stored; the list never shows it; admin only', { skip }, async () => {
  assert.equal((await api('POST', '/api/agent-bot-clients', { token: users.managerToken, body: { name: 'x', scopes: ['leads:write'] } })).status, 401);
  assert.equal((await api('POST', '/api/agent-bot-clients', { token: users.adminToken, body: { name: 'Bad', scopes: ['everything'] } })).status, 400);
  const r = await api('POST', '/api/agent-bot-clients', { token: users.adminToken, body: { name: 'WhatsApp agent', scopes: ['leads:write', 'alerts:write'] } });
  assert.equal(r.status, 201);
  assert.match(r.body.secret, /^nzb_/);
  const stored = await M.AgentBotClient.findById(r.body.client.id).select('+secretHash').lean();
  assert.match(stored.secretHash, /^\$2[aby]\$/);
  assert.ok(!JSON.stringify(stored).includes(r.body.secret));
  const list = await api('GET', '/api/agent-bot-clients', { token: users.adminToken });
  assert.equal(list.body.items.length, 1);
  assert.ok(!JSON.stringify(list.body).includes(r.body.secret));
  assert.ok(!JSON.stringify(list.body).includes('secretHash'));
  const audit = await auditRows({ action: 'bot_client.create' });
  assert.equal(audit.length, 2); // the refused one and the good one
  assert.ok(!JSON.stringify(audit).includes(r.body.secret));
});

test('login: a good secret gives a short-lived bot token; a wrong secret, an unknown client and a disabled client all get the same refusal', { skip }, async () => {
  const c = await makeClient();
  const decoded = jwt.decode(c.token);
  assert.equal(decoded.typ, 'bot');
  assert.ok(decoded.exp - decoded.iat <= 3600);
  const login = await api('POST', '/api/bot/login', { body: { clientId: c.id, secret: c.secret } });
  assert.equal(login.body.expiresInSeconds, 900);

  const wrong = await api('POST', '/api/bot/login', { body: { clientId: c.id, secret: 'nzb_wrong' } });
  const unknown = await api('POST', '/api/bot/login', { body: { clientId: '64b0000000000000000000aa', secret: c.secret } });
  const junk = await api('POST', '/api/bot/login', { body: { clientId: 'not-an-id', secret: c.secret } });
  assert.deepEqual([wrong.status, unknown.status, junk.status], [401, 401, 401]);
  assert.deepEqual(wrong.body, unknown.body);

  assert.equal((await api('POST', `/api/agent-bot-clients/${c.id}/disable`, { token: users.adminToken })).status, 200);
  assert.equal((await api('POST', '/api/bot/login', { body: { clientId: c.id, secret: c.secret } })).status, 401);
  assert.equal((await api('POST', '/api/bot/alerts', { token: c.token, body: {} })).status, 401); // a token already issued stops working too

  const logins = await auditRows({ action: 'bot.login' });
  assert.deepEqual(logins.map((r) => r.result), ['ok', 'ok', 'refused', 'refused', 'refused', 'refused']);
  assert.ok(!JSON.stringify(logins).includes(c.secret));
});

test('login tries are limited per client and answered 429 with Retry-After', { skip }, async () => {
  const body = { clientId: '64b0000000000000000000bb', secret: 'nzb_guess' };
  for (let i = 0; i < 4; i += 1) assert.equal((await api('POST', '/api/bot/login', { body })).status, 401);
  const r = await api('POST', '/api/bot/login', { body });
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers.get('retry-after')) >= 1);
});

test('token types never cross: a staff token does not open the bot API and a bot token does not open any staff route', { skip }, async () => {
  const c = await makeClient();
  assert.equal((await api('POST', '/api/bot/alerts', { token: users.adminToken, body: { kind: 'system', severity: 'normal', title: 't' } })).status, 401);
  assert.equal((await api('GET', '/api/bot/availability', { token: users.adminToken })).status, 401);
  assert.equal((await api('GET', '/api/bot/availability')).status, 401);
  for (const path of ['/api/agent-settings', '/api/agent-audit', '/api/agent-alerts', '/api/agent-bot-clients']) {
    assert.equal((await api('GET', path, { token: c.token })).status, 401, path);
  }
  assert.equal((await api('PUT', '/api/agent-settings', { token: c.token, body: { changes: { lockMinutes: 12 }, reason: 'sneaky' } })).status, 401);
  assert.equal((await M.AgentSettingsChange.countDocuments()), 0);
});

test('a client may only use the scopes it was given', { skip }, async () => {
  const c = await makeClient(['alerts:write']);
  assert.equal((await api('POST', '/api/bot/leads/upsert', { token: c.token, body: { phone: '9000000001', source: 'WhatsApp' } })).status, 403);
  assert.equal((await api('GET', '/api/bot/availability?date=2030-01-01', { token: c.token })).status, 403);
  assert.equal((await api('POST', '/api/bot/alerts', { token: c.token, body: { kind: 'system', severity: 'normal', title: 'ok' } })).status, 201);
});

test('calls are limited per client: the next one is 429 with Retry-After, and another client is not affected', { skip }, async () => {
  const a = await makeClient();
  const b = await makeClient();
  limiters.apiLimiter.reset();
  for (let i = 0; i < 8; i += 1) assert.equal((await api('GET', '/api/bot/availability', { token: a.token })).status, 200);
  const r = await api('GET', '/api/bot/availability', { token: a.token });
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers.get('retry-after')) >= 1);
  assert.equal((await api('GET', '/api/bot/availability', { token: b.token })).status, 200);
});

// ── alerts ──────────────────────────────────────────────────────────────────

const raise = (c, extra = {}) =>
  api('POST', '/api/bot/alerts', { token: c.token, body: { kind: 'payment_conflict', severity: 'urgent', title: 'Payment for a taken date', detail: 'test alert', market: 'bangalore', ...extra } });

test('the bot raises an alert; staff list it with counts, open it, acknowledge it and resolve it with a note; every action is audited', { skip }, async () => {
  const c = await makeClient();
  const made = await raise(c);
  assert.equal(made.status, 201);
  assert.equal(made.body.status, 'open');
  assert.equal(made.body.timeline[0].action, 'raised');
  assert.equal((await raise(c, { kind: 'bogus' })).status, 400);
  await raise(c, { kind: 'ad_rejected', severity: 'normal', title: 'Ad rejected' });

  assert.equal((await api('GET', '/api/agent-alerts')).status, 401);
  assert.equal((await api('GET', '/api/agent-alerts', { token: users.salesToken })).status, 403);
  const list = await api('GET', '/api/agent-alerts', { token: users.sales_managerToken });
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.counts, { open: 2, acknowledged: 0, resolved: 0 });
  assert.equal(list.body.items[0].severity, 'urgent'); // urgent first within open
  assert.equal((await api('GET', '/api/agent-alerts?kind=ad_rejected', { token: users.adminToken })).body.items.length, 1);

  const id = made.body.id;
  const ack = await api('POST', `/api/agent-alerts/${id}/acknowledge`, { token: users.managerToken, body: { note: 'looking at it' } });
  assert.equal(ack.status, 200);
  assert.equal(ack.body.status, 'acknowledged');
  assert.ok(ack.body.acknowledgedAt);
  assert.equal(ack.body.timeline.at(-1).by, 'Test manager');
  assert.equal((await api('POST', `/api/agent-alerts/${id}/acknowledge`, { token: users.managerToken, body: {} })).status, 409);

  assert.equal((await api('POST', `/api/agent-alerts/${id}/resolve`, { token: users.managerToken, body: { resolution: 'moved_date' } })).status, 400); // no note
  assert.equal((await api('POST', `/api/agent-alerts/${id}/resolve`, { token: users.managerToken, body: { note: 'ok fine', resolution: 'wire_money' } })).status, 400);
  const done = await api('POST', `/api/agent-alerts/${id}/resolve`, { token: users.managerToken, body: { note: 'Moved the bride to the next day', resolution: 'refund_requested' } });
  assert.equal(done.status, 200);
  assert.equal(done.body.status, 'resolved');
  assert.equal(done.body.resolution, 'refund_requested');
  assert.ok(done.body.resolvedAt);
  assert.equal((await api('POST', `/api/agent-alerts/${id}/resolve`, { token: users.managerToken, body: { note: 'again', resolution: 'no_action' } })).status, 409);

  const one = await api('GET', `/api/agent-alerts/${id}`, { token: users.adminToken });
  // step 3: resolving with refund_requested also adds the 'refund_requested' entry (contract section f)
  assert.deepEqual(one.body.timeline.map((t) => t.action), ['raised', 'acknowledged', 'resolved', 'refund_requested']);
  assert.equal((await api('GET', '/api/agent-alerts/64b0000000000000000000cc', { token: users.adminToken })).status, 404);
  assert.deepEqual((await api('GET', '/api/agent-alerts', { token: users.adminToken })).body.counts, { open: 1, acknowledged: 0, resolved: 1 });

  const actions = (await auditRows()).map((r) => `${r.action}:${r.result}`).filter((a) => a.startsWith('alert.') || a.startsWith('bot.alerts'));
  assert.deepEqual(actions, [
    'bot.alerts.raise:ok', 'bot.alerts.raise:refused', 'bot.alerts.raise:ok',
    'alert.acknowledge:ok', 'alert.acknowledge:refused', 'alert.resolve:refused', 'alert.resolve:refused', 'alert.resolve:ok', 'alert.refund_request:ok', 'alert.resolve:refused',
  ]);
});

// ── lead upsert ─────────────────────────────────────────────────────────────

const upsert = (c, body) => api('POST', '/api/bot/leads/upsert', { token: c.token, body });
const count = (phone = '9000000001') => M.Lead.countDocuments({ phone: new RegExp(`${phone}$`) });

test('upsert creates a lead from the fields, then finds it again by phone however it is typed: no duplicate', { skip }, async () => {
  const c = await makeClient();
  const first = await upsert(c, { phone: '+91 90000 00001', name: 'Test Bride (sample)', source: 'WhatsApp (Organic)', market: 'bangalore', location: 'Indiranagar', eventDate: '2027-11-14', language: 'Kannada', remarks: 'asked about a trial', externalId: 'wa-sample-1' });
  assert.equal(first.status, 200);
  assert.equal(first.body.created, true);
  assert.equal(first.body.lead.phone, '9000000001');
  assert.equal(first.body.lead.status, 'New');
  assert.equal(first.body.lead.eventDate, '2027-11-14');
  const row = await M.Lead.findById(first.body.lead.id).lean();
  assert.equal(row.origin, 'whatsapp');
  assert.equal(row.location, 'Indiranagar');
  assert.equal(row.remarks, 'asked about a trial');
  assert.equal(row.createdByName, 'AI bot (Test bot)');
  assert.ok(row.enquiryDate);
  assert.equal(row.eventDate, null); // the converted booking's date is left to the CRM

  for (const phone of ['9000000001', '919000000001', '09000000001', '90000-00001']) {
    const again = await upsert(c, { phone, source: 'WhatsApp (Organic)' });
    assert.equal(again.body.created, false, phone);
    assert.equal(again.body.lead.id, first.body.lead.id);
  }
  assert.equal(await count(), 1);
});

test('upsert is idempotent and only ever adds: no lowered status, no overwritten staff edit, a remark once', { skip }, async () => {
  const c = await makeClient();
  const made = await upsert(c, { phone: '9000000002', source: 'WhatsApp', remarks: 'first ask' });
  assert.equal(made.body.lead.name, 'Unknown (AI chat)');
  await M.Lead.updateOne({ _id: made.body.lead.id }, { $set: { status: 'Follow-up', name: 'Named by staff', location: 'Whitefield' } });

  const body = { phone: '9000000002', name: 'Bot Name', source: 'Instagram', location: 'Indiranagar', remarks: 'second ask', status: 'Contacted' };
  const a = await upsert(c, body);
  const b = await upsert(c, body);
  assert.equal(a.body.created, false);
  assert.equal(a.body.lead.status, 'Follow-up'); // Contacted is below Follow-up
  const row = await M.Lead.findById(made.body.lead.id).lean();
  assert.equal(row.name, 'Named by staff');
  assert.equal(row.location, 'Whitefield');
  assert.equal(row.source, 'WhatsApp'); // the first source is kept
  assert.equal(row.remarks, 'first ask\nsecond ask'); // added once, though sent twice
  assert.equal(b.body.lead.id, a.body.lead.id);
  assert.equal(await count('9000000002'), 1);
  const bots = row.auditLog.filter((e) => e.action.startsWith('bot_'));
  assert.deepEqual(bots.map((e) => e.action), ['bot_created', 'bot_updated']); // the repeat added no entry

  const up = await upsert(c, { phone: '9000000002', source: 'WhatsApp', status: 'Qualified' });
  assert.equal(up.body.lead.status, 'Follow-up'); // Qualified is also below Follow-up
  await M.Lead.updateOne({ _id: made.body.lead.id }, { $set: { status: 'Contacted' } });
  assert.equal((await upsert(c, { phone: '9000000002', source: 'WhatsApp', status: 'Qualified' })).body.lead.status, 'Qualified'); // raised
});

test('upsert refuses a bad phone, a missing source or a bad date, and writes nothing', { skip }, async () => {
  const c = await makeClient();
  for (const body of [{ phone: '12345', source: 'WhatsApp' }, { phone: '9000000003' }, { phone: '9000000003', source: 'WhatsApp', eventDate: '2027-02-30' }, { phone: '9000000003', source: 'WhatsApp', status: 'Converted' }]) {
    assert.equal((await upsert(c, body)).status, 400, JSON.stringify(body));
  }
  assert.equal(await count('9000000003'), 0);
  assert.equal((await auditRows({ action: 'bot.leads.upsert', result: 'refused' })).length, 4);
});

test('five calls for the same new number at the same moment make one lead', { skip }, async () => {
  const c = await makeClient();
  const all = await Promise.all(Array.from({ length: 5 }, () => upsert(c, { phone: '9000000004', source: 'WhatsApp' })));
  assert.equal(all.filter((r) => r.body.created).length, 1);
  assert.equal(await count('9000000004'), 1);
});

test('every upsert is audited with who, what and the lead', { skip }, async () => {
  const c = await makeClient();
  const r = await upsert(c, { phone: '9000000005', source: 'WhatsApp', externalId: 'wa-sample-5' });
  await upsert(c, { phone: '9000000005', source: 'WhatsApp' });
  const rows = await auditRows({ action: 'bot.leads.upsert' });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].actorType, 'bot');
  assert.equal(rows[0].actorName, 'Test bot');
  assert.equal(rows[0].targetId, r.body.lead.id);
  assert.match(rows[0].summary, /Created lead 9000000005 \[wa-sample-5\]/);
  assert.match(rows[1].summary, /No change to lead/);
});

// ── availability ────────────────────────────────────────────────────────────

const today = () => util.ist.todayIst();
const farDay = () => util.ist.addDays(today(), 200);
const nearDay = () => util.ist.addDays(today(), 10);
const dayRow = (ymd) => util.slots.dayKey(`${ymd}T00:00:00+05:30`);
const avail = (c, qs) => api('GET', `/api/bot/availability?${qs}`, { token: c.token });

test('a far date is the AI\'s and bookable with its free places; a near date goes to sales; no date means ask for it', { skip }, async () => {
  const c = await makeClient();
  await M.SlotCapacity.create({ date: dayRow(farDay()), morning: 2, evening: 1, note: 'agent bot test' });
  const far = await avail(c, `date=${farDay()}&market=bangalore`);
  assert.equal(far.status, 200);
  assert.deepEqual(far.body, { date: farDay(), bookable: true, reason: 'inside_ai_window', freeCapacity: 3, route: 'ai' });

  const near = await avail(c, `date=${nearDay()}&market=bangalore`);
  assert.equal(near.body.route, 'sales');
  assert.equal(near.body.bookable, false);
  assert.equal(near.body.reason, 'short_notice');

  const none = await avail(c, 'market=chennai');
  assert.deepEqual(none.body, { date: '', bookable: false, reason: 'missing_date', freeCapacity: null, route: 'ask_date' });
  assert.equal((await avail(c, 'date=2027-02-30')).status, 400);
  assert.equal((await avail(c, `date=${farDay()}&market=mars`)).status, 400);
});

test('the window is the market\'s setting: lowering Bangalore\'s to 30 days makes a 45-day date the AI\'s there, not in Chennai', { skip }, async () => {
  const c = await makeClient();
  await svc.settings.saveAgentSettings({ bookingWindowDays: { bangalore: 30 } }, users.admin, 'test the window');
  const d = util.ist.addDays(today(), 45);
  assert.equal((await avail(c, `date=${d}&market=bangalore`)).body.route, 'ai');
  assert.equal((await avail(c, `date=${d}&market=chennai`)).body.route, 'sales');
});

test('a full day, a blocked day and a held place all show as not bookable; nothing is reserved or booked by asking', { skip }, async () => {
  const c = await makeClient();
  const full = util.ist.addDays(today(), 210);
  const blocked = util.ist.addDays(today(), 211);
  const held = util.ist.addDays(today(), 212);
  await M.SlotCapacity.create([
    { date: dayRow(full), morning: 1, evening: 1, note: 'agent bot test' },
    { date: dayRow(held), morning: 1, evening: 0, note: 'agent bot test' },
  ]);
  await M.Booking.collection.insertMany(['a', 'b'].map((n) => ({ bookingNumber: `TEST-BOT-${n}`, bookingDate: new Date(`${full}T00:00:00+05:30`), eventSlot: 'Morning', status: 'confirmed' })));
  await M.Booking.collection.insertOne({ bookingNumber: 'TEST-BOT-c', bookingDate: new Date(`${full}T00:00:00+05:30`), eventSlot: 'Morning', status: 'cancelled' }); // does not count
  await M.BlockedDate.create({ date: dayRow(blocked), reason: 'agent bot test', active: true });
  await M.SlotHold.collection.insertOne({ date: new Date(`${held}T00:00:00+05:30`), dateStr: held, slot: 'Morning', clientUserId: new mongoose.Types.ObjectId('64b0000000000000000000ff'), packageId: null, expiresAt: new Date(Date.now() + 600000), status: 'active' });

  const bookingsBefore = await M.Booking.estimatedDocumentCount();
  const holdsBefore = await M.SlotHold.estimatedDocumentCount();
  assert.deepEqual((await avail(c, `date=${full}`)).body, { date: full, bookable: false, reason: 'day_full', freeCapacity: 0, route: 'ai' });
  assert.deepEqual((await avail(c, `date=${blocked}`)).body, { date: blocked, bookable: false, reason: 'date_blocked', freeCapacity: 0, route: 'ai' });
  assert.deepEqual((await avail(c, `date=${held}`)).body, { date: held, bookable: false, reason: 'day_full', freeCapacity: 0, route: 'ai' });
  assert.equal(await M.Booking.estimatedDocumentCount(), bookingsBefore);
  assert.equal(await M.SlotHold.estimatedDocumentCount(), holdsBefore);

  const rows = await auditRows({ action: 'bot.availability.read' });
  assert.equal(rows.length, 3);
  assert.match(rows[0].summary, /not bookable \(day_full\)/);
});

test('availability is a read: the other verbs do not exist', { skip }, async () => {
  const c = await makeClient();
  for (const m of ['POST', 'PUT', 'DELETE']) assert.equal((await api(m, `/api/bot/availability?date=${farDay()}`, { token: c.token, body: {} })).status, 404, m);
});

// ── the stop switch ─────────────────────────────────────────────────────────

test('while sales is stopped, leads and availability are refused with 423 (and audited) but raising an alert still works; resume brings them back', { skip }, async () => {
  const c = await makeClient();
  await svc.settings.setStopped(['sales'], true, users.admin, 'wrong price seen');

  const lead = await upsert(c, { phone: '9000000006', source: 'WhatsApp' });
  const a = await avail(c, `date=${farDay()}`);
  assert.equal(lead.status, 423);
  assert.equal(a.status, 423);
  assert.equal(lead.body.code, 'AGENT_STOPPED');
  assert.match(lead.body.message, /stopped/);
  assert.equal(await count('9000000006'), 0);
  assert.equal((await raise(c)).status, 201);
  const refused = await auditRows({ result: 'refused', actorType: 'bot' });
  assert.deepEqual(refused.map((r) => r.action), ['bot.leads.upsert', 'bot.availability.read']);

  await svc.settings.setStopped(['marketing'], true, users.admin, 'also stop marketing'); // another function stopped changes nothing here
  await svc.settings.setStopped('all', false, users.admin, 'fixed');
  assert.equal((await upsert(c, { phone: '9000000006', source: 'WhatsApp' })).status, 200);
  assert.equal((await avail(c, `date=${farDay()}`)).status, 200);
});
