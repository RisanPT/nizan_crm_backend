// Option B (marketlessLeadMode: a lead that has NO market yet) through the real routers and a real MongoDB. Skipped unless a test
// database is given:
//   AGENT_TEST_MONGO_URI=mongodb://127.0.0.1:27018/nizan_agent_test node --test tests/agentMarketless.db.test.js
// It refuses (fails loudly) any database that is not on this machine or whose name does not contain "test", and uses its OWN database
// (the given name plus "_marketless"), dropped at the end. Every name, phone number, pincode, package and amount below is SAMPLE data
// (the pincodes 111111 and 555555 are not real places; the amounts are not the business's prices).
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const given = process.env.AGENT_TEST_MONGO_URI;
const uri = given ? (given.includes('?') ? given.replace('?', '_marketless?') : `${given}_marketless`) : '';
const skip = uri ? false : 'AGENT_TEST_MONGO_URI is not set';
if (uri && !/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[^/?]*test[^/?]*(\?.*)?$/i.test(uri)) {
  throw new Error('Refusing to run: the database must be on this machine (127.0.0.1 or localhost) and its name must contain "test".');
}

process.env.JWT_SECRET = 'test-only-secret-not-used-anywhere-else';
process.env.BOT_RATE_LIMIT_MAX = '500';
process.env.BOT_LOGIN_MAX = '50';

const ALL_SCOPES = ['leads:write', 'availability:read', 'alerts:write', 'route:decide', 'leads:read', 'handovers:write', 'messages:write', 'quotes:write', 'settings:read'];

let mongoose, jwt, server, base;
const M = {};
let limiters, ist;
const users = {};
const sample = {};
let phoneSeq = 0;

const api = async (method, path, { token, body } = {}) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json };
};

const staffToken = (u) => jwt.sign({ id: String(u._id) }, process.env.JWT_SECRET, { expiresIn: '1h' });

