// Step 3 (router, handovers, conversations and drafts, reopen, reasons for not booking, alert duties, escalation, refunds) through the real
// routers and a real MongoDB. Skipped unless a test database is given:
//   AGENT_TEST_MONGO_URI=mongodb://127.0.0.1:27018/nizan_agent_test node --test tests/agentStep3.db.test.js
// It refuses (fails loudly) any database that is not on this machine or whose name does not contain "test". It clears only the agent
// collections and the rows it made itself (its own test users and leads on its own SAMPLE phone numbers).
// Every name, phone number, pincode and message below is SAMPLE data. The pincodes 111111, 2222xx and 333333 are made-up values for the
// service-area lookup (they are not real places); 555555 stands for "a pincode in no served area".
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// This file uses its OWN database on the same local test server (the given name plus "_step3"): the test files run side by side, and
// this one clears the bot clients, alerts, audit log and settings, which the other agent test files use too.
const given = process.env.AGENT_TEST_MONGO_URI;
const uri = given ? (given.includes("?") ? given.replace("?", "_step3?") : `${given}_step3`) : "";
const skip = uri ? false : 'AGENT_TEST_MONGO_URI is not set';
if (uri && !/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[^/?]*test[^/?]*(\?.*)?$/i.test(uri)) {
  throw new Error('Refusing to run: the database must be on this machine (127.0.0.1 or localhost) and its name must contain "test".');
}

process.env.JWT_SECRET = 'test-only-secret-not-used-anywhere-else';
process.env.BOT_RATE_LIMIT_MAX = '500';
process.env.BOT_LOGIN_MAX = '50';

const TEST_PHONES = /^90000000\d\d$/;
const TEST_EMAIL = /@agent-step3-test\.example$/;
const ALL_SCOPES = ['leads:write', 'availability:read', 'alerts:write', 'route:decide', 'leads:read', 'handovers:write', 'messages:write'];

let mongoose, jwt, server, base;
let M = {};
let limiters, ist, escalation;
const users = {};
let phoneSeq = 0;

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

