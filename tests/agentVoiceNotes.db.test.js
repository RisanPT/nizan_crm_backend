// Voice notes through the real routers and a real MongoDB. Skipped unless a test database is given:
//   AGENT_TEST_MONGO_URI=mongodb://127.0.0.1:27018/nizan_agent_test node --test tests/agentVoiceNotes.db.test.js
// It refuses (fails loudly) any database that is not on this machine or whose name does not contain "test", and uses its OWN database
// (the given name plus "_voicenotes"), dropped at the end. Every name, phone number and text below is SAMPLE data.
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const given = process.env.AGENT_TEST_MONGO_URI;
const uri = given ? (given.includes('?') ? given.replace('?', '_voicenotes?') : `${given}_voicenotes`) : '';
const skip = uri ? false : 'AGENT_TEST_MONGO_URI is not set';
if (uri && !/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[^/?]*test[^/?]*(\?.*)?$/i.test(uri)) {
  throw new Error('Refusing to run: the database must be on this machine (127.0.0.1 or localhost) and its name must contain "test".');
}

process.env.JWT_SECRET = 'test-only-secret-not-used-anywhere-else';
process.env.BOT_RATE_LIMIT_MAX = '1000';
process.env.BOT_LOGIN_MAX = '50';

const SCOPES = ['leads:write', 'leads:read', 'messages:write', 'settings:read'];
let phoneSeq = 0;
let mongoose, jwt, server, base, limiters;
const M = {};
const users = {};

const api = async (method, path, { token, body } = {}) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const must = async (p, status = 200) => {
  const r = await p;
  assert.equal(r.status, status, JSON.stringify(r.body));
  return r;
};
const staffToken = (u) => jwt.sign({ id: String(u._id) }, process.env.JWT_SECRET, { expiresIn: '1h' });
const makeBot = async () => {
  const r = await must(api('POST', '/api/agent-bot-clients', { token: users.adminToken, body: { name: 'Sample voice bot', scopes: SCOPES } }), 201);
  const login = await must(api('POST', '/api/bot/login', { body: { clientId: r.body.client.id, secret: r.body.secret } }));
  return { token: login.body.token };
};
const mkLead = (over = {}) => {
  phoneSeq += 1;
  return M.Lead.create({ name: 'Sample Anu Varghese', phone: `9000001${String(phoneSeq).padStart(3, '0')}`, source: 'WhatsApp', agentMarket: 'kerala', ...over });
};
const settings = (changes, token = users.adminToken) => api('PUT', '/api/agent-settings', { token, body: { changes, reason: 'voice notes test (sample)' } });

before(async () => {
  if (skip) return;
  mongoose = (await import('mongoose')).default;
  jwt = (await import('jsonwebtoken')).default;
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  const express = (await import('express')).default;
  for (const n of ['AgentAuditLog', 'AgentBotClient', 'AgentSettings', 'AgentSettingsChange', 'AgentMessage', 'AgentHandover', 'Lead', 'User']) M[n] = (await import(`../models/${n}.js`)).default;
  limiters = await import('../middleware/botAuthMiddleware.js');
  const app = express();
  app.use(express.json());
  app.use('/api/agent-settings', (await import('../routes/agentSettingsRoutes.js')).default);
  app.use('/api/agent-bot-clients', (await import('../routes/agentBotClientRoutes.js')).default);
  app.use('/api/agent-conversations', (await import('../routes/agentConversationRoutes.js')).default);
  app.use('/api/bot', (await import('../routes/botRoutes.js')).default);
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;
  await mongoose.connection.dropDatabase();
  for (const m of Object.values(M)) await m.syncIndexes();
  for (const [key, role] of [['admin', 'admin'], ['manager', 'manager'], ['sales', 'sales']]) {
    users[key] = await M.User.create({ name: `Sample ${key}`, email: `${key}@agent-voicenotes-test.example`, password: 'test-password-1', role });
    users[`${key}Token`] = staffToken(users[key]);
  }
});

