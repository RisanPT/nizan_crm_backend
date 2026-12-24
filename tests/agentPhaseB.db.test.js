// Phase B (quote engine, per-market agent config, recording sent messages) through the real routers and a real MongoDB. Skipped unless a
// test database is given:
//   AGENT_TEST_MONGO_URI=mongodb://127.0.0.1:27018/nizan_agent_test node --test tests/agentPhaseB.db.test.js
// It refuses (fails loudly) any database that is not on this machine or whose name does not contain "test", and uses its OWN database
// (the given name plus "_phaseb"), dropped at the end. Every name, phone number, pincode, package and PRICE below is SAMPLE data: the
// packages, districts and pincodes are made up for this file (the pincodes 111111, 111112, 333333 and 555555 are not real places, and the
// amounts are not the business's prices).
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const given = process.env.AGENT_TEST_MONGO_URI;
const uri = given ? (given.includes('?') ? given.replace('?', '_phaseb?') : `${given}_phaseb`) : '';
const skip = uri ? false : 'AGENT_TEST_MONGO_URI is not set';
if (uri && !/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[^/?]*test[^/?]*(\?.*)?$/i.test(uri)) {
  throw new Error('Refusing to run: the database must be on this machine (127.0.0.1 or localhost) and its name must contain "test".');
}

process.env.JWT_SECRET = 'test-only-secret-not-used-anywhere-else';
process.env.BOT_RATE_LIMIT_MAX = '500';
process.env.BOT_LOGIN_MAX = '50';

const ALL_SCOPES = ['leads:write', 'availability:read', 'alerts:write', 'route:decide', 'leads:read', 'handovers:write', 'messages:write', 'quotes:write', 'settings:read'];
const SAMPLE_PRICE = 22222; // SAMPLE amount, not a real price
const SAMPLE_REGION_PRICE = 33333; // SAMPLE amount
const SAMPLE_BASE = 11111; // the package's base price: must never be quoted
const SAMPLE_ADVANCE = 5555;