const makeBot = async (scopes = ALL_SCOPES) => {
  const r = await api('POST', '/api/agent-bot-clients', { token: users.adminToken, body: { name: 'Test bot', scopes } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const login = await api('POST', '/api/bot/login', { body: { clientId: r.body.client.id, secret: r.body.secret } });
  assert.equal(login.status, 200);
  return { id: r.body.client.id, token: login.body.token };
};

const settings = (changes, reason = 'step 3 test') => api('PUT', '/api/agent-settings', { token: users.adminToken, body: { changes, reason } });
const hybrid = async () => {
  const r = await settings({ modes: { sales: { bangalore: 'hybrid', chennai: 'hybrid' } } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
};

const day = (n) => ist.addDays(ist.todayIst(), n);
const mkLead = (over = {}) => {
  phoneSeq += 1;
  return M.Lead.create({ name: 'Sample Meera Nair', phone: `90000000${String(phoneSeq).padStart(2, '0')}`, source: 'WhatsApp (Organic)', ...over });
};
const route = (bot, body) => api('POST', '/api/bot/route', { token: bot.token, body: { trigger: 'inbound_message', ...body } });
const far = { market: 'bangalore', pincode: '111111', eventDate: null };
const auditRows = (filter = {}) => M.AgentAuditLog.find(filter).sort({ at: 1 }).lean();
const actions = async () => (await auditRows()).map((r) => `${r.action}:${r.result}`);
const handoversOf = (leadId) => M.AgentHandover.find({ leadId }).sort({ createdAt: 1 }).lean();
const sampleHandover = async (bot, leadId, reason = 'asked_for_person') => {
  const r = await api('POST', '/api/bot/handovers', { token: bot.token, body: { leadId: String(leadId), reason, summary: 'The customer asked for a person (sample).', market: 'bangalore' } });
  assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
  return r.body.handover;
};

before(async () => {
  if (skip) return;
  mongoose = (await import('mongoose')).default;
  jwt = (await import('jsonwebtoken')).default;
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  const express = (await import('express')).default;
  const names = ['AgentAuditLog', 'AgentBotClient', 'AgentAlert', 'AgentSettings', 'AgentSettingsChange', 'Lead', 'User', 'AgentHandover', 'AgentMessage', 'ServiceArea', 'Notification', 'LeadActivity'];
  for (const n of names) M[n] = (await import(`../models/${n}.js`)).default;
  limiters = await import('../middleware/botAuthMiddleware.js');
  ist = await import('../utils/istDate.js');
  escalation = await import('../services/agentAlertEscalation.js');

  const app = express();
  app.use(express.json());
  app.use('/api/agent-settings', (await import('../routes/agentSettingsRoutes.js')).default);
  app.use('/api/agent-audit', (await import('../routes/agentAuditRoutes.js')).default);
  app.use('/api/agent-alerts', (await import('../routes/agentAlertRoutes.js')).default);
  app.use('/api/agent-bot-clients', (await import('../routes/agentBotClientRoutes.js')).default);
  app.use('/api/agent-handovers', (await import('../routes/agentHandoverRoutes.js')).default);
  app.use('/api/agent-conversations', (await import('../routes/agentConversationRoutes.js')).default);
  app.use('/api/agent-messages', (await import('../routes/agentMessageRoutes.js')).default);
  app.use('/api/agent-leads', (await import('../routes/agentLeadRoutes.js')).default);
  app.use('/api/leads', (await import('../routes/leadRoutes.js')).default);
  app.use('/api/bot', (await import('../routes/botRoutes.js')).default);
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;

  await M.User.deleteMany({ email: TEST_EMAIL });
  for (const [key, role] of [['admin', 'admin'], ['manager', 'manager'], ['salesManager', 'sales_manager'], ['regional', 'regional_manager'], ['sales', 'sales'], ['sales2', 'sales_executive'], ['marketing', 'marketing'], ['marketingManager', 'marketing_manager']]) {
    users[key] = await M.User.create({ name: `Sample ${key}`, email: `${key}@agent-step3-test.example`, password: 'test-password-1', role });
    users[`${key}Token`] = staffToken(users[key]);
  }
});

const clean = async () => {
  await M.AgentAuditLog.collection.deleteMany({}); // the model refuses deletes on purpose; this is the test database only
  await M.AgentBotClient.deleteMany({});
  await M.AgentAlert.deleteMany({});
  await M.AgentSettings.deleteMany({});
  await M.AgentSettingsChange.deleteMany({});
  await M.AgentHandover.deleteMany({});
  await M.AgentMessage.deleteMany({});
  await M.ServiceArea.deleteMany({});
  const leads = await M.Lead.find({ phone: TEST_PHONES }).select('_id').lean();
  await M.LeadActivity.deleteMany({ leadId: { $in: leads.map((l) => l._id) } });
  await M.Notification.deleteMany({ recipient: { $in: Object.values(users).filter((u) => u?._id).map((u) => u._id) } });
  await M.Lead.deleteMany({ phone: TEST_PHONES });
  limiters.apiLimiter.reset();
  limiters.loginLimiter.reset();
  limiters.loginIpLimiter.reset();
  phoneSeq = 0;
};

beforeEach(async () => {
  if (skip) return;
  await clean();
  // SAMPLE service areas (made-up pincodes: none of these is a real place)
  await M.ServiceArea.create([
    { pincode: '111111', market: 'bangalore', city: 'Sample Bangalore' },
    { pincodePrefix: '2222', market: 'chennai', city: 'Sample Chennai' },
    { pincode: '333333', market: 'kerala', city: 'Sample Kerala' },
  ]);
});

after(async () => {
  if (skip) return;
  await clean();
  await M.User.deleteMany({ email: TEST_EMAIL });
  await new Promise((r) => server.close(r));
  await mongoose.connection.dropDatabase(); // the "_step3" test database made for this file (its name contains "test", checked above)
  await mongoose.disconnect();
});

// ── the router over HTTP ───────────────────────────────────────────────────────

test('the route decides from the service area: a served pincode far away is ai, the lead gets its market, route and blank fields filled', { skip }, async () => {
  const bot = await makeBot();
  const lead = await mkLead();
  const r = await route(bot, { leadId: String(lead._id), city: 'Sample city text', pincode: '111111', eventDate: day(200), language: 'en' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.route, 'ai');
  assert.equal(r.body.reason, 'inside_ai_window');
  assert.equal(r.body.market, 'bangalore');
  assert.equal(r.body.windowDays, 120);
  assert.equal(r.body.daysAhead, 200);
  assert.deepEqual(r.body.handover, { required: false, reason: null, id: null, created: false });
  assert.equal(r.body.reopened, false);
  assert.ok(r.body.notes.includes('mode_manual'));
  const saved = await M.Lead.findById(lead._id).lean();
  assert.equal(saved.agentMarket, 'bangalore');
  assert.equal(saved.agentRoute.route, 'ai');
  assert.equal(saved.pincode, '111111');
  assert.equal(saved.language, 'en');
  assert.equal(saved.location, 'Sample city text');
  assert.equal((await handoversOf(lead._id)).length, 0);
});

test('a prefix row serves a Chennai pincode; the pincode beats the stated city; an unlisted pincode is outside_area with a handover', { skip }, async () => {
  const bot = await makeBot();
  const a = await mkLead();
  const chennai = await route(bot, { leadId: String(a._id), market: 'bangalore', pincode: '222233', eventDate: day(200) });
  assert.equal(chennai.body.market, 'chennai');
  assert.ok(chennai.body.notes.includes('pincode_overrode_city'));
  const b = await mkLead();
  const out = await route(bot, { leadId: String(b._id), pincode: '555555', eventDate: day(10) });
  assert.deepEqual([out.body.route, out.body.reason, out.body.windowDays], ['outside_area', 'outside_area', null]);
  assert.equal(out.body.handover.reason, 'outside_area');
  assert.equal(out.body.handover.created, true);
  const h = await handoversOf(b._id);
  assert.equal(h.length, 1);
  assert.equal(h[0].status, 'waiting');
  assert.equal(h[0].daysToEvent, null); // the lead has no tentative date saved: never invented
  assert.match(h[0].summary, /outside the served areas/);
  const k = await mkLead();
  const kerala = await route(bot, { leadId: String(k._id), pincode: '333333', eventDate: day(300) });
  assert.deepEqual([kerala.body.route, kerala.body.reason, kerala.body.handover.reason], ['sales', 'kerala_team', 'other']);
});

test('short notice creates the handover on the server; calling again answers the same handover, created false', { skip }, async () => {
  const bot = await makeBot();
  const lead = await mkLead({ probableDate: new Date(`${day(90)}T00:00:00+05:30`) });
  const first = await route(bot, { leadId: String(lead._id), pincode: '111111', eventDate: day(90) });
  assert.deepEqual([first.body.route, first.body.reason, first.body.handover.reason, first.body.handover.created], ['sales', 'short_notice', 'short_notice', true]);
  const second = await route(bot, { leadId: String(lead._id), pincode: '111111', eventDate: day(90) });
  assert.equal(second.body.handover.id, first.body.handover.id);
  assert.equal(second.body.handover.created, false);
  const h = await handoversOf(lead._id);
  assert.equal(h.length, 1);
  assert.equal(h[0].daysToEvent, 90);
  assert.match(h[0].summary, /90 days away, window 120/);
  assert.doesNotMatch(h[0].summary, /₹|rs\.? ?\d/i);
});

test('missing facts are asked for; an existing quote is read; the lead is found by phone; bad input and unknown leads are refused', { skip }, async () => {
  const bot = await makeBot();
  const lead = await mkLead();
  assert.equal((await route(bot, { phone: lead.phone })).body.route, 'ask_location');
  assert.equal((await route(bot, { phone: `+91 ${lead.phone.slice(0, 5)} ${lead.phone.slice(5)}`, market: 'bangalore' })).body.route, 'ask_date');
  const quote = { issuedAt: new Date().toISOString(), forDate: day(100), changed: false };
  const q = await route(bot, { leadId: String(lead._id), pincode: '111111', eventDate: day(100), existingQuote: quote });
  // the quote was made today, when the date was 100 days away (inside the 120 window): not grandfathered
  assert.deepEqual([q.body.route, q.body.reason], ['sales', 'short_notice_quote_expired_or_changed']);
  const grand = await route(bot, { leadId: String(lead._id), pincode: '111111', eventDate: day(100), existingQuote: { issuedAt: new Date(Date.now() - 86_400_000).toISOString(), forDate: day(100) } });
  assert.equal(grand.body.route, 'sales'); // made yesterday: the date was 101 days away, still inside the window
  assert.equal((await route(bot, { leadId: String(lead._id), eventDate: '2027-02-31' })).status, 400);
  assert.equal((await route(bot, {})).status, 400);
  assert.equal((await route(bot, { leadId: '64b0000000000000000000ff' })).status, 404);
  assert.equal((await route(bot, { phone: '9000000099', market: 'bangalore' })).status, 404);
  assert.equal((await route(bot, { leadId: String(lead._id), market: 'mars' })).status, 400);
});

test('R28 the settings cannot be read: 200 sales / settings_unavailable, handover other, the audit entry says error', { skip }, async () => {
  const bot = await makeBot();
  const lead = await mkLead();
  // the stop check (middleware) reads the settings first; the router's own read is the second one, which fails
  const original = M.AgentSettings.findOne;
  let calls = 0;
  M.AgentSettings.findOne = function patched(...args) {
    calls += 1;
    if (calls === 2) return { lean: async () => { throw new Error('simulated: database unavailable'); } };
    return original.apply(this, args);
  };
  let r;
  try {
    r = await route(bot, { leadId: String(lead._id), pincode: '111111', eventDate: day(200) });
  } finally {
    M.AgentSettings.findOne = original;
  }
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.route, r.body.reason, r.body.handover.reason], ['sales', 'settings_unavailable', 'other']);
  assert.equal(r.body.windowDays, null);
  const entry = (await auditRows({ action: 'bot.route.decide' }))[0];
  assert.equal(entry.result, 'error');
});

// ── D01 - D07 reopen ───────────────────────────────────────────────────────────

const lostLead = (over = {}) =>
  mkLead({
    status: 'Lost',
    previousStatus: 'Qualified',
    reason: 'felt the quote was high (sample)',
    remarks: 'sample remarks kept',
    notBookedReason: { code: 'price', text: 'felt the quote was high (sample)', source: 'sales', capturedAt: new Date(), capturedBy: 'x' },
    auditLog: [{ action: 'lost_marked', byName: 'Sample manager', note: 'felt the quote was high', at: new Date() }],
    ...over,
  });

test('D01 a Lost lead that writes again is reopened: Contacted, history kept, sales told through a returned_to_ai handover, every step audited', { skip }, async () => {
  const bot = await makeBot();
  const lead = await lostLead();
  const r = await route(bot, { leadId: String(lead._id), pincode: '111111', eventDate: day(200) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.reopened, true);
  assert.equal(r.body.previousStatus, 'Lost');
  assert.deepEqual(r.body.lostReason, { code: 'price', text: 'felt the quote was high (sample)' });
  assert.equal(r.body.lead.status, 'Contacted');
  assert.equal(r.body.route, 'ai');
  const saved = await M.Lead.findById(lead._id).lean();
  assert.equal(saved.status, 'Contacted');
  assert.equal(saved.reopenCount, 1);
  assert.ok(saved.reopenedAt);
  assert.equal(saved.reason, 'felt the quote was high (sample)'); // history intact
  assert.equal(saved.remarks, 'sample remarks kept');
  assert.equal(saved.notBookedReason.code, 'price');
  assert.equal(saved.previousStatus, 'Qualified');
  assert.deepEqual(saved.auditLog.map((a) => a.action), ['lost_marked', 'reopened_by_bot']);
  const h = await handoversOf(lead._id);
  assert.deepEqual(h.map((x) => [x.reason, x.status, x.open]), [['returning_lead', 'returned_to_ai', false]]);
  const acts = await actions();
  for (const a of ['bot.route.decide:ok', 'bot.leads.reopen:ok']) assert.ok(acts.includes(a), a);
  const system = await auditRows({ action: 'handover.create' });
  assert.equal(system.length, 1);
  assert.equal(system[0].actorType, 'system');
  assert.ok((await M.Notification.countDocuments({ type: 'agent_handover', leadId: lead._id })) >= 1, 'sales is notified');
});

test('D02 reopening is idempotent, even for two calls at the same moment', { skip }, async () => {
  const bot = await makeBot();
  const lead = await lostLead();
  const body = { leadId: String(lead._id), pincode: '111111', eventDate: day(200) };
  const [a, b] = await Promise.all([route(bot, body), route(bot, body)]);
  assert.equal([a.body.reopened, b.body.reopened].filter(Boolean).length, 1);
  const again = await route(bot, body);
  assert.equal(again.body.reopened, false);
  assert.equal(again.body.previousStatus, null);
  assert.equal(again.body.lostReason, null);
  const saved = await M.Lead.findById(lead._id).lean();
  assert.equal(saved.reopenCount, 1);
  assert.equal((await handoversOf(lead._id)).length, 1);
  assert.equal((await auditRows({ action: 'bot.leads.reopen' })).length, 1);
});

test('D03 a recheck does not reopen a Lost lead', { skip }, async () => {
  const bot = await makeBot();
  const lead = await lostLead();
  const r = await route(bot, { leadId: String(lead._id), pincode: '111111', eventDate: day(200), trigger: 'recheck' });
  assert.equal(r.body.reopened, false);
  assert.equal((await M.Lead.findById(lead._id).lean()).status, 'Lost');
  assert.equal((await handoversOf(lead._id)).length, 0);
});

test('D04 a Converted customer who writes again is not reopened: sales, returning_converted, a waiting returning_lead handover', { skip }, async () => {
  const bot = await makeBot();
  const lead = await mkLead({ status: 'Converted' });
  const r = await route(bot, { leadId: String(lead._id), pincode: '111111', eventDate: day(200) });
  assert.deepEqual([r.body.route, r.body.reason, r.body.reopened, r.body.windowDays], ['sales', 'returning_converted', false, null]);
  assert.deepEqual([r.body.handover.reason, r.body.handover.created], ['returning_lead', true]);
  assert.equal((await M.Lead.findById(lead._id).lean()).status, 'Converted');
  const h = await handoversOf(lead._id);
  assert.deepEqual(h.map((x) => [x.reason, x.status]), [['returning_lead', 'waiting']]);
  assert.equal((await auditRows({ action: 'handover.create' })).length, 1); // one entry, not two
});

test('D05 a lead with a pending Lost request is not reopened: sales and the reviewers are told, a waiting handover, the route goes on as normal', { skip }, async () => {
  const bot = await makeBot();
  const lead = await mkLead({ status: 'Pending Lost Approval', previousStatus: 'Contacted', reason: 'pending sample' });
  const r = await route(bot, { leadId: String(lead._id), pincode: '111111', eventDate: day(200) });
  assert.equal(r.body.reopened, false);
  assert.equal(r.body.route, 'ai');
  assert.equal((await M.Lead.findById(lead._id).lean()).status, 'Pending Lost Approval');
  const h = await handoversOf(lead._id);
  assert.deepEqual(h.map((x) => [x.reason, x.status]), [['returning_lead', 'waiting']]);
  assert.match(h[0].summary, /Lost request is pending/);
  assert.ok((await M.Notification.countDocuments({ type: 'agent_handover', leadId: lead._id })) >= 1);
  // a second message adds nothing new
  await route(bot, { leadId: String(lead._id), pincode: '111111', eventDate: day(200) });
  assert.equal((await handoversOf(lead._id)).length, 1);
});

test('D06 a reopened lead with a near date goes to sales, and a short_notice handover is created in addition', { skip }, async () => {
  const bot = await makeBot();
  const lead = await lostLead();
  const r = await route(bot, { leadId: String(lead._id), pincode: '111111', eventDate: day(90) });
  assert.deepEqual([r.body.reopened, r.body.route, r.body.handover.reason, r.body.handover.created], [true, 'sales', 'short_notice', true]);
  const h = await handoversOf(lead._id);
  assert.deepEqual(h.map((x) => `${x.reason}:${x.status}`), ['returning_lead:returned_to_ai', 'short_notice:waiting']);
});

test('D07 upsert reopens a Lost lead and says so; it never lowers another status; Converted and pending leads are not reopened', { skip }, async () => {
  const bot = await makeBot();
  const lost = await lostLead();
  const r = await api('POST', '/api/bot/leads/upsert', { token: bot.token, body: { phone: lost.phone, source: 'WhatsApp (Organic)' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.created, r.body.reopened, r.body.previousStatus], [false, true, 'Lost']);
  assert.deepEqual(r.body.lostReason, { code: 'price', text: 'felt the quote was high (sample)' });
  assert.equal(r.body.lead.status, 'Contacted');
  assert.equal(r.body.lead.reopenCount, 1);
  const again = await api('POST', '/api/bot/leads/upsert', { token: bot.token, body: { phone: lost.phone, source: 'WhatsApp (Organic)' } });
  assert.deepEqual([again.body.reopened, again.body.previousStatus, again.body.lostReason], [false, null, null]);
  assert.ok((await actions()).includes('bot.leads.reopen:ok'));

  const qualified = await mkLead({ status: 'Qualified' });
  const q = await api('POST', '/api/bot/leads/upsert', { token: bot.token, body: { phone: qualified.phone, source: 'WhatsApp (Organic)', status: 'Contacted' } });
  assert.deepEqual([q.body.reopened, q.body.lead.status], [false, 'Qualified']);

  const converted = await mkLead({ status: 'Converted' });
  const c = await api('POST', '/api/bot/leads/upsert', { token: bot.token, body: { phone: converted.phone, source: 'WhatsApp (Organic)' } });
  assert.deepEqual([c.body.reopened, c.body.lead.status], [false, 'Converted']);
  assert.deepEqual((await handoversOf(converted._id)).map((x) => `${x.reason}:${x.status}`), ['returning_lead:waiting']);
  const pending = await mkLead({ status: 'Pending Lost Approval' });
  const p = await api('POST', '/api/bot/leads/upsert', { token: bot.token, body: { phone: pending.phone, source: 'WhatsApp (Organic)' } });
  assert.deepEqual([p.body.reopened, p.body.lead.status], [false, 'Pending Lost Approval']);
  assert.equal((await handoversOf(pending._id)).length, 1);
});

test('upsert keeps its old answer for a new lead and fills pincode and district only when blank', { skip }, async () => {
  const bot = await makeBot();
  const r = await api('POST', '/api/bot/leads/upsert', { token: bot.token, body: { phone: '9000000050', source: 'WhatsApp (Organic)', name: 'Sample New', pincode: '111111', district: 'Sample district' } });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.created, r.body.reopened, r.body.previousStatus, r.body.lostReason], [true, false, null, null]);
  assert.equal(r.body.lead.pincode, '111111');
  const again = await api('POST', '/api/bot/leads/upsert', { token: bot.token, body: { phone: '9000000050', source: 'WhatsApp (Organic)', pincode: '222222', district: 'Other' } });
  const saved = await M.Lead.findOne({ phone: '9000000050' }).lean();
  assert.deepEqual([saved.pincode, saved.district, again.body.created], ['111111', 'Sample district', false]);
  assert.equal((await api('POST', '/api/bot/leads/upsert', { token: bot.token, body: { phone: '9000000050', source: 'x', notBookedReason: { code: 'bogus' } } })).status, 400);
});

test('the customer one-tap reason is stored with source customer_tap; a later one replaces it and the older stays in the trail', { skip }, async () => {
  const bot = await makeBot();
  const lead = await mkLead({ status: 'Contacted' });
  const one = await api('POST', '/api/bot/leads/upsert', { token: bot.token, body: { phone: lead.phone, source: 'WhatsApp (Organic)', notBookedReason: { code: 'not_ready_yet' } } });
  assert.equal(one.body.lead.notBookedReason.code, 'not_ready_yet');
  const two = await api('POST', '/api/bot/leads/upsert', { token: bot.token, body: { phone: lead.phone, source: 'WhatsApp (Organic)', notBookedReason: { code: 'other', text: 'sample: family decision' } } });
  assert.equal(two.body.lead.notBookedReason.code, 'other');
  const saved = await M.Lead.findById(lead._id).lean();
  assert.equal(saved.notBookedReason.source, 'customer_tap');
  const trail = saved.auditLog.filter((a) => a.action === 'not_booked_reason_set');
  assert.equal(trail.length, 3); // set, replaced + set
  assert.match(trail[1].note, /replaced "not_ready_yet"/);
});

// ── history ────────────────────────────────────────────────────────────────────

test('the history gives the chat agent the lead, its latest messages (oldest first) and handovers', { skip }, async () => {
  const bot = await makeBot();
  const lead = await lostLead();
  await route(bot, { leadId: String(lead._id), pincode: '111111', eventDate: day(200) });
  for (const text of ['Hello (sample)', 'Second sample message']) {
    await api('POST', '/api/bot/messages', { token: bot.token, body: { leadId: String(lead._id), direction: 'inbound', text } });
  }
  const r = await api('GET', `/api/bot/leads/${lead._id}/history`, { token: bot.token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.lead.reopenCount, 1);
  assert.equal(r.body.lead.market, 'bangalore');
  assert.equal(r.body.lead.notBookedReason.code, 'price');
  assert.deepEqual(r.body.messages.map((m) => m.text), ['Hello (sample)', 'Second sample message']);
  assert.equal(r.body.handovers.length, 1);
  assert.equal(r.body.openHandover, null); // the returned_to_ai record is closed
  assert.equal((await api('GET', '/api/bot/leads/zzz/history', { token: bot.token })).status, 404);
  assert.ok((await actions()).includes('bot.leads.history:ok'));
});

// ── D08 - D11 handovers, messages ──────────────────────────────────────────────

test('D08 a duplicate handover (same lead and reason) returns the open one: 201 then 200, created false, the longer summary kept', { skip }, async () => {
  const bot = await makeBot();
  const lead = await mkLead();
  const body = { leadId: String(lead._id), reason: 'asked_for_person', summary: 'Short summary (sample).' };
  const a = await api('POST', '/api/bot/handovers', { token: bot.token, body });
  assert.equal(a.status, 201);
  assert.equal(a.body.created, true);
  const b = await api('POST', '/api/bot/handovers', { token: bot.token, body: { ...body, summary: 'A longer summary that says more about the request (sample).' } });
  assert.equal(b.status, 200);
  assert.equal(b.body.created, false);
  assert.equal(b.body.handover.id, a.body.handover.id);
  assert.match(b.body.handover.summary, /longer summary/);
  assert.deepEqual(b.body.handover.timeline.map((t) => t.action), ['created', 'updated']);
  // two at the same moment still make one
  const other = await mkLead();
  const both = await Promise.all([1, 2].map(() => api('POST', '/api/bot/handovers', { token: bot.token, body: { ...body, leadId: String(other._id) } })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 201]);
  assert.equal((await handoversOf(other._id)).length, 1);
  // a different reason is a different handover; bad input is refused
  assert.equal((await api('POST', '/api/bot/handovers', { token: bot.token, body: { ...body, reason: 'complaint' } })).status, 201);
  assert.equal((await api('POST', '/api/bot/handovers', { token: bot.token, body: { ...body, reason: 'bored' } })).status, 400);
  assert.equal((await api('POST', '/api/bot/handovers', { token: bot.token, body: { ...body, summary: 'ab' } })).status, 400);
  assert.equal((await api('POST', '/api/bot/handovers', { token: bot.token, body: { ...body, leadId: '64b0000000000000000000ff' } })).status, 404);
  // after it is resolved a new event makes a new handover
  await api('POST', `/api/agent-handovers/${a.body.handover.id}/resolve`, { token: users.managerToken, body: { note: 'done (sample)' } });
  const c = await api('POST', '/api/bot/handovers', { token: bot.token, body });
  assert.equal(c.status, 201);
  assert.notEqual(c.body.handover.id, a.body.handover.id);
});

test('D09 while the sales agent is stopped: route, history and upsert answer 423 and are audited as refused; an inbound message, a handover and an alert still work; a draft is refused', { skip }, async () => {
  const bot = await makeBot();
  await hybrid();
  const lead = await mkLead({ agentMarket: 'bangalore' });
  assert.equal((await api('POST', '/api/agent-settings/stop', { token: users.adminToken, body: { functions: ['sales'], reason: 'drill' } })).status, 200);
  const r = await route(bot, { leadId: String(lead._id), pincode: '111111', eventDate: day(200) });
  assert.equal(r.status, 423);
  assert.equal(r.body.code, 'AGENT_STOPPED');
  assert.equal((await api('GET', `/api/bot/leads/${lead._id}/history`, { token: bot.token })).status, 423);
  assert.equal((await api('POST', '/api/bot/leads/upsert', { token: bot.token, body: { phone: lead.phone, source: 'x' } })).status, 423);
  const draft = await api('POST', '/api/bot/messages', { token: bot.token, body: { leadId: String(lead._id), direction: 'outbound_draft', text: 'A draft (sample)' } });
  assert.equal(draft.status, 423);
  assert.equal(draft.body.code, 'AGENT_STOPPED');
  const inbound = await api('POST', '/api/bot/messages', { token: bot.token, body: { leadId: String(lead._id), direction: 'inbound', text: 'Still arrives (sample)' } });
  assert.equal(inbound.status, 201);
  assert.equal((await api('POST', '/api/bot/handovers', { token: bot.token, body: { leadId: String(lead._id), reason: 'complaint', summary: 'Complaint (sample).' } })).status, 201);
  assert.equal((await api('POST', '/api/bot/alerts', { token: bot.token, body: { kind: 'system', severity: 'normal', title: 'sample alert' } })).status, 201);
  const acts = await actions();
  for (const a of ['bot.route.decide:refused', 'bot.leads.history:refused', 'bot.leads.upsert:refused', 'bot.messages.draft:refused', 'bot.messages.inbound:ok', 'bot.handovers.create:ok']) assert.ok(acts.includes(a), a);
  assert.equal(await M.AgentMessage.countDocuments({ leadId: lead._id }), 1);
  // the console sees the stop and still the message
  const list = await api('GET', '/api/agent-conversations', { token: users.managerToken });
  assert.equal(list.body.items[0].botStatus, 'stopped');
  assert.equal(list.body.items[0].lastMessage.text, 'Still arrives (sample)');
});

test('D10 manual mode (the default): a draft is refused 409 AGENT_MODE_MANUAL; hybrid and automatic accept it; a lead with no market counts as manual', { skip }, async () => {
  const bot = await makeBot();
  const lead = await mkLead({ agentMarket: 'bangalore' });
  const body = { leadId: String(lead._id), direction: 'outbound_draft', text: 'A draft (sample)', language: 'en' };
  const manual = await api('POST', '/api/bot/messages', { token: bot.token, body });
  assert.equal(manual.status, 409);
  assert.equal(manual.body.code, 'AGENT_MODE_MANUAL');
  await hybrid();
  const ok = await api('POST', '/api/bot/messages', { token: bot.token, body });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.message.direction, 'outbound_draft');
  assert.equal(ok.body.message.deliveredAt, null);
  assert.equal(ok.body.message.createdBy, 'bot:Test bot');
  await settings({ modes: { sales: { chennai: 'automatic' } } });
  const chennai = await mkLead({ agentMarket: 'chennai' });
  assert.equal((await api('POST', '/api/bot/messages', { token: bot.token, body: { ...body, leadId: String(chennai._id) } })).status, 201);
  const none = await mkLead();
  assert.equal((await api('POST', '/api/bot/messages', { token: bot.token, body: { ...body, leadId: String(none._id) } })).status, 409);
  assert.equal((await api('POST', '/api/bot/messages', { token: bot.token, body: { ...body, direction: 'outbound_approved' } })).status, 400);
  assert.equal((await api('POST', '/api/bot/messages', { token: bot.token, body: { ...body, leadId: '64b0000000000000000000ff' } })).status, 404);
  assert.ok((await actions()).includes('bot.messages.draft:refused'));
});

test('D11 while a person has taken over, a draft is refused 409 BOT_PAUSED and the inbound message is still stored; returned to the AI, drafts work again', { skip }, async () => {
  const bot = await makeBot();
  await hybrid();
  const lead = await mkLead({ agentMarket: 'bangalore' });
  const h = await sampleHandover(bot, lead._id);
  const took = await api('POST', `/api/agent-handovers/${h.id}/take-over`, { token: users.salesToken, body: {} });
  assert.equal(took.status, 200);
  const draft = { leadId: String(lead._id), direction: 'outbound_draft', text: 'A draft (sample)' };
  const paused = await api('POST', '/api/bot/messages', { token: bot.token, body: draft });
  assert.equal(paused.status, 409);
  assert.equal(paused.body.code, 'BOT_PAUSED');
  const inbound = await api('POST', '/api/bot/messages', { token: bot.token, body: { leadId: String(lead._id), direction: 'inbound', text: 'Customer writes (sample)' } });
  assert.equal(inbound.status, 201);
  const list = await api('GET', '/api/agent-conversations', { token: users.managerToken });
  assert.equal(list.body.items[0].botStatus, 'paused');
  const route2 = await route(bot, { leadId: String(lead._id), pincode: '111111', eventDate: day(200) });
  assert.ok(route2.body.notes.includes('handover_assigned_bot_paused'));
  assert.equal((await api('POST', `/api/agent-handovers/${h.id}/return-to-ai`, { token: users.salesToken, body: { note: 'back to the AI (sample)' } })).status, 200);
  assert.equal((await api('POST', '/api/bot/messages', { token: bot.token, body: draft })).status, 201);
});

test('inbound messages are idempotent per lead and external id; the audit text never holds the message or a phone', { skip }, async () => {
  const bot = await makeBot();
  const lead = await mkLead();
  const body = { leadId: String(lead._id), direction: 'inbound', text: 'Secret sample words and 9000000077', externalId: 'wamid.sample1' };
  const a = await api('POST', '/api/bot/messages', { token: bot.token, body });
  const b = await api('POST', '/api/bot/messages', { token: bot.token, body });
  assert.deepEqual([a.status, a.body.created, b.status, b.body.created], [201, true, 200, false]);
  assert.equal(b.body.message.id, a.body.message.id);
  assert.equal(await M.AgentMessage.countDocuments({ leadId: lead._id }), 1);
  assert.equal(a.body.message.createdBy, 'customer');
  for (const row of await auditRows()) assert.doesNotMatch(`${row.summary} ${JSON.stringify(row.details ?? {})}`, /Secret sample|9000000077/);
});

// ── D12 - D15 drafts ───────────────────────────────────────────────────────────

const draftFor = async (bot, text = 'Thank you. Could you share your wedding date? (sample draft)') => {
  await hybrid();
  const lead = await mkLead({ agentMarket: 'bangalore' });
  const r = await api('POST', '/api/bot/messages', { token: bot.token, body: { leadId: String(lead._id), direction: 'outbound_draft', text, language: 'en' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { lead, message: r.body.message };
};

test('D12 approving a draft changes its status only: outbound_approved, who and when, nothing sent (deliveredAt null)', { skip }, async () => {
  const bot = await makeBot();
  const { message } = await draftFor(bot);
  const r = await api('POST', `/api/agent-messages/${message.id}/approve`, { token: users.salesToken });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.direction, 'outbound_approved');
  assert.equal(r.body.deliveredAt, null);
  assert.equal(r.body.decidedByName, 'Sample sales');
  assert.ok(r.body.decidedAt);
  assert.equal(r.body.text, message.text);
  const row = await M.AgentMessage.findById(message.id).lean();
  assert.equal(row.deliveredAt, null);
  assert.ok((await actions()).includes('message.approve:ok'));
  // it also works while the agent is stopped (a person decides about a draft already written; nothing is sent either way)
  const second = await draftFor(bot);
  await api('POST', '/api/agent-settings/stop', { token: users.adminToken, body: { functions: ['sales'], reason: 'drill' } });
  assert.equal((await api('POST', `/api/agent-messages/${second.message.id}/approve`, { token: users.salesToken })).status, 200);
});

test('D13 edit and approve keeps the bot wording in originalText and replaces the text', { skip }, async () => {
  const bot = await makeBot();
  const { message } = await draftFor(bot);
  assert.equal((await api('POST', `/api/agent-messages/${message.id}/edit-approve`, { token: users.salesToken, body: { text: '  ' } })).status, 400);
  const r = await api('POST', `/api/agent-messages/${message.id}/edit-approve`, { token: users.salesToken, body: { text: 'Edited sample wording.' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.direction, r.body.text, r.body.originalText, r.body.deliveredAt], ['outbound_approved', 'Edited sample wording.', message.text, null]);
  assert.ok((await actions()).includes('message.edit_approve:ok'));
});

test('D14 reject records the reason and the person', { skip }, async () => {
  const bot = await makeBot();
  const { message } = await draftFor(bot);
  const r = await api('POST', `/api/agent-messages/${message.id}/reject`, { token: users.salesToken, body: { reason: 'wrong tone (sample)' } });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.direction, r.body.rejectReason, r.body.decidedByName], ['outbound_rejected', 'wrong tone (sample)', 'Sample sales']);
  assert.ok((await actions()).includes('message.reject:ok'));
});

test('D15 a draft is decided once: a second decision is 409; an inbound message or an unknown id cannot be decided', { skip }, async () => {
  const bot = await makeBot();
  const { lead, message } = await draftFor(bot);
  assert.equal((await api('POST', `/api/agent-messages/${message.id}/approve`, { token: users.salesToken })).status, 200);
  for (const verb of ['approve', 'reject']) assert.equal((await api('POST', `/api/agent-messages/${message.id}/${verb}`, { token: users.managerToken, body: {} })).status, 409, verb);
  assert.equal((await api('POST', `/api/agent-messages/${message.id}/edit-approve`, { token: users.managerToken, body: { text: 'x' } })).status, 409);
  const inbound = await api('POST', '/api/bot/messages', { token: bot.token, body: { leadId: String(lead._id), direction: 'inbound', text: 'hi (sample)' } });
  assert.equal((await api('POST', `/api/agent-messages/${inbound.body.message.id}/approve`, { token: users.salesToken })).status, 409);
  assert.equal((await api('POST', '/api/agent-messages/64b0000000000000000000ff/approve', { token: users.salesToken })).status, 404);
  assert.equal((await api('POST', '/api/agent-messages/zzz/approve', { token: users.salesToken })).status, 404);
  assert.ok((await actions()).includes('message.approve:refused'));
  // two people deciding at the same moment: one wins
  const { message: m2 } = await draftFor(bot);
  const both = await Promise.all([api('POST', `/api/agent-messages/${m2.id}/approve`, { token: users.salesToken }), api('POST', `/api/agent-messages/${m2.id}/reject`, { token: users.managerToken, body: {} })]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
});

// ── handover staff routes ──────────────────────────────────────────────────────

test('handover list: filters, counts, waiting first with complaints on top, assignedTo=me, a bad filter is ignored', { skip }, async () => {
  const bot = await makeBot();
  const [a, b, c] = [await mkLead(), await mkLead(), await mkLead()];
  const h1 = await sampleHandover(bot, a._id, 'short_notice');
  await sampleHandover(bot, b._id, 'complaint');
  const h3 = await sampleHandover(bot, c._id, 'outside_area');
  await api('POST', `/api/agent-handovers/${h3.id}/take-over`, { token: users.salesToken, body: {} });
  await api('POST', `/api/agent-handovers/${h1.id}/resolve`, { token: users.managerToken, body: { note: 'sorted it out (sample)', outcome: 'quote_sent' } });
  const all = await api('GET', '/api/agent-handovers', { token: users.managerToken });
  assert.equal(all.status, 200);
  assert.deepEqual(all.body.items.map((h) => `${h.status}:${h.reason}`), ['waiting:complaint', 'assigned:outside_area', 'resolved:short_notice']);
  assert.deepEqual(all.body.counts.byStatus, { waiting: 1, assigned: 1, resolved: 1, returned_to_ai: 0 });
  assert.equal(all.body.counts.byReason.complaint, 1);
  assert.equal(all.body.items[0].priority, 'high');
  assert.equal(all.body.items[0].lead.name, 'Sample Meera Nair');
  const filtered = await api('GET', '/api/agent-handovers?status=waiting&reason=complaint&market=bangalore', { token: users.salesManagerToken });
  assert.equal(filtered.body.items.length, 1);
  const mine = await api('GET', '/api/agent-handovers?assignedTo=me', { token: users.salesToken });
  assert.deepEqual(mine.body.items.map((h) => h.reason), ['outside_area']);
  assert.equal((await api('GET', '/api/agent-handovers?status=bogus&limit=abc', { token: users.managerToken })).body.items.length, 3);
  const one = await api('GET', `/api/agent-handovers/${h3.id}`, { token: users.salesToken });
  assert.equal(one.status, 200);
  assert.equal(one.body.assignedToName, 'Sample sales');
  assert.equal((await api('GET', '/api/agent-handovers/zzz', { token: users.salesToken })).status, 404);
  assert.equal((await api('GET', '/api/agent-handovers/64b0000000000000000000ff', { token: users.salesToken })).status, 404);
});

test('handover actions: assign (managers), take over, return to AI and resolve (the assignee or a manager); wrong moves are 409, wrong people 403, missing notes 400', { skip }, async () => {
  const bot = await makeBot();
  const lead = await mkLead();
  const h = await sampleHandover(bot, lead._id);
  const id = h.id;
  // assign
  assert.equal((await api('POST', `/api/agent-handovers/${id}/assign`, { token: users.salesToken, body: { userId: String(users.sales2._id) } })).status, 403);
  assert.equal((await api('POST', `/api/agent-handovers/${id}/assign`, { token: users.managerToken, body: { userId: 'nope' } })).status, 400);
  assert.equal((await api('POST', `/api/agent-handovers/${id}/assign`, { token: users.managerToken, body: { userId: String(users.marketing._id) } })).status, 400);
  const assigned = await api('POST', `/api/agent-handovers/${id}/assign`, { token: users.managerToken, body: { userId: String(users.sales2._id), note: 'please call (sample)' } });
  assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
  assert.deepEqual([assigned.body.status, assigned.body.assignedToName], ['assigned', 'Sample sales2']);
  // take over: someone else has it
  const taken = await api('POST', `/api/agent-handovers/${id}/take-over`, { token: users.salesToken, body: {} });
  assert.equal(taken.status, 409);
  // reassign by a manager is fine
  assert.equal((await api('POST', `/api/agent-handovers/${id}/assign`, { token: users.managerToken, body: { userId: String(users.sales._id) } })).body.assignedToName, 'Sample sales');
  // return to AI: the assignee only (or a manager); a note is required
  assert.equal((await api('POST', `/api/agent-handovers/${id}/return-to-ai`, { token: users.sales2Token, body: { note: 'not mine (sample)' } })).status, 403);
  assert.equal((await api('POST', `/api/agent-handovers/${id}/return-to-ai`, { token: users.salesToken, body: { note: 'ok' } })).status, 400);
  const back = await api('POST', `/api/agent-handovers/${id}/return-to-ai`, { token: users.salesToken, body: { note: 'The customer only needs the portfolio (sample)' } });
  assert.equal(back.status, 200);
  assert.deepEqual([back.body.status, back.body.resolution], ['returned_to_ai', 'The customer only needs the portfolio (sample)']);
  assert.deepEqual(back.body.timeline.map((t) => t.action), ['created', 'assigned', 'assigned', 'returned_to_ai']);
  // final
  for (const verb of ['take-over', 'return-to-ai', 'resolve']) assert.equal((await api('POST', `/api/agent-handovers/${id}/${verb}`, { token: users.managerToken, body: { note: 'again (sample)' } })).status, 409, verb);
  assert.equal((await api('POST', `/api/agent-handovers/${id}/assign`, { token: users.managerToken, body: { userId: String(users.sales._id) } })).status, 409);
  // resolve with an outcome
  const h2 = await sampleHandover(bot, (await mkLead())._id, 'outside_area');
  assert.equal((await api('POST', `/api/agent-handovers/${h2.id}/resolve`, { token: users.managerToken, body: { note: 'x' } })).status, 400);
  assert.equal((await api('POST', `/api/agent-handovers/${h2.id}/resolve`, { token: users.managerToken, body: { note: 'agreed a custom package (sample)', outcome: 'bogus' } })).status, 400);
  const done = await api('POST', `/api/agent-handovers/${h2.id}/resolve`, { token: users.salesToken, body: { note: 'agreed a custom package (sample)', outcome: 'custom_package_agreed' } });
  assert.equal(done.status, 403); // waiting, not assigned to this person: a manager (or the assignee) only
  const done2 = await api('POST', `/api/agent-handovers/${h2.id}/resolve`, { token: users.regionalToken, body: { note: 'agreed a custom package (sample)', outcome: 'custom_package_agreed' } });
  assert.equal(done2.status, 200);
  assert.deepEqual([done2.body.status, done2.body.outcome], ['resolved', 'custom_package_agreed']);
  assert.ok(done2.body.resolvedAt);
  // take over twice by the same person is allowed (it stays theirs); two people at once: one wins
  const h3 = await sampleHandover(bot, (await mkLead())._id, 'complaint');
  const race = await Promise.all([api('POST', `/api/agent-handovers/${h3.id}/take-over`, { token: users.salesToken, body: {} }), api('POST', `/api/agent-handovers/${h3.id}/take-over`, { token: users.sales2Token, body: {} })]);
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
  const acts = await actions();
  for (const a of ['handover.assign:ok', 'handover.take_over:ok', 'handover.return_to_ai:ok', 'handover.resolve:ok', 'handover.assign:refused']) assert.ok(acts.includes(a), a);
});

// ── D16 marketing roles, D21 masking ───────────────────────────────────────────

test('D16 the marketing roles get 403 on every handover, conversation and draft route; a non-manager gets 403 on assign and the report', { skip }, async () => {
  const bot = await makeBot();
  const { lead, message } = await draftFor(bot);
  const h = await sampleHandover(bot, lead._id);
  const calls = [
    ['GET', '/api/agent-handovers'],
    ['GET', `/api/agent-handovers/${h.id}`],
    ['POST', `/api/agent-handovers/${h.id}/assign`, { userId: String(users.sales._id) }],
    ['POST', `/api/agent-handovers/${h.id}/take-over`, {}],
    ['POST', `/api/agent-handovers/${h.id}/return-to-ai`, { note: 'sample note' }],
    ['POST', `/api/agent-handovers/${h.id}/resolve`, { note: 'sample note' }],
    ['GET', '/api/agent-conversations'],
    ['GET', `/api/agent-conversations/${lead._id}/messages`],
    ['POST', `/api/agent-conversations/${lead._id}/notes`, { text: 'sample note' }],
    ['POST', `/api/agent-messages/${message.id}/approve`, {}],
    ['POST', `/api/agent-messages/${message.id}/edit-approve`, { text: 'x' }],
    ['POST', `/api/agent-messages/${message.id}/reject`, {}],
    ['PUT', `/api/agent-leads/${lead._id}/not-booked-reason`, { code: 'price' }],
    ['GET', '/api/agent-leads/not-booked-reasons'],
  ];
  for (const token of [users.marketingToken, users.marketingManagerToken]) {
    for (const [method, path, body] of calls) {
      const r = await api(method, path, { token, body });
      assert.equal(r.status, 403, `${method} ${path}`);
      assert.equal(r.body.message, 'Not authorized for this role.');
    }
  }
  assert.equal((await api('GET', '/api/agent-handovers')).status, 401);
  assert.equal((await api('POST', `/api/agent-handovers/${h.id}/assign`, { token: users.sales2Token, body: { userId: String(users.sales._id) } })).status, 403);
  assert.equal((await api('GET', '/api/agent-leads/not-booked-reasons', { token: users.salesToken })).status, 403);
  // the bot token is not a staff session
  assert.equal((await api('GET', '/api/agent-handovers', { token: bot.token })).status, 401);
  // and the message was never decided by any of those
  assert.equal((await M.AgentMessage.findById(message.id).lean()).direction, 'outbound_draft');
});

test('D21 the conversation list masks names for others, shows full names to managers and the assigned person, and never holds a phone; the thread has both', { skip }, async () => {
  const bot = await makeBot();
  const lead = await mkLead({ name: 'Priya Sample', agentMarket: 'bangalore', status: 'Contacted' });
  const other = await mkLead({ name: 'Unknown (AI chat)' });
  for (const l of [lead, other]) await api('POST', '/api/bot/messages', { token: bot.token, body: { leadId: String(l._id), direction: 'inbound', text: `Hello from ${l.phone}` } });
  const asSales = await api('GET', '/api/agent-conversations', { token: users.sales2Token });
  assert.equal(asSales.status, 200);
  const row = asSales.body.items.find((i) => i.leadId === String(lead._id));
  assert.deepEqual([row.name, row.nameMasked], ['Priya S.', true]);
  assert.equal(asSales.body.items.find((i) => i.leadId === String(other._id)).nameMasked, false);
  for (const item of asSales.body.items) assert.equal('phone' in item, false);
  assert.doesNotMatch(JSON.stringify(Object.assign({}, row, { lastMessage: undefined })), /9000000/);
  const asManager = await api('GET', '/api/agent-conversations', { token: users.managerToken });
  assert.deepEqual([asManager.body.items.find((i) => i.leadId === String(lead._id)).name, asManager.body.items.find((i) => i.leadId === String(lead._id)).nameMasked], ['Priya Sample', false]);
  // the assigned salesperson (on the lead) sees the full name
  await M.Lead.updateOne({ _id: lead._id }, { $set: { assignedTo: users.sales._id } });
  const asOwner = await api('GET', '/api/agent-conversations', { token: users.salesToken });
  assert.equal(asOwner.body.items.find((i) => i.leadId === String(lead._id)).name, 'Priya Sample');
  // the search matches the name the caller may see, never the phone
  assert.equal((await api('GET', '/api/agent-conversations?q=priya', { token: users.sales2Token })).body.items.length, 1);
  assert.equal((await api('GET', '/api/agent-conversations?q=Sample', { token: users.sales2Token })).body.items.length, 0);
  assert.equal((await api('GET', `/api/agent-conversations?q=${lead.phone}`, { token: users.managerToken })).body.items.length, 0);
  // the thread: full name and phone for every allowed role
  const thread = await api('GET', `/api/agent-conversations/${lead._id}/messages`, { token: users.sales2Token });
  assert.equal(thread.status, 200);
  assert.deepEqual([thread.body.lead.name, thread.body.lead.phone], ['Priya Sample', lead.phone]);
  assert.equal(thread.body.items.length, 1);
  assert.equal(thread.body.openHandover, null);
  // facts for the console panel: no date and no route on this lead -> null, never invented; reopen fields present
  assert.deepEqual([thread.body.lead.eventDate, thread.body.lead.daysToEvent, thread.body.lead.route, thread.body.lead.reopenedAt, thread.body.lead.reopenCount], [null, null, null, null, 0]);
  await M.Lead.updateOne({ _id: lead._id }, { $set: { probableDate: new Date(`${day(30)}T00:00:00+05:30`), agentRoute: { route: 'sales', reason: 'short_notice' }, reopenedAt: new Date(), reopenCount: 1 } });
  const facts = (await api('GET', `/api/agent-conversations/${lead._id}/messages`, { token: users.sales2Token })).body.lead;
  assert.deepEqual([facts.eventDate, facts.daysToEvent, facts.route, facts.reopenCount], [day(30), 30, 'sales', 1]);
  assert.ok(facts.reopenedAt);
  assert.equal((await api('GET', '/api/agent-conversations/zzz/messages', { token: users.salesToken })).status, 404);
});

test('conversation list: counts, bot status, drafts filter, a staff note is internal and audited without its text', { skip }, async () => {
  const bot = await makeBot();
  const { lead } = await draftFor(bot);
  const quiet = await mkLead({ agentMarket: 'kerala' });
  await api('POST', '/api/bot/messages', { token: bot.token, body: { leadId: String(quiet._id), direction: 'inbound', text: 'hello (sample)' } });
  await sampleHandover(bot, quiet._id, 'asked_for_person');
  const all = await api('GET', '/api/agent-conversations', { token: users.managerToken });
  assert.deepEqual(all.body.counts, { all: 2, pendingDrafts: 1, waiting: 1 });
  const drafts = await api('GET', '/api/agent-conversations?hasDrafts=true', { token: users.managerToken });
  assert.deepEqual(drafts.body.items.map((i) => i.leadId), [String(lead._id)]);
  assert.equal(drafts.body.items[0].botStatus, 'active');
  assert.equal(drafts.body.items[0].pendingDrafts, 1);
  const waiting = await api('GET', '/api/agent-conversations?botStatus=manual', { token: users.managerToken });
  assert.deepEqual(waiting.body.items.map((i) => i.leadId), [String(quiet._id)]); // kerala is still manual
  assert.deepEqual(waiting.body.items[0].handover.status, 'waiting');
  assert.equal((await api('GET', '/api/agent-conversations?market=kerala', { token: users.managerToken })).body.items.length, 1);
  const note = await api('POST', `/api/agent-conversations/${lead._id}/notes`, { token: users.salesToken, body: { text: 'Call her after lunch (sample private note)' } });
  assert.equal(note.status, 201);
  assert.equal(note.body.direction, 'staff_note');
  assert.equal((await api('POST', `/api/agent-conversations/${lead._id}/notes`, { token: users.salesToken, body: { text: ' ' } })).status, 400);
  assert.equal((await api('POST', '/api/agent-conversations/64b0000000000000000000ff/notes', { token: users.salesToken, body: { text: 'x' } })).status, 404);
  const rows = await auditRows({ action: 'message.note' });
  assert.equal(rows.length, 3); // ok, refused, refused
  for (const r of rows) assert.doesNotMatch(r.summary, /private note/);
  // a note is not a pending draft
  assert.equal((await api('POST', `/api/agent-messages/${note.body.id}/approve`, { token: users.salesToken })).status, 409);
});

// ── D17 reasons for not booking ────────────────────────────────────────────────

test('D17 the Lost flow accepts reasonCode; it is REQUIRED only while requireNotBookedReason is true, so the existing CRM app keeps working', { skip }, async () => {
  const lead = await mkLead({ status: 'Contacted' });
  const lost = (token, body, id = lead._id) => api('POST', `/api/leads/${id}/request-lost`, { token, body: { reason: 'felt the quote was high (sample)', remarks: 'sample remarks', ...body } });
  // default: no code needed (the existing app), nothing breaks, nothing stored
  const old = await lost(users.managerToken, {});
  assert.equal(old.status, 200, JSON.stringify(old.body));
  assert.equal(old.body.status, 'Lost');
  assert.equal((await M.Lead.findById(lead._id).lean()).notBookedReason, undefined);
  // a code that is sent is stored (source sales) and the free text is copied
  await M.Lead.updateOne({ _id: lead._id }, { $set: { status: 'Contacted' } });
  const withCode = await lost(users.managerToken, { reasonCode: 'price' });
  assert.equal(withCode.status, 200);
  let saved = await M.Lead.findById(lead._id).lean();
  assert.deepEqual([saved.notBookedReason.code, saved.notBookedReason.source, saved.notBookedReason.text], ['price', 'sales', 'felt the quote was high (sample)']);
  // a code that is not known is refused even while the setting is off
  await M.Lead.updateOne({ _id: lead._id }, { $set: { status: 'Contacted' } });
  const bogus = await lost(users.managerToken, { reasonCode: 'because' });
  assert.equal(bogus.status, 400);
  // the setting on: a code is required (400 with the contract message), with one it works, and the earlier reason stays in the trail
  assert.equal((await settings({ requireNotBookedReason: true })).status, 200);
  const missing = await lost(users.managerToken, {});
  assert.equal(missing.status, 400);
  assert.equal(missing.body.message, 'A reason code is required.');
  assert.ok(Array.isArray(missing.body.errors));
  const other = await lost(users.managerToken, { reasonCode: 'chose_other_artist' });
  assert.equal(other.status, 200);
  saved = await M.Lead.findById(lead._id).lean();
  assert.equal(saved.notBookedReason.code, 'chose_other_artist');
  const trail = saved.auditLog.filter((a) => a.action === 'not_booked_reason_set').map((a) => a.note);
  assert.ok(trail.some((n) => /replaced "price"/.test(n)), trail.join(' | '));
  // an executive's request goes to Pending Lost Approval with the code too; "other" needs the free text (given here as the reason)
  const lead2 = await mkLead({ status: 'Contacted' });
  const pending = await lost(users.salesToken, { reasonCode: 'other' }, lead2._id);
  assert.equal(pending.status, 200);
  assert.equal(pending.body.status, 'Pending Lost Approval');
  // the activity-log path (Lead Details) is the same gate
  const lead3 = await mkLead({ status: 'Contacted' });
  const activity = (body) => api('POST', `/api/leads/${lead3._id}/activities`, { token: users.salesToken, body: { type: 'activity', scheduledDate: new Date().toISOString(), remark: 'sample', leadStatus: 'Lost', reason: 'sample reason', ...body } });
  const noCode = await activity({});
  assert.equal(noCode.status, 400);
  assert.equal(await M.LeadActivity.countDocuments({ leadId: lead3._id }), 0); // refused before anything was logged
  const okAct = await activity({ reasonCode: 'no_response' });
  assert.equal(okAct.status, 201, JSON.stringify(okAct.body));
  assert.equal((await M.Lead.findById(lead3._id).lean()).notBookedReason.code, 'no_response');
  // turned off again: the old behaviour for an old client
  await settings({ requireNotBookedReason: false });
  const lead4 = await mkLead({ status: 'Contacted' });
  assert.equal((await lost(users.managerToken, {}, lead4._id)).status, 200);
});

test('staff set the reason (PUT) and read the report; unknown code, "other" without text, unknown lead are refused', { skip }, async () => {
  const lead = await mkLead({ status: 'Contacted', agentMarket: 'bangalore' });
  const put = (token, body, id = lead._id) => api('PUT', `/api/agent-leads/${id}/not-booked-reason`, { token, body });
  assert.equal((await put(users.salesToken, { code: 'nope' })).status, 400);
  assert.equal((await put(users.salesToken, { code: 'other' })).status, 400);
  assert.equal((await put(users.salesToken, { code: 'price' }, '64b0000000000000000000ff')).status, 404);
  const ok = await put(users.salesToken, { code: 'date_not_available', text: 'sample' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual([ok.body.lead.notBookedReason.code, ok.body.lead.notBookedReason.source], ['date_not_available', 'sales']);
  await put(users.managerToken, { code: 'price' });
  const saved = await M.Lead.findById(lead._id).lean();
  assert.equal(saved.notBookedReason.code, 'price');
  assert.ok(saved.auditLog.some((a) => /replaced "date_not_available"/.test(a.note)));
  const other = await mkLead({ status: 'Contacted', agentMarket: 'chennai', notBookedReason: { code: 'price', source: 'sales', capturedAt: new Date() } });
  assert.ok(other);
  const report = await api('GET', '/api/agent-leads/not-booked-reasons', { token: users.managerToken });
  assert.equal(report.status, 200);
  assert.deepEqual(report.body.items.find((i) => i.code === 'price'), { code: 'price', count: 2 });
  assert.equal(report.body.items.length, 9);
  const chennai = await api('GET', '/api/agent-leads/not-booked-reasons?market=chennai', { token: users.salesManagerToken });
  assert.equal(chennai.body.items.find((i) => i.code === 'price').count, 1);
  assert.ok((await actions()).includes('lead.not_booked_reason:ok'));
  assert.ok((await actions()).includes('lead.not_booked_reason:refused'));
});

// ── D19 settings: duties, escalation minutes, readiness ────────────────────────

test('D19 the readiness block says what is missing until the minutes and every duty are set; assignable users are for the manager-level roles only; unknown people are refused; changes are audited and kept in the history', { skip }, async () => {
  const start = await api('GET', '/api/agent-settings', { token: users.salesToken });
  assert.equal(start.status, 200);
  assert.equal(start.body.settings.paymentAlertEscalationMinutes, null);
  assert.deepEqual(start.body.settings.alertDuties, { payment_alert_owner: [], payment_alert_backup: [], refund_approver: [] });
  assert.equal(start.body.readiness.paymentTests.ready, false);
  assert.deepEqual(start.body.readiness.paymentTests.missing, ['paymentAlertEscalationMinutes', 'alertDuties.payment_alert_owner', 'alertDuties.payment_alert_backup', 'alertDuties.refund_approver']);
  assert.equal(start.body.settings.bookingWindowDays.bangalore, 120); // the other settings are unchanged
  assert.equal(start.body.settings.requireNotBookedReason, false);

  const people = await api('GET', '/api/agent-settings/assignable-users', { token: users.adminToken });
  assert.equal(people.status, 200);
  const me = people.body.items.find((u) => u.id === String(users.sales._id));
  assert.deepEqual([me.name, me.role], ['Sample sales', 'sales']);
  // the manager-level roles read it too (the assign dialog needs it); sales and marketing roles get 403, no token 401
  for (const t of [users.managerToken, users.salesManagerToken, users.regionalToken]) assert.equal((await api('GET', '/api/agent-settings/assignable-users', { token: t })).status, 200);
  for (const t of [users.salesToken, users.sales2Token, users.marketingToken, users.marketingManagerToken]) assert.equal((await api('GET', '/api/agent-settings/assignable-users', { token: t })).status, 403);
  assert.equal((await api('GET', '/api/agent-settings/assignable-users')).status, 401);

  assert.equal((await settings({ paymentAlertEscalationMinutes: 1 })).status, 400);
  assert.equal((await settings({ paymentAlertEscalationMinutes: 241 })).status, 400);
  assert.equal((await settings({ alertDuties: { payment_alert_owner: ['64b0000000000000000000ff'] } })).status, 400); // not a user
  assert.equal((await api('PUT', '/api/agent-settings', { token: users.managerToken, body: { changes: { paymentAlertEscalationMinutes: 10 }, reason: 'try' } })).status, 401);
  const set = await settings({ paymentAlertEscalationMinutes: 15, alertDuties: { payment_alert_owner: [String(users.sales._id)], payment_alert_backup: [String(users.sales2._id)] } });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal(set.body.changed, 3);
  const part = await api('GET', '/api/agent-settings', { token: users.adminToken });
  assert.deepEqual(part.body.readiness.paymentTests.missing, ['alertDuties.refund_approver']);
  assert.equal((await settings({ alertDuties: { refund_approver: [String(users.manager._id)] } })).status, 200);
  assert.equal((await api('GET', '/api/agent-settings', { token: users.adminToken })).body.readiness.paymentTests.ready, true);
  // the same people again change nothing; clearing the minutes (null) is allowed and makes it not ready again
  assert.equal((await settings({ alertDuties: { payment_alert_owner: [String(users.sales._id)] } })).body.changed, 0);
  assert.equal((await settings({ paymentAlertEscalationMinutes: null })).body.changed, 1);
  assert.deepEqual((await api('GET', '/api/agent-settings', { token: users.adminToken })).body.readiness.paymentTests.missing, ['paymentAlertEscalationMinutes']);
  const history = await api('GET', '/api/agent-settings/history', { token: users.adminToken });
  const fields = history.body.map((h) => h.field);
  for (const f of ['paymentAlertEscalationMinutes', 'alertDuties.payment_alert_owner', 'alertDuties.refund_approver']) assert.ok(fields.includes(f), f);
  const upd = await auditRows({ action: 'settings.update' });
  assert.ok(upd.some((r) => /alertDuties\.payment_alert_owner/.test(r.summary)));
  assert.ok(upd.some((r) => r.result === 'refused'));
});

// ── D18 escalation, D20 refunds ────────────────────────────────────────────────

const raisePayment = async (bot, title = 'Two payments for one date (sample)') => {
  const r = await api('POST', '/api/bot/alerts', { token: bot.token, body: { kind: 'payment_conflict', severity: 'urgent', title, detail: 'sample', market: 'bangalore' } });
  assert.equal(r.status, 201);
  return r.body;
};
const notified = (user, type = 'agent_alert') => M.Notification.countDocuments({ recipient: user._id, type });

test('D18 an unanswered payment alert escalates once: to the backup; with no backup to the managers; with no duty at all to the admins; with no minutes set never', { skip }, async () => {
  const bot = await makeBot();
  const minutes = 10;
  const soon = (m) => new Date(Date.now() + m * 60_000);

  // not set: nothing escalates
  const a0 = await raisePayment(bot);
  const none = await escalation.runAlertEscalation(soon(500));
  assert.deepEqual(none, { escalated: [], skipped: 'not_configured' });
  assert.equal((await M.AgentAlert.findById(a0.id).lean()).escalatedAt, null);
  // no duty at all: the admin is told of a new payment alert, not the managers
  assert.ok((await notified(users.admin)) >= 1);
  assert.equal(await notified(users.manager), 0);

  // the backup
  await settings({ paymentAlertEscalationMinutes: minutes, alertDuties: { payment_alert_owner: [String(users.sales._id)], payment_alert_backup: [String(users.sales2._id)] } });
  const a1 = await raisePayment(bot, 'Alert with a backup (sample)');
  assert.ok((await notified(users.sales)) >= 1, 'the person in charge is told');
  assert.equal(await notified(users.sales2), 0);
  const early = await escalation.runAlertEscalation(soon(minutes - 3));
  assert.equal(early.escalated.length, 0);
  const acked = await raisePayment(bot, 'Acknowledged in time (sample)');
  await api('POST', `/api/agent-alerts/${acked.id}/acknowledge`, { token: users.salesToken, body: { note: 'on it' } });
  const late = await escalation.runAlertEscalation(soon(minutes + 1));
  const ids = late.escalated.map((e) => e.id).sort();
  assert.deepEqual(ids, [a0.id, a1.id].sort()); // a0 (no duty at that time, still open) and a1 escalate; the acknowledged one does not
  const byId = Object.fromEntries(late.escalated.map((e) => [e.id, e.via]));
  assert.equal(byId[a1.id], 'backup');
  const row = await M.AgentAlert.findById(a1.id).lean();
  assert.deepEqual([row.escalationLevel, row.timeline.at(-1).action, row.timeline.at(-1).by], [1, 'escalated', 'system']);
  assert.ok(row.escalatedAt);
  assert.equal((await M.AgentAlert.findById(acked.id).lean()).escalatedAt, null);
  assert.ok((await notified(users.sales2)) >= 1, 'the backup is told');
  const audit = await auditRows({ action: 'alert.escalate' });
  assert.equal(audit.length, 2);
  assert.ok(audit.every((r) => r.actorType === 'system'));
  // once only
  assert.equal((await escalation.runAlertEscalation(soon(minutes * 10))).escalated.length, 0);
  assert.equal((await api('GET', `/api/agent-alerts/${a1.id}`, { token: users.managerToken })).body.escalationLevel, 1);

  // no backup: the managers
  await settings({ alertDuties: { payment_alert_backup: [] } });
  const a2 = await raisePayment(bot, 'Alert with no backup (sample)');
  const r2 = await escalation.runAlertEscalation(soon(minutes + 20));
  assert.deepEqual(r2.escalated.map((e) => [e.id, e.via]), [[a2.id, 'managers']]);
  assert.ok((await notified(users.manager)) >= 1);
  assert.ok((await notified(users.salesManager)) >= 1);

  // no duty at all: the admins (the managers hear nothing)
  await settings({ alertDuties: { payment_alert_owner: [] } });
  const before = await notified(users.regional);
  const a3 = await raisePayment(bot, 'Alert with no duty (sample)');
  const r3 = await escalation.runAlertEscalation(soon(minutes + 40));
  assert.deepEqual(r3.escalated.map((e) => [e.id, e.via]), [[a3.id, 'admins']]);
  assert.equal(await notified(users.regional), before);
  // only payment_conflict alerts escalate
  const other = await api('POST', '/api/bot/alerts', { token: bot.token, body: { kind: 'system', severity: 'urgent', title: 'not a payment alert (sample)' } });
  assert.equal((await escalation.runAlertEscalation(soon(minutes + 60))).escalated.length, 0);
  assert.equal((await M.AgentAlert.findById(other.body.id).lean()).escalatedAt, null);
});

test('alerts routes accept an alert role or a duty holder, and no one else', { skip }, async () => {
  const bot = await makeBot();
  const alert = await raisePayment(bot);
  assert.equal((await api('GET', '/api/agent-alerts', { token: users.salesToken })).status, 403);
  assert.equal((await api('GET', '/api/agent-alerts', { token: users.marketingToken })).status, 403);
  assert.equal((await api('GET', '/api/agent-alerts', { token: users.managerToken })).status, 200);
  await settings({ alertDuties: { payment_alert_owner: [String(users.sales._id)] } });
  const list = await api('GET', '/api/agent-alerts', { token: users.salesToken });
  assert.equal(list.status, 200);
  assert.equal((await api('POST', `/api/agent-alerts/${alert.id}/acknowledge`, { token: users.salesToken, body: {} })).status, 200);
  assert.equal((await api('GET', '/api/agent-alerts', { token: users.sales2Token })).status, 403); // holds no duty
  assert.equal(list.body.items[0].refundRequest, null);
  assert.equal(list.body.items[0].escalationLevel, 0);
});

test('D20 a refund is requested by resolving, decided by an approver duty, manager or admin, never by its requester (approve); no money moves', { skip }, async () => {
  const bot = await makeBot();
  const alert = await raisePayment(bot);
  await settings({ alertDuties: { refund_approver: [String(users.sales._id)] } });
  const noReq = await api('POST', `/api/agent-alerts/${alert.id}/refund/approve`, { token: users.adminToken, body: { note: 'ok go' } });
  assert.equal(noReq.status, 409); // nothing requested yet
  const resolved = await api('POST', `/api/agent-alerts/${alert.id}/resolve`, { token: users.managerToken, body: { note: 'customer paid twice, wants it back (sample)', resolution: 'refund_requested' } });
  assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
  assert.equal(resolved.body.refundRequest.status, 'requested');
  assert.equal(resolved.body.refundRequest.requestedByName, 'Sample manager');
  assert.deepEqual(resolved.body.timeline.map((t) => t.action), ['raised', 'resolved', 'refund_requested']);
  const decide = (verb, token, body = { note: 'checked the ledger (sample)' }) => api('POST', `/api/agent-alerts/${alert.id}/refund/${verb}`, { token, body });
  assert.equal((await decide('approve', users.managerToken)).status, 403); // the requester cannot approve their own
  assert.equal((await decide('approve', users.salesManagerToken)).status, 403); // an alert role, but not a refund decider
  assert.equal((await decide('approve', users.sales2Token)).status, 403);
  assert.equal((await decide('approve', users.adminToken, { note: '' })).status, 400);
  const approved = await decide('approve', users.adminToken);
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.deepEqual([approved.body.refundRequest.status, approved.body.refundRequest.decidedByName], ['approved', 'Sample admin']);
  assert.equal(approved.body.timeline.at(-1).action, 'refund_approved');
  assert.equal((await decide('approve', users.adminToken)).status, 409);
  assert.equal((await decide('reject', users.adminToken)).status, 409);
  // nothing else moved: the alert is still just resolved, with no booking or payment fields touched
  const row = await M.AgentAlert.findById(alert.id).lean();
  assert.equal(row.status, 'resolved');
  assert.equal(row.bookingId, null);

  // the duty holder (a sales login) can reject; the requester can withdraw (reject) their own request
  const second = await raisePayment(bot, 'Second payment alert (sample)');
  await api('POST', `/api/agent-alerts/${second.id}/resolve`, { token: users.adminToken, body: { note: 'sample refund request', resolution: 'refund_requested' } });
  const rej = await api('POST', `/api/agent-alerts/${second.id}/refund/reject`, { token: users.salesToken, body: { note: 'not a duplicate after all (sample)' } });
  assert.equal(rej.status, 200);
  assert.equal(rej.body.refundRequest.status, 'rejected');
  const third = await raisePayment(bot, 'Third payment alert (sample)');
  await api('POST', `/api/agent-alerts/${third.id}/resolve`, { token: users.adminToken, body: { note: 'sample refund request', resolution: 'refund_requested' } });
  assert.equal((await api('POST', `/api/agent-alerts/${third.id}/refund/approve`, { token: users.adminToken, body: { note: 'self approval (sample)' } })).status, 403);
  assert.equal((await api('POST', `/api/agent-alerts/${third.id}/refund/reject`, { token: users.adminToken, body: { note: 'withdrawn (sample)' } })).status, 200);
  assert.equal((await api('POST', '/api/agent-alerts/zzz/refund/approve', { token: users.adminToken, body: { note: 'sample note' } })).status, 404);
  // a resolution that is not a refund creates no request
  const plain = await raisePayment(bot, 'Plain alert (sample)');
  const r = await api('POST', `/api/agent-alerts/${plain.id}/resolve`, { token: users.adminToken, body: { note: 'moved the date (sample)', resolution: 'moved_date' } });
  assert.equal(r.body.refundRequest, null);
  const acts = await actions();
  for (const a of ['alert.refund_request:ok', 'alert.refund_approve:ok', 'alert.refund_approve:refused', 'alert.refund_reject:ok']) assert.ok(acts.includes(a), a);
});

// ── D22 scopes, D23 audit ──────────────────────────────────────────────────────

test('D22 a bot client needs the right scope for each new route; the four new scopes can be given to a client; an old client keeps what it had', { skip }, async () => {
  const lead = await mkLead();
  const only = await makeBot(['leads:write']);
  const probes = [
    ['POST', '/api/bot/route', { leadId: String(lead._id) }],
    ['GET', `/api/bot/leads/${lead._id}/history`],
    ['POST', '/api/bot/handovers', { leadId: String(lead._id), reason: 'other', summary: 'sample' }],
    ['POST', '/api/bot/messages', { leadId: String(lead._id), direction: 'inbound', text: 'x' }],
  ];
  for (const [method, path, body] of probes) {
    const r = await api(method, path, { token: only.token, body });
    assert.equal(r.status, 403, path);
    assert.match(r.body.message, /scope/);
  }
  assert.equal((await api('POST', '/api/bot/leads/upsert', { token: only.token, body: { phone: lead.phone, source: 'x' } })).status, 200);
  // each scope opens exactly its own route
  const scoped = { 'route:decide': probes[0], 'leads:read': probes[1], 'handovers:write': probes[2], 'messages:write': probes[3] };
  for (const [scope, [method, path, body]] of Object.entries(scoped)) {
    const bot = await makeBot([scope]);
    const r = await api(method, path, { token: bot.token, body });
    assert.notEqual(r.status, 403, scope);
    for (const [otherScope, [m2, p2, b2]] of Object.entries(scoped)) {
      if (otherScope !== scope) assert.equal((await api(m2, p2, { token: bot.token, body: b2 })).status, 403, `${scope} must not open ${otherScope}`);
    }
  }
  const bad = await api('POST', '/api/agent-bot-clients', { token: users.adminToken, body: { name: 'x bot', scopes: ['route:decide', 'rule:the-world'] } });
  assert.equal(bad.status, 400);
  assert.equal((await api('POST', '/api/bot/route', { body: { leadId: String(lead._id) } })).status, 401);
});

test('D23 every new action writes one audit entry with the contract name, the right actor type and no customer text', { skip }, async () => {
  const bot = await makeBot();
  await hybrid();
  await settings({ paymentAlertEscalationMinutes: 10, alertDuties: { payment_alert_backup: [String(users.sales2._id)], payment_alert_owner: [String(users.sales._id)] } });
  const lost = await lostLead({ phone: '9000000090' });
  await route(bot, { leadId: String(lost._id), pincode: '111111', eventDate: day(90), market: 'bangalore' }); // reopen + route + handover
  const lead = await mkLead({ agentMarket: 'bangalore' });
  const h = await sampleHandover(bot, lead._id); // bot.handovers.create
  await api('POST', `/api/agent-handovers/${h.id}/assign`, { token: users.managerToken, body: { userId: String(users.sales._id) } });
  await api('POST', `/api/agent-handovers/${h.id}/return-to-ai`, { token: users.salesToken, body: { note: 'back to the AI (sample)' } });
  const h2 = await sampleHandover(bot, lead._id, 'complaint');
  await api('POST', `/api/agent-handovers/${h2.id}/take-over`, { token: users.salesToken, body: {} });
  await api('POST', `/api/agent-handovers/${h2.id}/resolve`, { token: users.salesToken, body: { note: 'sorted (sample)' } });
  await api('POST', '/api/bot/messages', { token: bot.token, body: { leadId: String(lead._id), direction: 'inbound', text: 'Private sample words' } });
  const drafts = [];
  for (const t of ['Draft one (sample)', 'Draft two (sample)', 'Draft three (sample)']) {
    drafts.push((await api('POST', '/api/bot/messages', { token: bot.token, body: { leadId: String(lead._id), direction: 'outbound_draft', text: t } })).body.message);
  }
  await api('POST', `/api/agent-messages/${drafts[0].id}/approve`, { token: users.salesToken });
  await api('POST', `/api/agent-messages/${drafts[1].id}/edit-approve`, { token: users.salesToken, body: { text: 'Edited (sample)' } });
  await api('POST', `/api/agent-messages/${drafts[2].id}/reject`, { token: users.salesToken, body: {} });
  await api('POST', `/api/agent-conversations/${lead._id}/notes`, { token: users.salesToken, body: { text: 'A private note (sample)' } });
  await api('PUT', `/api/agent-leads/${lead._id}/not-booked-reason`, { token: users.salesToken, body: { code: 'price' } });
  await api('GET', `/api/bot/leads/${lead._id}/history`, { token: bot.token });
  const alert = await raisePayment(bot);
  await escalation.runAlertEscalation(new Date(Date.now() + 11 * 60_000));
  await api('POST', `/api/agent-alerts/${alert.id}/resolve`, { token: users.managerToken, body: { note: 'refund wanted (sample)', resolution: 'refund_requested' } });
  await api('POST', `/api/agent-alerts/${alert.id}/refund/approve`, { token: users.adminToken, body: { note: 'checked (sample)' } });
  const alert2 = await raisePayment(bot, 'Another one (sample)');
  await api('POST', `/api/agent-alerts/${alert2.id}/resolve`, { token: users.managerToken, body: { note: 'refund wanted (sample)', resolution: 'refund_requested' } });
  await api('POST', `/api/agent-alerts/${alert2.id}/refund/reject`, { token: users.adminToken, body: { note: 'no (sample)' } });

  const rows = await auditRows();
  const names = new Set(rows.map((r) => r.action));
  const expected = [
    'bot.route.decide', 'bot.leads.history', 'bot.leads.reopen', 'bot.handovers.create', 'handover.create', 'handover.assign', 'handover.take_over',
    'handover.return_to_ai', 'handover.resolve', 'bot.messages.inbound', 'bot.messages.draft', 'message.approve', 'message.edit_approve', 'message.reject',
    'message.note', 'lead.not_booked_reason', 'alert.escalate', 'alert.refund_request', 'alert.refund_approve', 'alert.refund_reject',
  ];
  for (const a of expected) assert.ok(names.has(a), `missing audit action ${a}`);
  const actorOf = (a) => rows.find((r) => r.action === a).actorType;
  for (const a of ['bot.route.decide', 'bot.leads.history', 'bot.leads.reopen', 'bot.handovers.create', 'bot.messages.inbound', 'bot.messages.draft']) assert.equal(actorOf(a), 'bot', a);
  for (const a of ['handover.create', 'alert.escalate']) assert.equal(actorOf(a), 'system', a);
  for (const a of ['handover.assign', 'handover.take_over', 'handover.return_to_ai', 'handover.resolve', 'message.approve', 'message.edit_approve', 'message.reject', 'message.note', 'lead.not_booked_reason', 'alert.refund_request', 'alert.refund_approve', 'alert.refund_reject']) {
    assert.equal(actorOf(a), 'staff', a);
    assert.ok(rows.find((r) => r.action === a).actorName.startsWith('Sample '), a);
  }
  // one entry per call: three drafts, three decisions
  assert.equal(rows.filter((r) => r.action === 'bot.messages.draft').length, 3);
  assert.equal(rows.filter((r) => /^message\.(approve|edit_approve|reject)$/.test(r.action)).length, 3);
  // no customer words and no phone number in any entry
  for (const r of rows) assert.doesNotMatch(`${r.summary} ${JSON.stringify(r.details ?? {})}`, /Private sample|Draft one|Edited \(sample\)|A private note|9000000\d\d/, r.action);
});

// ── service areas ──────────────────────────────────────────────────────────────

test('the service-area loader checks every row, adds or replaces, and the router uses what was loaded', { skip }, async () => {
  const svc = await import('../services/serviceAreas.js');
  assert.equal((await svc.loadServiceAreas([])).ok, false);
  assert.equal((await svc.loadServiceAreas([{ pincode: '12', market: 'bangalore' }])).ok, false);
  assert.equal(await M.ServiceArea.countDocuments({}), 3); // nothing half-loaded
  assert.deepEqual(await svc.loadServiceAreas([{ pincode: '444444', market: 'chennai', city: 'Sample' }, { pincodePrefix: '5555', market: 'bangalore' }]), { ok: true, count: 2 });
  assert.equal(await M.ServiceArea.countDocuments({}), 5);
  await svc.loadServiceAreas([{ pincode: '444444', market: 'bangalore' }]); // upsert: no duplicate
  assert.equal(await M.ServiceArea.countDocuments({ pincode: '444444' }), 1);
  assert.equal((await svc.findServiceArea('444444')).market, 'bangalore');
  assert.equal((await svc.findServiceArea('555599')).market, 'bangalore');
  assert.equal(await svc.findServiceArea('666666'), null);
  assert.equal(await svc.findServiceArea(''), null);
  await svc.loadServiceAreas([{ pincode: '777777', market: 'chennai' }], { mode: 'replace' });
  assert.equal(await M.ServiceArea.countDocuments({}), 1);
  const bot = await makeBot();
  const lead = await mkLead();
  const r = await route(bot, { leadId: String(lead._id), pincode: '777777', eventDate: day(200) });
  assert.deepEqual([r.body.route, r.body.market], ['ai', 'chennai']);
  // with no list loaded at all, every pincode is outside the served areas
  await M.ServiceArea.deleteMany({});
  const none = await route(bot, { leadId: String(lead._id), pincode: '777777', eventDate: day(200) });
  assert.equal(none.body.route, 'outside_area');
});

test('the models carry the new fields and the existing Lead documents are unchanged where nothing was set', { skip }, async () => {
  const lead = await mkLead();
  const raw = await M.Lead.collection.findOne({ _id: lead._id });
  assert.equal('notBookedReason' in raw, false);
  assert.equal('agentRoute' in raw, false);
  assert.equal(raw.reopenCount, 0);
  assert.equal(raw.reopenedAt, null);
  assert.equal(raw.agentMarket, '');
  const alert = await M.AgentAlert.create({ kind: 'system', severity: 'normal', title: 'sample' });
  const rawAlert = await M.AgentAlert.collection.findOne({ _id: alert._id });
  assert.equal(rawAlert.escalationLevel, 0);
  assert.equal(rawAlert.escalatedAt, null);
  assert.equal('refundRequest' in rawAlert, false);
  const idx = await M.AgentHandover.collection.indexes();
  assert.ok(idx.some((i) => i.name === 'one_open_per_lead_and_reason' && i.unique));
  const midx = await M.AgentMessage.collection.indexes();
  assert.ok(midx.some((i) => i.name === 'one_per_external_id' && i.unique));
});
