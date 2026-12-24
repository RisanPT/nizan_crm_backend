// Calls and the marketing console through the real routers and a real MongoDB. Skipped unless a test database is given:
//   AGENT_TEST_MONGO_URI=mongodb://127.0.0.1:27018/nizan_agent_test node --test tests/agentCallsMarketing.db.test.js
// It refuses (fails loudly) any database that is not on this machine or whose name does not contain "test", and uses its OWN database
// (the given name plus "_callsmkt"), dropped at the end. Every name, phone number, pincode, offer, amount and date below is SAMPLE data.
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const given = process.env.AGENT_TEST_MONGO_URI;
const uri = given ? (given.includes('?') ? given.replace('?', '_callsmkt?') : `${given}_callsmkt`) : '';
const skip = uri ? false : 'AGENT_TEST_MONGO_URI is not set';
if (uri && !/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[^/?]*test[^/?]*(\?.*)?$/i.test(uri)) {
  throw new Error('Refusing to run: the database must be on this machine (127.0.0.1 or localhost) and its name must contain "test".');
}

process.env.JWT_SECRET = 'test-only-secret-not-used-anywhere-else';
process.env.BOT_RATE_LIMIT_MAX = '1000';
process.env.BOT_LOGIN_MAX = '50';

const SCOPES = ['leads:write', 'settings:read', 'calls:write', 'calls:read', 'marketing:write'];
const PRESET = 'Sample preset offer (test only)';
const SAMPLE_NAME = 'Sample Kavya Rao';
const SAMPLE_PHONE_TAIL = '9000000';