let mongoose, jwt, server, base;
let M = {};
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
  const r = await api('POST', '/api/agent-bot-clients', { token: users.adminToken, body: { name: 'Sample Phase B bot', scopes } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const login = await api('POST', '/api/bot/login', { body: { clientId: r.body.client.id, secret: r.body.secret } });
  assert.equal(login.status, 200);
  return { id: r.body.client.id, token: login.body.token };
};

const settings = (changes, reason = 'phase b test (sample)') => api('PUT', '/api/agent-settings', { token: users.adminToken, body: { changes, reason } });
const must = async (p) => {
  const r = await p;
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r;
};
/** Quotes on for a market, hybrid sales there, and the sample package listed for the AI. */
const quotesOn = async (market = 'kerala', extra = {}) =>
  must(settings({ quotesEnabled: { [market]: true }, modes: { sales: { [market]: 'hybrid' } }, quotePackageIds: [String(sample.pkg._id)], ...extra }));

const day = (n) => ist.addDays(ist.todayIst(), n);
const mkLead = (over = {}) => {
  phoneSeq += 1;
  return M.Lead.create({ name: 'Sample Anjali Menon', phone: `90000001${String(phoneSeq).padStart(2, '0')}`, source: 'WhatsApp (Organic)', agentMarket: 'kerala', ...over });
};
const quote = (bot, body) => api('POST', '/api/bot/quotes', { token: bot.token, body });
const keralaQuote = (lead, over = {}) => ({ leadId: String(lead._id), packageId: String(sample.pkg._id), eventDate: day(200), venue: { pincode: '333333', city: 'Sample Town' }, ...over });
const auditRows = (filter = {}) => M.AgentAuditLog.find(filter).sort({ at: 1 }).lean();

before(async () => {
  if (skip) return;
  mongoose = (await import('mongoose')).default;
  jwt = (await import('jsonwebtoken')).default;
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  const express = (await import('express')).default;
  for (const n of ['AgentAuditLog', 'AgentBotClient', 'AgentSettings', 'AgentSettingsChange', 'Lead', 'User', 'AgentHandover', 'AgentMessage', 'AgentQuote', 'ServiceArea', 'Notification', 'Region', 'District', 'Pincode', 'Package']) {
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
  app.use('/api/agent-quotes', (await import('../routes/agentQuoteRoutes.js')).default);
  app.use('/api/bot', (await import('../routes/botRoutes.js')).default);
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;

  // This database is this file's own: start it empty.
  await mongoose.connection.dropDatabase();
  for (const m of Object.values(M)) await m.syncIndexes(); // the unique indexes (one open handover per lead and reason, one sent record per provider id)
  for (const [key, role] of [['admin', 'admin'], ['manager', 'manager'], ['sales', 'sales'], ['sales2', 'sales_executive'], ['marketing', 'marketing']]) {
    users[key] = await M.User.create({ name: `Sample ${key}`, email: `${key}@agent-phaseb-test.example`, password: 'test-password-1', role });
    users[`${key}Token`] = staffToken(users[key]);
  }
  // SAMPLE geography and packages (made up for this file).
  sample.regionKerala = await M.Region.create({ name: 'Sample Kerala Region' });
  sample.regionKa = await M.Region.create({ name: 'Sample Karnataka Region' });
  sample.dKerala = await M.District.create({ name: 'Sample Kerala District', region: sample.regionKerala._id });
  sample.dKerala2 = await M.District.create({ name: 'Sample Kerala District Two', region: sample.regionKerala._id });
  sample.dBangalore = await M.District.create({ name: 'Sample Bangalore District', region: sample.regionKa._id });
  await M.Pincode.create([
    { code: '333333', district: sample.dKerala._id },
    { code: '333334', district: sample.dKerala2._id },
    { code: '111111', district: sample.dBangalore._id },
  ]);
  sample.pkg = await M.Package.create({
    name: 'Sample Signature (test)',
    price: SAMPLE_BASE,
    advanceAmount: SAMPLE_ADVANCE,
    districtPrices: [{ district: sample.dKerala._id, price: SAMPLE_PRICE }],
    regionPrices: [{ region: sample.regionKerala._id, price: SAMPLE_REGION_PRICE }],
  });
  sample.oldPkg = await M.Package.create({ name: 'Sample Old Package (test)', price: 1000, districtPrices: [{ district: sample.dKerala._id, price: 1000 }] });
});

const clean = async () => {
  await M.AgentAuditLog.collection.deleteMany({}); // the model refuses deletes on purpose; this is this file's own test database
  for (const n of ['AgentBotClient', 'AgentSettings', 'AgentSettingsChange', 'AgentHandover', 'AgentMessage', 'AgentQuote', 'ServiceArea', 'Notification', 'Lead']) await M[n].deleteMany({});
  limiters.apiLimiter.reset();
  limiters.loginLimiter.reset();
  limiters.loginIpLimiter.reset();
  phoneSeq = 0;
};

beforeEach(async () => {
  if (skip) return;
  await clean();
  await M.ServiceArea.create([
    { pincode: '333333', market: 'kerala', city: 'Sample Kerala' },
    { pincode: '333334', market: 'kerala', city: 'Sample Kerala Two' },
    { pincode: '111111', market: 'bangalore', city: 'Sample Bangalore' },
    { pincode: '111112', market: 'bangalore', city: 'Sample Bangalore Two' },
  ]);
});

after(async () => {
  if (skip) return;
  await new Promise((r) => server.close(r));
  await mongoose.connection.dropDatabase(); // the "_phaseb" test database made for this file (its name contains "test", checked above)
  await mongoose.disconnect();
});

// ── quotes ─────────────────────────────────────────────────────────────────────

test('quotes are OFF by default: 409 QUOTES_DISABLED, audited as refused, no quote and no handover made', { skip }, async () => {
  const bot = await makeBot();
  const lead = await mkLead();
  await must(settings({ modes: { sales: { kerala: 'hybrid' } }, quotePackageIds: [String(sample.pkg._id)] }));
  const r = await quote(bot, keralaQuote(lead));
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.code, 'QUOTES_DISABLED');
  assert.equal(await M.AgentQuote.countDocuments(), 0);
  assert.equal(await M.AgentHandover.countDocuments(), 0);
  const a = await auditRows({ action: 'bot.quotes.create' });
  assert.deepEqual(a.map((x) => x.result), ['refused']);
  assert.match(a[0].summary, /switched off/);
});

test('a bot without the quotes:write scope gets 403; without settings:read the config is 403 too', { skip }, async () => {
  const bot = await makeBot(['leads:write']);
  const lead = await mkLead();
  assert.equal((await quote(bot, keralaQuote(lead))).status, 403);
  assert.equal((await api('GET', '/api/bot/quotes/aaaaaaaaaaaaaaaaaaaaaaaa', { token: bot.token })).status, 403);
  assert.equal((await api('GET', '/api/bot/agent-config?market=kerala', { token: bot.token })).status, 403);
});

test('switched on: a far date gets a draft quote at the CRM district price (never the base price), the package advance, INR, valid 3 days', { skip }, async () => {
  await quotesOn();
  const bot = await makeBot();
  const lead = await mkLead();
  const before = Date.now();
  const r = await quote(bot, keralaQuote(lead));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const q = r.body.quote;
  assert.equal(r.body.issued, true);
  assert.deepEqual(r.body.superseded, []);
  assert.deepEqual([q.total, q.advance, q.currency, q.priceSource, q.status, q.market], [SAMPLE_PRICE, SAMPLE_ADVANCE, 'INR', 'district', 'draft', 'kerala']);
  assert.notEqual(q.total, SAMPLE_BASE);
  assert.deepEqual(q.lineItems, [{ kind: 'package', label: 'Sample Signature (test)', amount: SAMPLE_PRICE }]);
  assert.deepEqual(q.venue, { city: 'Sample Town', pincode: '333333', district: 'Sample Kerala District', region: 'Sample Kerala Region', zone: 'Sample Kerala District' });
  assert.deepEqual([q.windowAtQuote, q.windowDays, q.validityDays, q.bookable], [200, 120, 3, true]);
  const validFor = new Date(q.validUntil).getTime() - new Date(q.createdAt).getTime();
  assert.equal(validFor, 3 * 86_400_000);
  assert.ok(new Date(q.createdAt).getTime() >= before - 1000);
  assert.deepEqual(q.createdBy.type, 'bot');
  assert.equal(q.routeQuote.forDate, day(200));
  // the same through GET /api/bot/quotes/:id
  const g = await api('GET', `/api/bot/quotes/${q.id}`, { token: bot.token });
  assert.equal(g.status, 200);
  assert.deepEqual([g.body.id, g.body.status, g.body.total, g.body.lead.name], [q.id, 'draft', SAMPLE_PRICE, 'Sample Anjali Menon']);
  assert.equal((await api('GET', '/api/bot/quotes/aaaaaaaaaaaaaaaaaaaaaaaa', { token: bot.token })).status, 404);
  // the region price is used only when the district has none
  const r2 = await quote(bot, keralaQuote(await mkLead(), { venue: { pincode: '333334' } }));
  assert.deepEqual([r2.status, r2.body.quote.total, r2.body.quote.priceSource, r2.body.quote.venue.zone], [201, SAMPLE_REGION_PRICE, 'region', 'Sample Kerala Region']);
  // audited with the amount, never the customer's words
  const a = await auditRows({ action: 'bot.quotes.create', result: 'ok' });
  assert.equal(a.length, 2);
  assert.match(a[0].summary, new RegExp(`INR ${SAMPLE_PRICE}`));
  assert.equal(a[0].details.priceSource, 'district');
  // nothing was booked or held: no handover, the lead is unchanged
  assert.equal(await M.AgentHandover.countDocuments(), 0);
});

test('the package may be named; a new quote supersedes the lead\'s live one', { skip }, async () => {
  await quotesOn();
  const bot = await makeBot();
  const lead = await mkLead();
  const first = await quote(bot, keralaQuote(lead));
  const second = await quote(bot, keralaQuote(lead, { packageId: undefined, packageName: 'sample signature (TEST)', eventDate: day(201) }));
  assert.equal(second.status, 201, JSON.stringify(second.body));
  assert.deepEqual(second.body.superseded, [first.body.quote.id]);
  const old = await api('GET', `/api/bot/quotes/${first.body.quote.id}`, { token: bot.token });
  assert.deepEqual([old.body.status, old.body.bookable, old.body.supersededBy], ['superseded', false, second.body.quote.id]);
  assert.equal((await quote(bot, keralaQuote(lead, { packageId: undefined, packageName: 'No Such Sample Package' }))).status, 404);
});

test('a date inside the window: no quote, a short_notice handover (the bot never issues a new quote there)', { skip }, async () => {
  await quotesOn();
  const bot = await makeBot();
  const lead = await mkLead();
  const r = await quote(bot, keralaQuote(lead, { eventDate: day(119) }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.issued, r.body.reason, r.body.quote, r.body.handover.reason, r.body.handover.created], [false, 'short_notice', null, 'short_notice', true]);
  assert.equal(await M.AgentQuote.countDocuments(), 0);
  const h = await M.AgentHandover.findById(r.body.handover.id).lean();
  assert.match(h.summary, /inside the booking window/);
  assert.doesNotMatch(h.summary, new RegExp(String(SAMPLE_PRICE)));
  // exactly at the window is still the AI's
  assert.equal((await quote(bot, keralaQuote(await mkLead(), { eventDate: day(120) }))).status, 201);
  // a past date is refused
  const past = await quote(bot, keralaQuote(lead, { eventDate: day(-1) }));
  assert.deepEqual([past.status, past.body.code], [400, 'PAST_DATE']);
});

test('outside the served areas, a custom package or an unlisted package: no quote, a handover to sales', { skip }, async () => {
  await quotesOn();
  const bot = await makeBot();
  const out = await quote(bot, keralaQuote(await mkLead(), { venue: { pincode: '555555' }, market: 'kerala' }));
  assert.deepEqual([out.status, out.body.reason, out.body.handover.reason], [200, 'outside_area', 'outside_area']);
  const custom = await quote(bot, keralaQuote(await mkLead(), { customPackage: true }));
  assert.deepEqual([custom.body.reason, custom.body.handover.reason], ['custom_package', 'other']);
  const unlisted = await quote(bot, keralaQuote(await mkLead(), { packageId: String(sample.oldPkg._id) }));
  assert.deepEqual([unlisted.body.reason, unlisted.body.handover.reason], ['custom_package', 'other']);
  assert.equal(await M.AgentQuote.countDocuments(), 0);
  // the market is needed when neither the pincode nor the lead gives it
  const none = await quote(bot, keralaQuote(await mkLead({ agentMarket: '' }), { venue: { pincode: '555555' } }));
  assert.equal(none.status, 400);
});

test('Bangalore has no CRM price: no quote, a no_price handover, never the base price', { skip }, async () => {
  await quotesOn('bangalore');
  const bot = await makeBot();
  const lead = await mkLead({ agentMarket: 'bangalore' });
  // a pincode in a CRM district with no price, and a served pincode that is not in the CRM's pincode list at all
  for (const pincode of ['111111', '111112']) {
    const r = await quote(bot, { leadId: String(lead._id), packageId: String(sample.pkg._id), eventDate: day(200), venue: { pincode } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.issued, r.body.reason, r.body.handover.reason], [false, 'no_price', 'no_price']);
  }
  const h = await M.AgentHandover.find({ leadId: lead._id }).lean();
  assert.deepEqual(h.map((x) => [x.reason, x.status, x.market]), [['no_price', 'waiting', 'bangalore']]); // one open per lead and reason
  assert.match(h[0].summary, /holds no price/);
  assert.equal(await M.AgentQuote.countDocuments(), 0);
  // the staff handover list shows the reason
  const list = await api('GET', '/api/agent-handovers?reason=no_price', { token: users.managerToken });
  assert.equal(list.body.items.length, 1);
  assert.equal(list.body.counts.byReason.no_price, 1);
});

test('manual mode (409), a person taking over (409 BOT_PAUSED) and the admin stop (423) refuse quotes; nothing is made', { skip }, async () => {
  await quotesOn();
  const bot = await makeBot();
  const lead = await mkLead();
  await must(settings({ modes: { sales: { kerala: 'manual' } } }));
  assert.equal((await quote(bot, keralaQuote(lead))).body.code, 'AGENT_MODE_MANUAL');
  await must(settings({ modes: { sales: { kerala: 'hybrid' } } }));
  const ho = await api('POST', '/api/bot/handovers', { token: bot.token, body: { leadId: String(lead._id), reason: 'asked_for_person', summary: 'Sample: asked for a person.' } });
  assert.equal((await api('POST', `/api/agent-handovers/${ho.body.handover.id}/take-over`, { token: users.salesToken, body: {} })).status, 200);
  assert.equal((await quote(bot, keralaQuote(lead))).body.code, 'BOT_PAUSED');
  await must(api('POST', '/api/agent-settings/stop', { token: users.adminToken, body: { functions: ['sales'], reason: 'sample drill' } }));
  const stopped = await quote(bot, keralaQuote(await mkLead()));
  assert.deepEqual([stopped.status, stopped.body.code], [423, 'AGENT_STOPPED']);
  assert.equal(await M.AgentQuote.countDocuments(), 0);
});

test('staff list: effective status (expired on read), filters and counts; marketing gets 403; expire is audited and only once', { skip }, async () => {
  await quotesOn();
  const bot = await makeBot();
  const a = await quote(bot, keralaQuote(await mkLead()));
  const b = await quote(bot, keralaQuote(await mkLead()));
  // b's time runs out (moved in the test database only): it reads as expired without any scheduler
  await M.AgentQuote.updateOne({ _id: b.body.quote.id }, { $set: { validUntil: new Date(Date.now() - 60_000) } });
  const all = await api('GET', '/api/agent-quotes', { token: users.salesToken });
  assert.equal(all.status, 200);
  assert.equal(all.body.items.length, 2);
  assert.deepEqual(all.body.counts, { draft: 1, sent: 0, expired: 1, superseded: 0, accepted: 0 });
  const expired = await api('GET', '/api/agent-quotes?status=expired', { token: users.salesToken });
  assert.deepEqual(expired.body.items.map((q) => [q.id, q.status, q.storedStatus, q.bookable]), [[b.body.quote.id, 'expired', 'draft', false]]);
  const drafts = await api('GET', '/api/agent-quotes?status=draft&market=kerala', { token: users.salesToken });
  assert.deepEqual(drafts.body.items.map((q) => q.id), [a.body.quote.id]);
  assert.equal((await api('GET', '/api/agent-quotes?market=chennai', { token: users.salesToken })).body.items.length, 0);
  assert.equal((await api('GET', '/api/agent-quotes', { token: users.marketingToken })).status, 403);
  assert.equal((await api('GET', '/api/agent-quotes')).status, 401);

  const ex = await api('POST', `/api/agent-quotes/${a.body.quote.id}/expire`, { token: users.sales2Token, body: { reason: 'Sample: customer chose another date' } });
  assert.equal(ex.status, 200, JSON.stringify(ex.body));
  assert.deepEqual([ex.body.status, ex.body.storedStatus, ex.body.expiredByName, ex.body.expireReason], ['expired', 'expired', 'Sample sales2', 'Sample: customer chose another date']);
  assert.equal((await api('POST', `/api/agent-quotes/${a.body.quote.id}/expire`, { token: users.salesToken, body: {} })).status, 409);
  assert.equal((await api('POST', `/api/agent-quotes/${b.body.quote.id}/expire`, { token: users.salesToken, body: {} })).status, 409); // already expired on read
  assert.equal((await api('POST', '/api/agent-quotes/aaaaaaaaaaaaaaaaaaaaaaaa/expire', { token: users.salesToken, body: {} })).status, 404);
  const rows = await auditRows({ action: 'quote.expire' });
  assert.deepEqual(rows.map((r) => r.result), ['ok', 'refused', 'refused', 'refused']);
  assert.match(rows[0].summary, /customer chose another date/);
});

test('the package picker lists the CRM packages and which ones the AI may quote', { skip }, async () => {
  await quotesOn();
  const r = await api('GET', '/api/agent-quotes/packages', { token: users.adminToken });
  assert.equal(r.status, 200);
  const byName = Object.fromEntries(r.body.items.map((p) => [p.name, p]));
  assert.deepEqual([byName['Sample Signature (test)'].allowed, byName['Sample Signature (test)'].districtPriceCount, byName['Sample Signature (test)'].regionPriceCount], [true, 1, 1]);
  assert.equal(byName['Sample Old Package (test)'].allowed, false);
});

// ── agent config and settings ─────────────────────────────────────────────────────

test('the agent config: defaults, admin-only changes with a reason and history, and what the bot reads', { skip }, async () => {
  const bot = await makeBot(['settings:read']);
  const d = await api('GET', '/api/bot/agent-config?market=chennai', { token: bot.token });
  assert.equal(d.status, 200);
  assert.deepEqual(d.body, { market: 'chennai', model: null, effort: null, enabledLanguages: null, mode: 'manual', quotesEnabled: false, sendEnabled: false, stopped: false, callsEnabled: false, callingHours: { start: '09:00', end: '21:00' }, maxCallAttempts: 3, voiceNotesEnabled: false });
  assert.equal((await api('GET', '/api/bot/agent-config?market=mysore', { token: bot.token })).status, 400);

  const change = { model: { chennai: 'claude-sonnet-5-5' }, effort: { chennai: 'high' }, enabledLanguages: { chennai: ['en', 'ta'] }, quotesEnabled: { chennai: true }, sendEnabled: { chennai: true }, modes: { sales: { chennai: 'hybrid' } } };
  assert.equal((await api('PUT', '/api/agent-settings', { token: users.managerToken, body: { changes: change, reason: 'sample' } })).status, 401); // admin only (the existing admin guard answers 401)
  assert.equal((await api('PUT', '/api/agent-settings', { token: users.adminToken, body: { changes: change } })).status, 400); // a reason is required
  assert.equal((await settings({ model: { chennai: 'gpt-x' } })).status, 400);
  const saved = await settings(change, 'Sample: switching Chennai on for the drill');
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.changed, 6);
  const c = await api('GET', '/api/bot/agent-config?market=chennai', { token: bot.token });
  assert.deepEqual(c.body, { market: 'chennai', model: 'claude-sonnet-5-5', effort: 'high', enabledLanguages: ['en', 'ta'], mode: 'hybrid', quotesEnabled: true, sendEnabled: true, stopped: false, callsEnabled: false, callingHours: { start: '09:00', end: '21:00' }, maxCallAttempts: 3, voiceNotesEnabled: false });
  // the console reads the same settings; history and audit keep old and new values and the reason
  const s = await api('GET', '/api/agent-settings', { token: users.salesToken });
  assert.deepEqual([s.body.settings.quotesEnabled.chennai, s.body.settings.quotesEnabled.kerala, s.body.settings.model.chennai], [true, false, 'claude-sonnet-5-5']);
  const hist = await M.AgentSettingsChange.find({ field: { $in: ['quotesEnabled.chennai', 'enabledLanguages.chennai'] } }).sort({ field: 1 }).lean();
  assert.deepEqual(hist.map((h) => [h.field, h.from, h.to, h.reason]), [
    ['enabledLanguages.chennai', null, ['en', 'ta'], 'Sample: switching Chennai on for the drill'],
    ['quotesEnabled.chennai', false, true, 'Sample: switching Chennai on for the drill'],
  ]);
  const audit = (await auditRows({ action: 'settings.update', result: 'ok' })).pop();
  assert.match(audit.summary, /quotesEnabled\.chennai false -> true/);
  assert.match(audit.summary, /model\.chennai null -> claude-sonnet-5-5/);
  // back to the service default with null
  await must(settings({ model: { chennai: null }, enabledLanguages: { chennai: null } }));
  const back = await api('GET', '/api/bot/agent-config?market=chennai', { token: bot.token });
  assert.deepEqual([back.body.model, back.body.enabledLanguages], [null, null]);
  // while stopped it still answers, standing still
  await must(api('POST', '/api/agent-settings/stop', { token: users.adminToken, body: { functions: ['sales'], reason: 'sample drill' } }));
  const st = await api('GET', '/api/bot/agent-config?market=chennai', { token: bot.token });
  assert.deepEqual([st.status, st.body.mode, st.body.quotesEnabled, st.body.sendEnabled, st.body.stopped], [200, 'manual', false, false, true]);
  assert.ok((await auditRows({ action: 'bot.agent_config.read' })).length >= 4);
});