beforeEach(async () => {
  if (skip) return;
  await M.AgentAuditLog.collection.deleteMany({}); // the model refuses deletes on purpose; this is this file's own test database
  for (const n of ['AgentBotClient', 'AgentSettings', 'AgentSettingsChange', 'AgentMessage', 'AgentHandover', 'Lead']) await M[n].deleteMany({});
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

test('voiceNotesEnabled: OFF by default, admin-only, reason and history; the agent config says it per market', { skip }, async () => {
  const bot = await makeBot();
  const cfg = await must(api('GET', '/api/bot/agent-config?market=kerala', { token: bot.token }));
  assert.equal(cfg.body.voiceNotesEnabled, false);
  assert.equal((await settings({ voiceNotesEnabled: { kerala: true } }, users.salesToken)).status, 401); // the admin middleware's answer
  assert.equal((await settings({ voiceNotesEnabled: { kerala: 'on' } })).status, 400);
  await must(settings({ voiceNotesEnabled: { kerala: true } }));
  assert.equal((await must(api('GET', '/api/bot/agent-config?market=kerala', { token: bot.token }))).body.voiceNotesEnabled, true);
  assert.equal((await must(api('GET', '/api/bot/agent-config?market=chennai', { token: bot.token }))).body.voiceNotesEnabled, false);
  assert.equal((await must(api('GET', '/api/bot/agent-config?market=unknown', { token: bot.token }))).body.voiceNotesEnabled, false);
  const hist = (await must(api('GET', '/api/agent-settings/history', { token: users.adminToken }))).body;
  const rows = hist.items ?? hist;
  assert.ok(rows.some((h) => h.field === 'voiceNotesEnabled.kerala'));
  // The admin stop reads it as off (the stored value stays on).
  await must(api('POST', '/api/agent-settings/stop', { token: users.adminToken, body: { functions: ['sales'], reason: 'Sample drill' } }));
  assert.equal((await must(api('GET', '/api/bot/agent-config?market=kerala', { token: bot.token }))).body.voiceNotesEnabled, false);
});

test('an inbound voice note is stored with its facts; staff and the bot see them; typed messages are unchanged', { skip }, async () => {
  const bot = await makeBot();
  const lead = await mkLead();
  const leadId = String(lead._id);
  const transcribed = { durationSec: 42, transcribed: true, confidence: 0.88, language: 'ml', provider: 'mock', failReason: '' };
  const r1 = await must(api('POST', '/api/bot/messages', { token: bot.token, body: { leadId, direction: 'inbound', text: 'Sample transcript: kalyanam March 14 aanu', language: 'ml', externalId: 'wamid.SAMPLEVN1', voiceNote: transcribed } }), 201);
  assert.deepEqual(r1.body.message.voiceNote, transcribed);
  // Idempotent on externalId, like any inbound message.
  const again = await api('POST', '/api/bot/messages', { token: bot.token, body: { leadId, direction: 'inbound', text: 'Sample transcript: kalyanam March 14 aanu', externalId: 'wamid.SAMPLEVN1', voiceNote: transcribed } });
  assert.ok([200, 201].includes(again.status));
  assert.equal(await M.AgentMessage.countDocuments({ leadId }), 1);

  const failed = { durationSec: null, transcribed: false, failReason: 'feature_off' };
  await must(api('POST', '/api/bot/messages', { token: bot.token, body: { leadId, direction: 'inbound', text: '[Voice note, not transcribed]', voiceNote: failed } }), 201);
  await must(api('POST', '/api/bot/messages', { token: bot.token, body: { leadId, direction: 'inbound', text: 'Sample typed message' } }), 201);

  // Refused: a voice note on a draft, a bad voice note. Nothing stored.
  const draft = await api('POST', '/api/bot/messages', { token: bot.token, body: { leadId, direction: 'outbound_draft', text: 'Sample draft', voiceNote: transcribed } });
  assert.equal(draft.status, 400);
  const bad = await api('POST', '/api/bot/messages', { token: bot.token, body: { leadId, direction: 'inbound', text: 'x', voiceNote: { transcribed: false } } });
  assert.equal(bad.status, 400);
  assert.equal(await M.AgentMessage.countDocuments({ leadId }), 3);

  // The typed message has no voiceNote field in the database at all (no migration, no null written).
  const typed = await M.AgentMessage.findOne({ leadId, text: 'Sample typed message' }).lean();
  assert.equal('voiceNote' in typed, false);

  // The bot's history (the agent counts failed voice notes in a row from it).
  const h = (await must(api('GET', `/api/bot/leads/${leadId}/history`, { token: bot.token }))).body;
  const msgs = h.history?.messages ?? h.messages;
  assert.deepEqual(msgs.map((m) => m.voiceNote?.transcribed ?? null), [true, false, null]);
  assert.deepEqual(msgs[1].voiceNote, { durationSec: null, transcribed: false, confidence: null, language: '', provider: '', failReason: 'feature_off' });

  // The console's thread and list.
  const thread = (await must(api('GET', `/api/agent-conversations/${leadId}/messages`, { token: users.managerToken }))).body;
  const items = thread.thread?.items ?? thread.items;
  assert.equal(items[0].voiceNote.durationSec, 42);
  assert.equal(items[2].voiceNote, null);
  const list = (await must(api('GET', '/api/agent-conversations', { token: users.managerToken }))).body;
  const row = list.items.find((x) => x.leadId === leadId);
  assert.equal(row.lastMessage.voiceNote, null); // the last message was typed

  // The audit says it was a voice note (never the text).
  const audit = await M.AgentAuditLog.find({ action: 'bot.messages.inbound' }).lean();
  assert.ok(audit.some((a) => /voice note \(transcribed\)/.test(a.summary)));
  assert.ok(audit.some((a) => /voice note \(not transcribed\)/.test(a.summary)));
});

test('a conversation whose last message is a voice note shows it in the list', { skip }, async () => {
  const bot = await makeBot();
  const lead = await mkLead({ agentMarket: 'chennai' });
  await must(api('POST', '/api/bot/messages', { token: bot.token, body: { leadId: String(lead._id), direction: 'inbound', text: '[Voice note, 0:31, not transcribed]', voiceNote: { durationSec: 31, transcribed: false, failReason: 'low_confidence' } } }), 201);
  const list = (await must(api('GET', '/api/agent-conversations', { token: users.managerToken }))).body;
  const row = list.items.find((x) => x.leadId === String(lead._id));
  assert.deepEqual(row.lastMessage.voiceNote, { durationSec: 31, transcribed: false, confidence: null, language: '', provider: '', failReason: 'low_confidence' });
});