let mongoose, jwt, server, base;
const M = {};
let limiters, ist;
const users = {};
let phoneSeq = 0;
let callSeq = 0;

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
const makeBot = async (scopes = SCOPES) => {
  const r = await api('POST', '/api/agent-bot-clients', { token: users.adminToken, body: { name: 'Sample calls bot', scopes } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const login = await api('POST', '/api/bot/login', { body: { clientId: r.body.client.id, secret: r.body.secret } });
  assert.equal(login.status, 200);
  return { id: r.body.client.id, token: login.body.token };
};
const settings = (changes, reason = 'calls and marketing test (sample)', token = users.adminToken) => api('PUT', '/api/agent-settings', { token, body: { changes, reason } });
const must = async (p, status = 200) => {
  const r = await p;
  assert.equal(r.status, status, JSON.stringify(r.body));
  return r;
};
const mkLead = (over = {}) => {
  phoneSeq += 1;
  return M.Lead.create({ name: SAMPLE_NAME, phone: `${SAMPLE_PHONE_TAIL}${String(phoneSeq).padStart(3, '0')}`, source: 'WhatsApp', agentMarket: 'bangalore', ...over });
};
const callBody = (lead, over = {}) => {
  callSeq += 1;
  return { leadId: String(lead._id), direction: 'outbound', provider: 'sample-provider', providerCallId: `sample-call-${callSeq}`, ...over };
};
const call = (bot, body) => api('POST', '/api/bot/calls', { token: bot.token, body });
const auditActions = async () => (await M.AgentAuditLog.find({}).lean()).map((a) => a.action);

// The current Indian time and a window that holds it (or not), so the tests do not depend on the hour they run at.
const nowHhmm = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(11, 16);
const openAllDay = { start: '00:00', end: '23:59' };
const closedNow = () => (nowHhmm() < '12:00' ? { start: '12:00', end: '23:59' } : { start: '00:00', end: '11:59' });
const callsOn = (market = 'bangalore', extra = {}) => must(settings({ callsEnabled: { [market]: true }, callingHours: { [market]: openAllDay }, ...extra }));

before(async () => {
  if (skip) return;
  mongoose = (await import('mongoose')).default;
  jwt = (await import('jsonwebtoken')).default;
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  const express = (await import('express')).default;
  for (const n of ['AgentAuditLog', 'AgentBotClient', 'AgentSettings', 'AgentSettingsChange', 'Lead', 'User', 'AgentCall', 'AgentContactPref', 'AdBrief', 'AdDraft', 'Booking', 'Campaign', 'Counter']) {
    M[n] = (await import(`../models/${n}.js`)).default;
  }
  limiters = await import('../middleware/botAuthMiddleware.js');
  ist = await import('../utils/istDate.js');
  const app = express();
  app.use(express.json());
  app.use('/api/agent-settings', (await import('../routes/agentSettingsRoutes.js')).default);
  app.use('/api/agent-bot-clients', (await import('../routes/agentBotClientRoutes.js')).default);
  app.use('/api/agent-calls', (await import('../routes/agentCallRoutes.js')).default);
  app.use('/api/agent-marketing', (await import('../routes/agentMarketingRoutes.js')).default);
  app.use('/api/bot', (await import('../routes/botRoutes.js')).default);
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;
  await mongoose.connection.dropDatabase();
  for (const m of Object.values(M)) await m.syncIndexes();
  for (const [key, role] of [['admin', 'admin'], ['manager', 'manager'], ['salesManager', 'sales_manager'], ['sales', 'sales'], ['marketing', 'marketing'], ['mktManager', 'marketing_manager'], ['artist', 'artist']]) {
    users[key] = await M.User.create({ name: `Sample ${key}`, email: `${key}@agent-callsmkt-test.example`, password: 'test-password-1', role });
    users[`${key}Token`] = staffToken(users[key]);
  }
});

beforeEach(async () => {
  if (skip) return;
  await M.AgentAuditLog.collection.deleteMany({}); // the model refuses deletes on purpose; this is this file's own test database
  for (const n of ['AgentBotClient', 'AgentSettings', 'AgentSettingsChange', 'Lead', 'AgentCall', 'AgentContactPref', 'AdBrief', 'AdDraft', 'Booking', 'Campaign']) await M[n].deleteMany({});
  limiters.apiLimiter.reset();
  limiters.loginLimiter.reset();
  limiters.loginIpLimiter.reset();
});

after(async () => {
  if (skip) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((r) => server.close(r));
});

test('calls OFF by default: outbound refused, inbound always recorded, idempotent on providerCallId; the config says so', { skip }, async () => {
  const bot = await makeBot();
  const lead = await mkLead();
  const cfg = await must(api('GET', '/api/bot/agent-config?market=bangalore', { token: bot.token }));
  assert.deepEqual([cfg.body.callsEnabled, cfg.body.callingHours, cfg.body.maxCallAttempts], [false, { start: '09:00', end: '21:00' }, 3]);
  const unknown = await must(api('GET', '/api/bot/agent-config?market=unknown', { token: bot.token }));
  assert.deepEqual([unknown.body.callsEnabled, unknown.body.callingHours, unknown.body.maxCallAttempts], [false, null, null]);

  const out = await call(bot, callBody(lead));
  assert.deepEqual([out.status, out.body.code], [409, 'CALLS_DISABLED']);
  assert.equal(await M.AgentCall.countDocuments(), 0);

  const inbound = callBody(lead, { direction: 'inbound', status: 'answered', recordingConsent: true, language: 'en' });
  const r1 = await must(call(bot, inbound), 201);
  assert.equal(r1.body.created, true);
  assert.equal(r1.body.call.attemptNo, null);
  assert.equal(r1.body.call.market, 'bangalore');
  assert.equal(r1.body.call.lead.name, SAMPLE_NAME);
  const again = await must(call(bot, inbound), 200);
  assert.deepEqual([again.body.created, again.body.call.id], [false, r1.body.call.id]);
  const other = await mkLead();
  const clash = await call(bot, { ...inbound, leadId: String(other._id) });
  assert.deepEqual([clash.status, clash.body.code], [409, 'PROVIDER_ID_IN_USE']);

  // a client without the calls scopes
  const noScope = await makeBot(['leads:write']);
  assert.equal((await call(noScope, callBody(lead, { direction: 'inbound' }))).status, 403);
  assert.equal((await api('GET', `/api/bot/leads/${lead._id}/calls`, { token: noScope.token })).status, 403);
  assert.equal((await call(bot, { ...callBody(lead), leadId: '0123456789abcdef01234567' })).status, 404);
  assert.equal((await call(bot, { ...callBody(lead), direction: 'sideways' })).status, 400);

  const actions = await auditActions();
  assert.ok(actions.filter((a) => a === 'bot.calls.create').length >= 4);
  const refused = await M.AgentAuditLog.findOne({ action: 'bot.calls.create', result: 'refused' }).lean();
  assert.ok(!refused.summary.includes(SAMPLE_PHONE_TAIL));
});

test('the call settings: admin only with a reason, hours must start before they end, history and audit kept', { skip }, async () => {
  assert.equal((await settings({ callsEnabled: { chennai: true } }, 'sample', users.managerToken)).status, 401);
  assert.equal((await settings({ callsEnabled: { chennai: true } }, '')).status, 400);
  const bad = await settings({ callingHours: { chennai: { start: '22:00' } } });
  assert.equal(bad.status, 400);
  assert.match(bad.body.message, /callingHours\.chennai/);
  assert.equal((await settings({ maxCallAttempts: { chennai: 7 } })).status, 400);
  const ok = await must(settings({ callsEnabled: { chennai: true }, callingHours: { chennai: { start: '10:00', end: '19:30' } }, maxCallAttempts: { chennai: 2 } }, 'Sample: pilot calls in Chennai'));
  assert.equal(ok.body.changed, 4);
  const hist = await M.AgentSettingsChange.find({}).lean();
  assert.deepEqual(hist.map((h) => h.field).sort(), ['callingHours.chennai.end', 'callingHours.chennai.start', 'callsEnabled.chennai', 'maxCallAttempts.chennai']);
  assert.ok(hist.every((h) => h.reason === 'Sample: pilot calls in Chennai'));
  assert.ok((await auditActions()).includes('settings.update'));
  // switched back OFF
  await must(settings({ callsEnabled: { chennai: false } }, 'Sample: end of the test'));
});

test('outbound when ON: attempts counted since the last connected call, hours, do-not-call, a lead without a market', { skip }, async () => {
  const bot = await makeBot();
  await callsOn('bangalore', { maxCallAttempts: { bangalore: 2 } });
  const lead = await mkLead();
  const a1 = await must(call(bot, callBody(lead, { status: 'no_answer' })), 201);
  const a2 = await must(call(bot, callBody(lead, { status: 'busy' })), 201);
  assert.deepEqual([a1.body.call.attemptNo, a2.body.call.attemptNo], [1, 2]);
  const third = await call(bot, callBody(lead));
  assert.deepEqual([third.status, third.body.code], [409, 'MAX_ATTEMPTS']);
  // the customer calls back and it connects: the count starts again
  await must(call(bot, callBody(lead, { direction: 'inbound', status: 'completed', outcome: 'callback_requested' })), 201);
  const after = await must(call(bot, callBody(lead)), 201);
  assert.equal(after.body.call.attemptNo, 1);
  const calls = await must(api('GET', `/api/bot/leads/${lead._id}/calls`, { token: bot.token }));
  assert.deepEqual(calls.body.attempts, { used: 1, max: 2, remaining: 1 });
  assert.equal(calls.body.doNotCall, false);
  assert.equal(calls.body.items.length, 4);

  // outside the calling hours
  const fresh = await mkLead();
  await must(settings({ callingHours: { bangalore: closedNow() } }));
  const late = await call(bot, callBody(fresh));
  assert.deepEqual([late.status, late.body.code], [409, 'OUTSIDE_CALLING_HOURS']);
  await must(settings({ callingHours: { bangalore: openAllDay } }));

  // do-not-call from the bot (chat), then the call is refused; inbound is still recorded
  const dnc = await must(api('POST', `/api/bot/leads/${fresh._id}/do-not-call`, { token: bot.token, body: { source: 'chat', reason: 'Asked in chat (sample)' } }));
  assert.deepEqual([dnc.body.changed, dnc.body.pref.doNotCall, dnc.body.pref.source], [true, true, 'chat']);
  assert.equal((await api('POST', `/api/bot/leads/${fresh._id}/do-not-call`, { token: bot.token, body: { value: false } })).status, 400);
  const refused = await call(bot, callBody(fresh));
  assert.deepEqual([refused.status, refused.body.code], [409, 'DO_NOT_CALL']);
  await must(call(bot, callBody(fresh, { direction: 'inbound', status: 'answered' })), 201);

  // a lead without a market is never called
  const marketless = await mkLead({ agentMarket: '' });
  assert.equal((await call(bot, callBody(marketless))).body.code, 'CALLS_DISABLED');
  // another market stays off
  assert.equal((await call(bot, callBody(await mkLead({ agentMarket: 'chennai' })))).body.code, 'CALLS_DISABLED');
});

test('PATCH: forward-only status moves; opted_out puts the lead on do-not-call; staff take it off (admin or manager only)', { skip }, async () => {
  const bot = await makeBot();
  await callsOn();
  const lead = await mkLead();
  const c = await must(call(bot, callBody(lead, { status: 'ringing' })), 201);
  const id = c.body.call.id;
  const up = await must(api('PATCH', `/api/bot/calls/${id}`, { token: bot.token, body: { status: 'answered', recordingConsent: true, language: 'kn' } }));
  assert.deepEqual([up.body.call.status, up.body.call.recordingConsent, up.body.call.language], ['answered', true, 'kn']);
  const done = await must(api('PATCH', `/api/bot/calls/${id}`, { token: bot.token, body: { status: 'completed', durationSec: 95, outcome: 'opted_out', summary: 'Asked not to be called again. Prefers WhatsApp.' } }));
  assert.equal(done.body.call.outcome, 'opted_out');
  const back = await api('PATCH', `/api/bot/calls/${id}`, { token: bot.token, body: { status: 'ringing' } });
  assert.deepEqual([back.status, back.body.code], [409, 'INVALID_STATUS_CHANGE']);
  assert.equal((await api('PATCH', `/api/bot/calls/${id}`, { token: bot.token, body: { summary: 'Call 9876543210 later' } })).status, 400);
  assert.equal((await api('PATCH', `/api/bot/calls/${id}`, { token: bot.token, body: { leadId: String(lead._id) } })).status, 400);
  assert.equal((await api('PATCH', '/api/bot/calls/0123456789abcdef01234567', { token: bot.token, body: { status: 'failed' } })).status, 404);
  const pref = await M.AgentContactPref.findOne({ leadId: lead._id }).lean();
  assert.deepEqual([pref.doNotCall, pref.source, pref.history.length], [true, 'call', 1]);
  assert.equal((await call(bot, callBody(lead))).body.code, 'DO_NOT_CALL');

  // staff: sales cannot take it off; a manager can, with a reason
  const path = `/api/agent-calls/leads/${lead._id}/do-not-call`;
  assert.equal((await api('POST', path, { token: users.salesToken, body: { value: false, reason: 'Sample reason' } })).status, 403);
  assert.equal((await api('POST', path, { token: users.managerToken, body: { value: false } })).status, 400);
  const off = await must(api('POST', path, { token: users.managerToken, body: { value: false, reason: 'Customer asked to be called (sample)' } }));
  assert.deepEqual([off.body.changed, off.body.pref.doNotCall], [true, false]);
  const onAgain = await must(api('POST', path, { token: users.salesToken, body: { value: true, reason: 'Customer asked again (sample)' } }));
  assert.equal(onAgain.body.pref.source, 'staff');
  assert.equal((await api('POST', path, { token: users.marketingToken, body: { value: true, reason: 'x x x' } })).status, 403);
  const hist = (await M.AgentContactPref.findOne({ leadId: lead._id }).lean()).history;
  assert.deepEqual(hist.map((h) => [h.value, h.source]), [[true, 'call'], [false, 'staff'], [true, 'staff']]);
  assert.equal((await M.AgentAuditLog.find({ action: 'call.do_not_call' }).lean()).length, 4); // refusals written too
});

test('the admin stop: outbound 423, inbound and updates still recorded, the lead calls list 423', { skip }, async () => {
  const bot = await makeBot();
  await callsOn();
  const lead = await mkLead();
  const c = await must(call(bot, callBody(lead)), 201);
  await must(api('POST', '/api/agent-settings/stop', { token: users.adminToken, body: { functions: ['sales'], reason: 'Sample drill' } }));
  const cfg = await must(api('GET', '/api/bot/agent-config?market=bangalore', { token: bot.token }));
  assert.equal(cfg.body.callsEnabled, false);
  const out = await call(bot, callBody(lead));
  assert.deepEqual([out.status, out.body.code], [423, 'AGENT_STOPPED']);
  await must(call(bot, callBody(lead, { direction: 'inbound', status: 'answered' })), 201);
  await must(api('PATCH', `/api/bot/calls/${c.body.call.id}`, { token: bot.token, body: { status: 'no_answer' } }));
  assert.equal((await api('GET', `/api/bot/leads/${lead._id}/calls`, { token: bot.token })).status, 423);
  await must(api('POST', `/api/bot/leads/${lead._id}/do-not-call`, { token: bot.token, body: {} }));
  const stoppedRow = await M.AgentAuditLog.findOne({ action: 'bot.calls.create', summary: /while the sales agent was stopped/ }).lean();
  assert.ok(stoppedRow);
  await must(api('POST', '/api/agent-settings/resume', { token: users.adminToken, body: { functions: ['sales'], reason: 'Sample drill over' } }));
});

test('staff call list: handover roles read with filters and counts; marketing and other roles 403; reads are audited', { skip }, async () => {
  const bot = await makeBot();
  await callsOn();
  const a = await mkLead();
  const b = await mkLead({ agentMarket: 'chennai' });
  await must(call(bot, callBody(a, { status: 'completed', outcome: 'qualified' })), 201);
  await must(call(bot, callBody(a, { direction: 'inbound', status: 'answered' })), 201);
  await must(call(bot, callBody(b, { direction: 'inbound', status: 'no_answer' })), 201);
  for (const t of ['marketingToken', 'mktManagerToken', 'artistToken']) assert.equal((await api('GET', '/api/agent-calls', { token: users[t] })).status, 403, t);
  assert.equal((await api('GET', '/api/agent-calls')).status, 401);
  const all = await must(api('GET', '/api/agent-calls', { token: users.salesToken }));
  assert.equal(all.body.items.length, 3);
  assert.equal(all.body.counts.byStatus.completed, 1);
  assert.equal(all.body.counts.byOutcome.qualified, 1);
  assert.equal(all.body.counts.byOutcome.none, 2);
  const blr = await must(api('GET', '/api/agent-calls?market=bangalore&direction=inbound', { token: users.salesManagerToken }));
  assert.equal(blr.body.items.length, 1);
  assert.equal(blr.body.counts.byStatus.completed + blr.body.counts.byStatus.answered, 2); // counts follow the market, not the direction
  const byLead = await must(api('GET', `/api/agent-calls?leadId=${b._id}`, { token: users.managerToken }));
  assert.equal(byLead.body.items.length, 1);
  const today = ist.todayIst();
  assert.equal((await must(api('GET', `/api/agent-calls?from=${today}&to=${today}`, { token: users.managerToken }))).body.items.length, 3);
  const one = await must(api('GET', `/api/agent-calls/${all.body.items[0].id}`, { token: users.salesToken }));
  assert.deepEqual(Object.keys(one.body).sort(), ['attempts', 'call', 'contactPref']);
  const leadView = await must(api('GET', `/api/agent-calls/leads/${a._id}`, { token: users.salesToken }));
  assert.equal(leadView.body.items.length, 2);
  assert.equal((await api('GET', '/api/agent-calls/zzz', { token: users.salesToken })).status, 404);
  const actions = await auditActions();
  assert.ok(actions.includes('call.list') && actions.includes('call.read'));
});

const briefBody = (over = {}) => ({ market: 'bangalore', languages: ['en', 'kn'], goal: 'leads', dailyBudgetCap: 2500, weddingWindow: { from: '2027-04-01', to: '2027-05-31' }, extraInstructions: 'Sample: warm and short.', ...over });
const draftsBody = (langs = ['en', 'kn']) => ({
  drafts: langs.map((language, i) => ({ language, headline: `Sample headline ${i + 1}`, primaryText: 'Sample primary text (test only).', callToAction: 'SEND_WHATSAPP_MESSAGE', audienceSuggestion: { cities: ['Bengaluru'], ageMin: 22, ageMax: 34, radiusKm: 20 } })),
});

test('marketing OFF by default: the bot gets 409 MARKETING_OFF; a stopped marketing agent 423; staff briefs still wait', { skip }, async () => {
  const bot = await makeBot();
  const brief = await must(api('POST', '/api/agent-marketing/briefs', { token: users.marketingToken, body: briefBody() }), 201);
  assert.equal(brief.body.status, 'new');
  const off = await api('GET', '/api/bot/marketing/briefs', { token: bot.token });
  assert.deepEqual([off.status, off.body.code], [409, 'MARKETING_OFF']);
  assert.equal((await api('POST', `/api/bot/marketing/briefs/${brief.body.id}/claim`, { token: bot.token })).body.code, 'MARKETING_OFF');
  await must(api('POST', '/api/agent-settings/stop', { token: users.adminToken, body: { functions: ['marketing'], reason: 'Sample drill' } }));
  const stopped = await api('GET', '/api/bot/marketing/briefs', { token: bot.token });
  assert.deepEqual([stopped.status, stopped.body.code], [423, 'AGENT_STOPPED']);
  await must(api('POST', '/api/agent-settings/resume', { token: users.adminToken, body: { functions: ['marketing'], reason: 'Sample drill over' } }));
  assert.equal((await settings({ marketingMode: 'live' })).status, 400);
  assert.equal((await settings({ marketingMode: 'drafts' }, 'sample', users.mktManagerToken)).status, 401);
  const refusedRows = await M.AgentAuditLog.find({ action: 'bot.marketing.briefs.list', result: 'refused' }).lean();
  assert.equal(refusedRows.length, 2);
});

test('briefs: roles, the approved-offer rule, list and counts', { skip }, async () => {
  assert.equal((await api('POST', '/api/agent-marketing/briefs', { token: users.managerToken, body: briefBody() })).status, 403);
  assert.equal((await api('POST', '/api/agent-marketing/briefs', { token: users.salesToken, body: briefBody() })).status, 403);
  assert.equal((await api('GET', '/api/agent-marketing/briefs', { token: users.salesToken })).status, 403);
  assert.equal((await api('POST', '/api/agent-marketing/briefs', { token: users.marketingToken, body: briefBody({ offerText: 'Free text discount' }) })).status, 400);
  assert.equal((await api('POST', '/api/agent-marketing/briefs', { token: users.marketingToken, body: briefBody({ dailyBudgetCap: 0 }) })).status, 400);
  await must(settings({ marketingOfferPresets: [PRESET] }, 'Sample: approved offer'));
  const withOffer = await must(api('POST', '/api/agent-marketing/briefs', { token: users.mktManagerToken, body: briefBody({ offerText: PRESET, market: 'chennai', languages: ['ta'] }) }), 201);
  assert.equal(withOffer.body.offerText, PRESET);
  await must(api('POST', '/api/agent-marketing/briefs', { token: users.adminToken, body: briefBody() }), 201);
  const list = await must(api('GET', '/api/agent-marketing/briefs?market=chennai', { token: users.managerToken }));
  assert.equal(list.body.items.length, 1);
  assert.equal(list.body.counts.new, 1);
  assert.deepEqual(list.body.items[0].draftCounts, { pending_review: 0, approved: 0, rejected: 0, changes_requested: 0 });
  assert.equal((await api('GET', '/api/agent-marketing/briefs/zzz', { token: users.managerToken })).status, 404);
  assert.ok((await auditActions()).includes('marketing.brief.create'));
});

test('the drafts loop: claim (atomic), drafts with ref codes, review, redraft with notes, fail, close; nothing goes to Meta', { skip }, async () => {
  const bot = await makeBot();
  const bot2 = await makeBot();
  await must(settings({ marketingMode: 'drafts' }, 'Sample: drafts on for the test'));
  const brief = (await must(api('POST', '/api/agent-marketing/briefs', { token: users.marketingToken, body: briefBody() }), 201)).body;

  const listed = await must(api('GET', '/api/bot/marketing/briefs?status=new', { token: bot.token }));
  assert.deepEqual(listed.body.items.map((b) => b.id), [brief.id]);
  // posting before claiming is refused
  assert.equal((await api('POST', `/api/bot/marketing/briefs/${brief.id}/drafts`, { token: bot.token, body: draftsBody() })).body.code, 'BRIEF_NOT_DRAFTING');
  const [c1, c2] = await Promise.all([
    api('POST', `/api/bot/marketing/briefs/${brief.id}/claim`, { token: bot.token }),
    api('POST', `/api/bot/marketing/briefs/${brief.id}/claim`, { token: bot2.token }),
  ]);
  assert.deepEqual([c1.status, c2.status].sort(), [200, 409]);
  assert.equal([c1, c2].find((r) => r.status === 409).body.code, 'BRIEF_NOT_NEW');

  assert.equal((await api('POST', `/api/bot/marketing/briefs/${brief.id}/drafts`, { token: bot.token, body: draftsBody(['ta']) })).status, 400);
  const posted = await must(api('POST', `/api/bot/marketing/briefs/${brief.id}/drafts`, { token: bot.token, body: draftsBody() }), 201);
  assert.equal(posted.body.brief.status, 'drafted');
  assert.deepEqual(posted.body.drafts.map((d) => d.refCode).sort(), ['BLRCHN_bangalore_en_1', 'BLRCHN_bangalore_kn_1']);
  assert.ok(posted.body.drafts.every((d) => d.status === 'pending_review' && d.metaAdId === null));
  const [en, kn] = ['en', 'kn'].map((l) => posted.body.drafts.find((d) => d.language === l));

  // review: managers read only; reject needs a comment
  assert.equal((await api('POST', `/api/agent-marketing/drafts/${en.id}/approve`, { token: users.managerToken })).status, 403);
  assert.equal((await api('POST', `/api/agent-marketing/drafts/${kn.id}/request-changes`, { token: users.marketingToken, body: {} })).status, 400);
  const approved = await must(api('POST', `/api/agent-marketing/drafts/${en.id}/approve`, { token: users.marketingToken, body: {} }));
  assert.deepEqual([approved.body.status, approved.body.metaAdId, approved.body.reviewer.name], ['approved', null, 'Sample marketing']);
  assert.equal((await api('POST', `/api/agent-marketing/drafts/${en.id}/reject`, { token: users.marketingToken, body: { comment: 'Too late now' } })).body.code, 'INVALID_STATUS_CHANGE');
  await must(api('POST', `/api/agent-marketing/drafts/${kn.id}/request-changes`, { token: users.mktManagerToken, body: { comment: 'Sample: shorter headline please' } }));
  const view = await must(api('GET', `/api/agent-marketing/briefs/${brief.id}/drafts`, { token: users.managerToken }));
  assert.equal(view.body.items.length, 2);
  assert.deepEqual(view.body.brief.draftCounts, { pending_review: 0, approved: 1, rejected: 0, changes_requested: 1 });

  // redraft: back to new, round 2, the bot sees the notes
  const re = await must(api('POST', `/api/agent-marketing/briefs/${brief.id}/redraft`, { token: users.marketingToken, body: { note: 'Sample: fix the Kannada one' } }));
  assert.deepEqual([re.body.status, re.body.round, re.body.reviewNotes.length], ['new', 2, 1]);
  assert.equal((await api('POST', `/api/agent-marketing/briefs/${brief.id}/redraft`, { token: users.marketingToken, body: {} })).body.code, 'INVALID_STATUS_CHANGE');
  const seen = await must(api('GET', '/api/bot/marketing/briefs', { token: bot.token }));
  assert.equal(seen.body.items[0].reviewNotes[0].comment, 'Sample: shorter headline please');
  assert.equal(seen.body.items[0].reviewNotes[0].refCode, 'BLRCHN_bangalore_kn_1');
  await must(api('POST', `/api/bot/marketing/briefs/${brief.id}/claim`, { token: bot.token }));
  const second = await must(api('POST', `/api/bot/marketing/briefs/${brief.id}/drafts`, { token: bot.token, body: draftsBody(['kn']) }), 201);
  assert.equal(second.body.drafts[0].refCode, 'BLRCHN_bangalore_kn_2');
  assert.equal(second.body.drafts[0].round, 2);

  // fail works even while marketing is off; then staff send it back and close it
  const brief2 = (await must(api('POST', '/api/agent-marketing/briefs', { token: users.marketingToken, body: briefBody({ market: 'chennai', languages: ['ta'] }) }), 201)).body;
  await must(api('POST', `/api/bot/marketing/briefs/${brief2.id}/claim`, { token: bot.token }));
  await must(settings({ marketingMode: 'off' }, 'Sample: off again'));
  assert.equal((await api('POST', `/api/bot/marketing/briefs/${brief2.id}/fail`, { token: bot.token, body: {} })).status, 400);
  const failed = await must(api('POST', `/api/bot/marketing/briefs/${brief2.id}/fail`, { token: bot.token, body: { reason: 'Sample: no portfolio piece fits' } }));
  assert.deepEqual([failed.body.brief.status, failed.body.brief.failureReason], ['failed', 'Sample: no portfolio piece fits']);
  assert.equal((await must(api('POST', `/api/agent-marketing/briefs/${brief2.id}/redraft`, { token: users.marketingToken, body: {} }))).body.status, 'new');
  const closed = await must(api('POST', `/api/agent-marketing/briefs/${brief2.id}/close`, { token: users.marketingToken, body: { reason: 'Sample: not needed' } }));
  assert.equal(closed.body.status, 'closed');
  assert.equal((await api('POST', `/api/agent-marketing/briefs/${brief2.id}/close`, { token: users.marketingToken, body: {} })).status, 409);
  assert.deepEqual(closed.body.timeline.map((t) => t.action), ['created', 'claimed', 'failed', 'redraft', 'closed']);

  assert.equal(await M.AdDraft.countDocuments({ metaAdId: { $ne: null } }), 0);
  const actions = await auditActions();
  for (const a of ['bot.marketing.briefs.list', 'bot.marketing.briefs.claim', 'bot.marketing.drafts.create', 'bot.marketing.briefs.fail', 'marketing.draft.approve', 'marketing.draft.request_changes', 'marketing.brief.redraft', 'marketing.brief.close']) {
    assert.ok(actions.includes(a), a);
  }
});

test('the demand map, lead times and sources: counts only, by market, never a name or phone', { skip }, async () => {
  const today = ist.todayIst();
  const month = (n) => {
    const [y, m] = today.split('-').map(Number);
    const t = m - 1 + n;
    return `${y + Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
  };
  const at = (day) => new Date(`${day}T06:00:00Z`);
  const camp = await M.Campaign.create({ title: 'Sample campaign (test)' });
  const l1 = await mkLead({ agentMarket: 'bangalore', probableDate: at(`${month(2)}-10`), leadDate: at(ist.addDays(today, -10)), source: 'Instagram', campaignId: camp._id });
  const l2 = await mkLead({ agentMarket: '', pincode: '600040', enquiryDate: at(`${month(3)}-05`), source: 'Meta Ad' });
  const l3 = await mkLead({ agentMarket: '', probableDate: at(`${month(1)}-01`), status: 'Converted' }); // no place: assumed Kerala
  const book = (over) => ({ service: 'Sample service', bookingDate: at(today), serviceStart: at(today), serviceEnd: at(today), totalPrice: 1, status: 'confirmed', customerName: SAMPLE_NAME, phone: `${SAMPLE_PHONE_TAIL}999`, createdAt: new Date(), ...over });
  await M.Booking.collection.insertMany([
    book({ selectedDates: [`${month(2)}-10`, `${month(2)}-11`], pincode: '560034', leadId: l1._id }),
    book({ selectedDates: [`${month(1)}-01`], leadId: l3._id }),
    book({ selectedDates: [`${month(1)}-02`], status: 'cancelled', pincode: '560034' }),
    book({ selectedDates: [`${month(1)}-03`], pincode: '560001', leadId: null }),
  ]);
  for (const t of ['salesToken', 'artistToken']) assert.equal((await api('GET', '/api/agent-marketing/demand-map', { token: users[t] })).status, 403, t);
  const map = await must(api('GET', '/api/agent-marketing/demand-map?market=bangalore', { token: users.managerToken }));
  assert.equal(map.body.items.length, 12);
  assert.equal(map.body.from, month(0));
  assert.deepEqual(map.body.items[2], { month: month(2), bookings: 1, eventDays: 2, leads: 1, openCapacity: null });
  assert.equal(map.body.items[1].bookings, 1); // the 560001 one; the cancelled one is not counted
  const all = await must(api('GET', '/api/agent-marketing/demand-map?market=all&months=6', { token: users.marketingToken }));
  assert.equal(all.body.items.length, 6);
  assert.equal(all.body.totals.leads, 3);
  assert.ok(all.body.basis.leads.assumedKerala >= 1);
  assert.equal((await api('GET', '/api/agent-marketing/demand-map?market=mysore', { token: users.marketingToken })).status, 400);

  const lt = await must(api('GET', '/api/agent-marketing/lead-times?market=chennai', { token: users.marketingToken }));
  assert.equal(lt.body.total, 1);
  assert.equal(lt.body.buckets.length, 6);
  const ltAll = await must(api('GET', '/api/agent-marketing/lead-times', { token: users.marketingToken }));
  assert.equal(ltAll.body.converted.total, 1);

  const src = await must(api('GET', '/api/agent-marketing/sources?market=all', { token: users.marketingToken }));
  const by = Object.fromEntries(src.body.items.map((i) => [i.source, [i.leads, i.bookings]]));
  assert.deepEqual(by.Instagram, [1, 1]);
  assert.deepEqual(by['Meta Ad'], [1, 0]);
  assert.deepEqual(src.body.campaigns, [{ campaignId: String(camp._id), title: 'Sample campaign (test)', leads: 1, bookings: 1 }]);
  assert.equal(src.body.unlinkedBookings, 1);
  assert.equal((await api('GET', '/api/agent-marketing/sources?from=2026-12-10&to=2026-12-01', { token: users.marketingToken })).status, 400);

  const text = JSON.stringify([map.body, all.body, lt.body, ltAll.body, src.body]);
  assert.ok(!text.includes(SAMPLE_NAME) && !text.includes(SAMPLE_PHONE_TAIL), 'no personal data in the demand answers');
  // five reads and the two refused ones (bad market, bad range) are written
  assert.equal((await M.AgentAuditLog.find({ action: 'marketing.demand.read', result: 'ok' }).lean()).length, 5);
  assert.equal((await M.AgentAuditLog.find({ action: 'marketing.demand.read', result: 'refused' }).lean()).length, 2);
});