test('the bot-client admin can grant the new scopes', { skip }, async () => {
  const r = await api('POST', '/api/agent-bot-clients', { token: users.adminToken, body: { name: 'Sample service', scopes: ['quotes:write', 'settings:read', 'messages:write'] } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.client.scopes, ['quotes:write', 'settings:read', 'messages:write']);
  assert.equal((await api('POST', '/api/agent-bot-clients', { token: users.adminToken, body: { name: 'Sample', scopes: ['quotes:send'] } })).status, 400);
});

// ── recording sent messages ─────────────────────────────────────────────────────

test('outbound_sent: refused with SEND_DISABLED until the market\'s sendEnabled is on; then stored once per provider id and audited', { skip }, async () => {
  const bot = await makeBot();
  const lead = await mkLead({ agentMarket: 'chennai' });
  const body = { leadId: String(lead._id), direction: 'outbound_sent', providerMessageId: 'wamid.SAMPLE-1', text: 'Sample reply that was sent', sentAt: new Date(Date.now() - 5000).toISOString(), language: 'en' };
  const off = await api('POST', '/api/bot/messages', { token: bot.token, body });
  assert.deepEqual([off.status, off.body.code], [409, 'SEND_DISABLED']);
  assert.equal(await M.AgentMessage.countDocuments(), 0);
  await must(settings({ sendEnabled: { kerala: true } })); // another market's switch does not count
  assert.equal((await api('POST', '/api/bot/messages', { token: bot.token, body })).body.code, 'SEND_DISABLED');

  await must(settings({ sendEnabled: { chennai: true } }));
  const on = await api('POST', '/api/bot/messages', { token: bot.token, body });
  assert.equal(on.status, 201, JSON.stringify(on.body));
  assert.deepEqual([on.body.created, on.body.message.direction, on.body.message.providerMessageId, on.body.message.deliveredAt, on.body.message.createdByName], [true, 'outbound_sent', 'wamid.SAMPLE-1', null, 'AI agent']);
  assert.equal(on.body.message.sentAt, body.sentAt);
  const again = await api('POST', '/api/bot/messages', { token: bot.token, body });
  assert.deepEqual([again.status, again.body.created, again.body.message.id], [200, false, on.body.message.id]);
  assert.equal(await M.AgentMessage.countDocuments({ direction: 'outbound_sent' }), 1);
  // the same provider id for another lead is refused
  const other = await mkLead({ agentMarket: 'chennai' });
  const clash = await api('POST', '/api/bot/messages', { token: bot.token, body: { ...body, leadId: String(other._id) } });
  assert.deepEqual([clash.status, clash.body.code], [409, 'PROVIDER_ID_IN_USE']);
  // a repeat is answered even after the switch is turned off again (it is already stored)
  await must(settings({ sendEnabled: { chennai: false } }));
  assert.equal((await api('POST', '/api/bot/messages', { token: bot.token, body })).status, 200);

  const rows = await auditRows({ action: 'bot.messages.sent' });
  assert.deepEqual(rows.map((r) => r.result), ['refused', 'refused', 'ok', 'ok', 'refused', 'ok']);
  assert.match(rows[2].summary, /Recorded a message the agent service sent/);
  assert.doesNotMatch(rows[2].summary, /Sample reply/); // never the message text
  assert.equal(rows[2].details.providerMessageId, 'wamid.SAMPLE-1');
  // it shows in the thread for staff
  const thread = await api('GET', `/api/agent-conversations/${lead._id}/messages`, { token: users.salesToken });
  assert.deepEqual(thread.body.items.map((m) => m.direction), ['outbound_sent']);
});

test('outbound_sent from a draft: the draft must be this lead\'s; its text is used when none is given; recorded while stopped', { skip }, async () => {
  await must(settings({ sendEnabled: { kerala: true }, modes: { sales: { kerala: 'hybrid' } } }));
  const bot = await makeBot();
  const lead = await mkLead();
  const draft = await api('POST', '/api/bot/messages', { token: bot.token, body: { leadId: String(lead._id), direction: 'outbound_draft', text: 'Sample draft text' } });
  assert.equal(draft.status, 201);
  const approve = await api('POST', `/api/agent-messages/${draft.body.message.id}/approve`, { token: users.salesToken });
  assert.equal(approve.status, 200);
  // approving stays status-only: nothing sent, nothing recorded as sent
  assert.deepEqual([approve.body.direction, approve.body.deliveredAt, approve.body.sentAt, approve.body.providerMessageId], ['outbound_approved', null, null, '']);
  assert.equal(await M.AgentMessage.countDocuments({ direction: 'outbound_sent' }), 0);

  const otherLead = await mkLead();
  const wrong = await api('POST', '/api/bot/messages', { token: bot.token, body: { leadId: String(otherLead._id), direction: 'outbound_sent', providerMessageId: 'wamid.SAMPLE-2', draftId: draft.body.message.id } });
  assert.equal(wrong.status, 404);
  await must(api('POST', '/api/agent-settings/stop', { token: users.adminToken, body: { functions: ['sales'], reason: 'sample drill' } }));
  const sent = await api('POST', '/api/bot/messages', { token: bot.token, body: { leadId: String(lead._id), direction: 'outbound_sent', providerMessageId: 'wamid.SAMPLE-2', draftId: draft.body.message.id } });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  assert.deepEqual([sent.body.message.text, sent.body.message.draftId], ['Sample draft text', draft.body.message.id]);
  const row = (await auditRows({ action: 'bot.messages.sent', result: 'ok' })).pop();
  assert.match(row.summary, /while the sales agent was stopped/);
  assert.deepEqual([row.details.draftDirection, row.details.stopped, row.details.market], ['outbound_approved', true, 'kerala']);
  // the draft itself is unchanged
  const d = await M.AgentMessage.findById(draft.body.message.id).lean();
  assert.deepEqual([d.direction, d.deliveredAt], ['outbound_approved', null]);
  // inbound messages and drafts behave as before (inbound stored while stopped)
  const inbound = await api('POST', '/api/bot/messages', { token: bot.token, body: { leadId: String(lead._id), direction: 'inbound', text: 'Sample customer words' } });
  assert.equal(inbound.status, 201);

  // A PENDING draft the agent sent itself leaves the staff queue: marked approved by the AI agent, still never "delivered".
  await must(api('POST', '/api/agent-settings/resume', { token: users.adminToken, body: { functions: ['sales'], reason: 'sample drill over' } }));
  const pending = await api('POST', '/api/bot/messages', { token: bot.token, body: { leadId: String(lead._id), direction: 'outbound_draft', text: 'Sample auto-sent draft' } });
  assert.equal(pending.status, 201);
  const auto = await api('POST', '/api/bot/messages', { token: bot.token, body: { leadId: String(lead._id), direction: 'outbound_sent', providerMessageId: 'wamid.SAMPLE-3', draftId: pending.body.message.id } });
  assert.equal(auto.status, 201, JSON.stringify(auto.body));
  const p = await M.AgentMessage.findById(pending.body.message.id).lean();
  assert.deepEqual([p.direction, p.decidedByName, p.decidedBy, p.deliveredAt], ['outbound_approved', 'AI agent (sent automatically)', null, null]);
  assert.ok(p.decidedAt instanceof Date);
});