const makeBot = async (scopes = ALL_SCOPES) => {
  const r = await api('POST', '/api/agent-bot-clients', { token: users.adminToken, body: { name: 'Sample Option B bot', scopes } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const login = await api('POST', '/api/bot/login', { body: { clientId: r.body.client.id, secret: r.body.secret } });
  assert.equal(login.status, 200);
  return { id: r.body.client.id, token: login.body.token };
};

const settings = (changes, reason = 'option b test (sample)', token = users.adminToken) => api('PUT', '/api/agent-settings', { token, body: { changes, reason } });
const must = async (p) => {
  const r = await p;
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r;
};
const hybridLess = () => must(settings({ marketlessLeadMode: 'hybrid' }, 'Sample: let the AI draft the city question'));

const day = (n) => ist.addDays(ist.todayIst(), n);
const mkLead = (over = {}) => {
  phoneSeq += 1;
  return M.Lead.create({ name: 'Sample Kavya Rao', phone: `90000002${String(phoneSeq).padStart(2, '0')}`, source: 'WhatsApp (Organic)', ...over });
};
const draftBody = (lead, over = {}) => ({ leadId: String(lead._id), direction: 'outbound_draft', text: 'Which city is your wedding in? (sample)', language: 'en', ...over });
const draft = (bot, lead, over) => api('POST', '/api/bot/messages', { token: bot.token, body: draftBody(lead, over) });
const config = (bot, q) => api('GET', `/api/bot/agent-config${q}`, { token: bot.token });
const route = (bot, body) => api('POST', '/api/bot/route', { token: bot.token, body: { trigger: 'inbound_message', ...body } });
const auditRows = (filter = {}) => M.AgentAuditLog.find(filter).sort({ at: 1 }).lean();
const conversationOf = async (lead) => (await api('GET', '/api/agent-conversations', { token: users.managerToken })).body.items.find((i) => i.leadId === String(lead._id) || i.lead?.id === String(lead._id));

before(async () => {
  if (skip) return;
  mongoose = (await import('mongoose')).default;
  jwt = (await import('jsonwebtoken')).default;
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  const express = (await import('express')).default;
  for (const n of ['AgentAuditLog', 'AgentBotClient', 'AgentSettings', 'AgentSettingsChange', 'Lead', 'User', 'AgentHandover', 'AgentMessage', 'AgentQuote', 'ServiceArea', 'Notification', 'Package']) {
    M[n] = (await import(`../models/${n}.js`)).default;
  }
  limiters = await import('../middleware/botAuthMiddleware.js');
  ist = await import('../utils/istDate.js');

  const app = express();
  app.use(express.json());
  app.use('/api/agent-settings', (await import('../routes/agentSettingsRoutes.js')).default);
  app.use('/api/agent-bot-clients', (await import('../routes/agentBotClientRoutes.js')).default);
  app.use('/api/agent-handovers', (await import('../routes/agentHandoverRoutes.js')).default);
  app.use('/api/agent-conversations', (await import('../routes/agentConversationRoutes.js')).default);
  app.use('/api/agent-messages', (await import('../routes/agentMessageRoutes.js')).default);
  app.use('/api/bot', (await import('../routes/botRoutes.js')).default);
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;

  // This database is this file's own: start it empty.
  await mongoose.connection.dropDatabase();
  for (const m of Object.values(M)) await m.syncIndexes();
  for (const [key, role] of [['admin', 'admin'], ['manager', 'manager'], ['sales', 'sales']]) {
    users[key] = await M.User.create({ name: `Sample ${key}`, email: `${key}@agent-marketless-test.example`, password: 'test-password-1', role });
    users[`${key}Token`] = staffToken(users[key]);
  }
  sample.pkg = await M.Package.create({ name: 'Sample Package (option b test)', price: 11111, advanceAmount: 1111 });
});

beforeEach(async () => {
  if (skip) return;
  await M.AgentAuditLog.collection.deleteMany({}); // the model refuses deletes on purpose; this is this file's own test database
  for (const n of ['AgentBotClient', 'AgentSettings', 'AgentSettingsChange', 'AgentHandover', 'AgentMessage', 'AgentQuote', 'ServiceArea', 'Notification', 'Lead']) await M[n].deleteMany({});
  limiters.apiLimiter.reset();
  limiters.loginLimiter.reset();
  limiters.loginIpLimiter.reset();
  phoneSeq = 0;
  await M.ServiceArea.create([{ pincode: '111111', market: 'bangalore', city: 'Sample Bangalore' }]);
});

after(async () => {
  if (skip) return;
  await new Promise((r) => server.close(r));
  await mongoose.connection.dropDatabase(); // the "_marketless" test database made for this file (its name contains "test", checked above)
  await mongoose.disconnect();
});

test('default (manual): a market-less lead gets 409 AGENT_MODE_MANUAL as before; config unknown = manual; the router says mode_manual', { skip }, async () => {
  const bot = await makeBot();
  const lead = await mkLead();
  assert.equal(lead.agentMarket, '');
  const s = await api('GET', '/api/agent-settings', { token: users.salesToken });
  assert.equal(s.body.settings.marketlessLeadMode, 'manual');

  const r = await draft(bot, lead);
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.code, 'AGENT_MODE_MANUAL');
  assert.equal(await M.AgentMessage.countDocuments(), 0);
  assert.deepEqual((await auditRows({ action: 'bot.messages.draft' })).map((a) => a.result), ['refused']);

  const c = await config(bot, '?market=unknown');
  assert.equal(c.status, 200);
  assert.deepEqual(c.body, { market: 'unknown', model: null, effort: null, enabledLanguages: null, mode: 'manual', quotesEnabled: false, sendEnabled: false, stopped: false, callsEnabled: false, callingHours: null, maxCallAttempts: null, voiceNotesEnabled: false });
  assert.equal((await config(bot, '')).status, 400); // a missing market is still refused
  assert.equal((await config(bot, '?market=')).status, 400);

  const rt = await route(bot, { leadId: String(lead._id) });
  assert.equal(rt.status, 200, JSON.stringify(rt.body));
  assert.deepEqual([rt.body.route, rt.body.reason, rt.body.market], ['ask_location', 'missing_location', '']);
  assert.ok(rt.body.notes.includes('mode_manual'));

  // the inbound message is always stored; the console shows the lead as manual
  assert.equal((await api('POST', '/api/bot/messages', { token: bot.token, body: { leadId: String(lead._id), direction: 'inbound', text: 'Hi, price? (sample)' } })).status, 201);
  assert.equal((await conversationOf(lead)).botStatus, 'manual');
});

test('the setting: admin only, a reason, never automatic or ai; the change is in the history and the audit log', { skip }, async () => {
  assert.equal((await settings({ marketlessLeadMode: 'hybrid' }, 'sample', users.managerToken)).status, 401); // the existing admin guard answers 401
  assert.equal((await settings({ marketlessLeadMode: 'hybrid' }, 'sample', users.salesToken)).status, 401);
  assert.equal((await api('PUT', '/api/agent-settings', { token: users.adminToken, body: { changes: { marketlessLeadMode: 'hybrid' } } })).status, 400); // no reason
  for (const bad of ['automatic', 'ai', 'Hybrid', true]) {
    const r = await settings({ marketlessLeadMode: bad });
    assert.equal(r.status, 400, `accepted ${JSON.stringify(bad)}`);
  }
  assert.equal(await M.AgentSettingsChange.countDocuments(), 0);
  assert.equal((await api('GET', '/api/agent-settings', { token: users.salesToken })).body.settings.marketlessLeadMode, 'manual');

  const saved = await hybridLess();
  assert.equal(saved.body.changed, 1);
  const hist = await M.AgentSettingsChange.find({ field: 'marketlessLeadMode' }).lean();
  assert.deepEqual(hist.map((h) => [h.from, h.to, h.reason, h.byName]), [['manual', 'hybrid', 'Sample: let the AI draft the city question', 'Sample admin']]);
  const audit = (await auditRows({ action: 'settings.update', result: 'ok' })).pop();
  assert.match(audit.summary, /marketlessLeadMode manual -> hybrid/);
  assert.ok((await auditRows({ action: 'settings.update', result: 'refused' })).length >= 5);

  // and back to manual, with a reason
  await must(settings({ marketlessLeadMode: 'manual' }, 'Sample: back to staff by hand'));
  assert.equal((await api('GET', '/api/agent-settings', { token: users.salesToken })).body.settings.marketlessLeadMode, 'manual');
});

test('hybrid: the market-less draft is stored for staff (nothing sent); config unknown = hybrid; the router no longer says mode_manual', { skip }, async () => {
  await hybridLess();
  const bot = await makeBot();
  const lead = await mkLead();

  const rt = await route(bot, { leadId: String(lead._id) });
  assert.deepEqual([rt.body.route, rt.body.market], ['ask_location', '']);
  assert.equal(rt.body.notes.includes('mode_manual'), false);

  const r = await draft(bot, lead);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual([r.body.message.direction, r.body.message.deliveredAt, r.body.message.createdBy], ['outbound_draft', null, 'bot:Sample Option B bot']);
  assert.equal((await conversationOf(lead)).botStatus, 'active');

  const c = await config(bot, '?market=unknown');
  assert.deepEqual(c.body, { market: 'unknown', model: null, effort: null, enabledLanguages: null, mode: 'hybrid', quotesEnabled: false, sendEnabled: false, stopped: false, callsEnabled: false, callingHours: null, maxCallAttempts: null, voiceNotesEnabled: false });
  assert.equal((await config(bot, '?market=bangalore')).body.mode, 'manual'); // the markets are unchanged

  // staff approve: a status change only, never sent
  const ok = await api('POST', `/api/agent-messages/${r.body.message.id}/approve`, { token: users.salesToken });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const m = await M.AgentMessage.findById(r.body.message.id).lean();
  assert.deepEqual([m.direction, m.deliveredAt], ['outbound_approved', null]);

  // a lead WITH a market in manual mode is still refused
  const blr = await mkLead({ agentMarket: 'bangalore' });
  assert.equal((await draft(bot, blr)).body.code, 'AGENT_MODE_MANUAL');
  // once the router learns the market, the market's own mode applies again (bangalore is manual)
  const known = await route(bot, { leadId: String(lead._id), pincode: '111111', eventDate: day(200) });
  assert.equal(known.body.market, 'bangalore');
  assert.ok(known.body.notes.includes('mode_manual'));
  assert.equal((await draft(bot, lead)).body.code, 'AGENT_MODE_MANUAL');
});

test('hybrid: the admin stop (423) and a person taking over (409 BOT_PAUSED) still refuse the market-less draft', { skip }, async () => {
  await hybridLess();
  const bot = await makeBot();
  const lead = await mkLead();

  await must(api('POST', '/api/agent-settings/stop', { token: users.adminToken, body: { functions: ['sales'], reason: 'sample drill' } }));
  const stopped = await draft(bot, lead);
  assert.deepEqual([stopped.status, stopped.body.code], [423, 'AGENT_STOPPED']);
  const c = await config(bot, '?market=unknown');
  assert.deepEqual([c.status, c.body.mode, c.body.stopped, c.body.sendEnabled], [200, 'manual', true, false]);
  assert.equal((await conversationOf(lead)) ?? null, null); // no message stored
  await must(api('POST', '/api/agent-settings/resume', { token: users.adminToken, body: { functions: ['sales'], reason: 'sample drill over' } }));

  const h = await api('POST', '/api/bot/handovers', { token: bot.token, body: { leadId: String(lead._id), reason: 'asked_for_person', summary: 'The customer asked for a person (sample).' } });
  assert.ok([200, 201].includes(h.status), JSON.stringify(h.body));
  const took = await api('POST', `/api/agent-handovers/${h.body.handover.id}/take-over`, { token: users.salesToken, body: {} });
  assert.equal(took.status, 200, JSON.stringify(took.body));
  const paused = await draft(bot, lead);
  assert.deepEqual([paused.status, paused.body.code], [409, 'BOT_PAUSED']);
  assert.equal(await M.AgentMessage.countDocuments({ direction: 'outbound_draft' }), 0);
});

test('hybrid: quotes and outbound_sent stay refused for a market-less lead, even with every market switched on', { skip }, async () => {
  await hybridLess();
  await must(settings({
    quotesEnabled: { kerala: true, bangalore: true, chennai: true },
    sendEnabled: { kerala: true, bangalore: true, chennai: true },
    quotePackageIds: [String(sample.pkg._id)],
  }));
  const bot = await makeBot();
  const lead = await mkLead();

  const q = await api('POST', '/api/bot/quotes', { token: bot.token, body: { leadId: String(lead._id), packageId: String(sample.pkg._id), eventDate: day(200), venue: { pincode: '555555' } } });
  assert.equal(q.status, 400, JSON.stringify(q.body));
  assert.match(q.body.message, /market is not known/);
  assert.equal(await M.AgentQuote.countDocuments(), 0);

  const sent = await api('POST', '/api/bot/messages', { token: bot.token, body: { leadId: String(lead._id), direction: 'outbound_sent', providerMessageId: 'wamid.SAMPLE-OPTB-1', text: 'Sample text' } });
  assert.deepEqual([sent.status, sent.body.code], [409, 'SEND_DISABLED']);
  assert.equal(await M.AgentMessage.countDocuments({ direction: 'outbound_sent' }), 0);

  // the draft itself is fine (hybrid), and recording it as sent is still refused
  const d = await draft(bot, lead);
  assert.equal(d.status, 201);
  const fromDraft = await api('POST', '/api/bot/messages', { token: bot.token, body: { leadId: String(lead._id), direction: 'outbound_sent', providerMessageId: 'wamid.SAMPLE-OPTB-2', draftId: d.body.message.id } });
  assert.deepEqual([fromDraft.status, fromDraft.body.code], [409, 'SEND_DISABLED']);
  const still = await M.AgentMessage.findById(d.body.message.id).lean();
  assert.deepEqual([still.direction, still.deliveredAt], ['outbound_draft', null]); // still waiting for staff
});
