// Option B rules (no database): marketlessLeadMode — what the agent may do for a lead that has NO market yet. Default manual (as before);
// hybrid lets the AI DRAFT (staff approve); never automatic; the admin stop and a person taking over still win; quotes and sent messages
// stay refused for such a lead. node --test tests/agentMarketless.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_AGENT_SETTINGS,
  MARKETLESS_MODES,
  UNKNOWN_MARKET,
  applyChanges,
  diffChanges,
  effectiveMode,
  leadSalesMode,
  mergeSettings,
  validatePatch,
} from '../utils/agentSettings.js';
import { botStatusOf, draftRefusal } from '../utils/agentMessages.js';
import { botConfigOf, validateConfigQuery } from '../utils/agentBotConfig.js';
import { sendRefusal } from '../utils/agentSentMessages.js';
import { quoteRefusal } from '../utils/agentQuotes.js';

const s = (stored = {}) => mergeSettings(stored);
const hybridLess = (extra = {}) => s({ marketlessLeadMode: 'hybrid', ...extra });

test('marketlessLeadMode starts manual (today\'s behaviour) and only manual or hybrid exist', () => {
  assert.equal(DEFAULT_AGENT_SETTINGS.marketlessLeadMode, 'manual');
  assert.equal(s().marketlessLeadMode, 'manual');
  assert.deepEqual(MARKETLESS_MODES, ['manual', 'hybrid']);
  assert.equal(UNKNOWN_MARKET, 'unknown');
  assert.equal(s({ marketlessLeadMode: 'hybrid' }).marketlessLeadMode, 'hybrid');
});

test('validatePatch: manual and hybrid are accepted; automatic, ai and anything else are refused (the whole patch with them)', () => {
  assert.deepEqual(validatePatch({ marketlessLeadMode: 'hybrid' }).changes, { marketlessLeadMode: 'hybrid' });
  assert.deepEqual(validatePatch({ marketlessLeadMode: 'manual' }).changes, { marketlessLeadMode: 'manual' });
  for (const bad of ['automatic', 'ai', 'AI', 'Hybrid', '', null, true, 1, ['hybrid'], { mode: 'hybrid' }]) {
    const r = validatePatch({ marketlessLeadMode: bad });
    assert.equal(r.ok, false, `accepted ${JSON.stringify(bad)}`);
  }
  assert.match(validatePatch({ marketlessLeadMode: 'automatic' }).errors[0], /never automatic/);
  // one bad value refuses the others in the same patch
  const mixed = validatePatch({ marketlessLeadMode: 'automatic', lockMinutes: 12 });
  assert.equal(mixed.ok, false);
  // a per-market path under it is not a setting
  assert.equal(validatePatch({ marketlessLeadMode: { bangalore: 'hybrid' } }).ok, false);
});

test('history: the change is one row from manual to hybrid; the same value again is no change', () => {
  const cur = s();
  const { changes } = validatePatch({ marketlessLeadMode: 'hybrid' });
  assert.deepEqual(diffChanges(cur, changes), [{ field: 'marketlessLeadMode', from: 'manual', to: 'hybrid' }]);
  const next = applyChanges(cur, changes);
  assert.equal(next.marketlessLeadMode, 'hybrid');
  assert.deepEqual(diffChanges(next, changes), []);
});

test('leadSalesMode: a lead without a market follows marketlessLeadMode; a lead with one is exactly effectiveMode', () => {
  for (const none of ['', null, undefined]) {
    assert.equal(leadSalesMode(s(), none), 'manual');
    assert.equal(leadSalesMode(hybridLess(), none), 'hybrid');
  }
  // the admin stop wins
  assert.equal(leadSalesMode(hybridLess({ stopped: { sales: true } }), ''), 'manual');
  // only the sales stop counts (marketing stopped: still hybrid)
  assert.equal(leadSalesMode(hybridLess({ stopped: { marketing: true } }), ''), 'hybrid');
  // a bad stored value (written around the API) is manual, never automatic
  for (const bad of ['automatic', 'ai', 'HYBRID', 7]) assert.equal(leadSalesMode(s({ marketlessLeadMode: bad }), ''), 'manual');
  // a lead WITH a market: the setting changes nothing
  for (const m of ['kerala', 'bangalore', 'chennai']) {
    assert.equal(leadSalesMode(hybridLess(), m), 'manual');
    assert.equal(leadSalesMode(hybridLess(), m), effectiveMode(hybridLess(), 'sales', m));
  }
  const auto = hybridLess({ modes: { sales: { chennai: 'automatic' } } });
  assert.equal(leadSalesMode(auto, 'chennai'), 'automatic');
  assert.equal(leadSalesMode(auto, ''), 'hybrid'); // never automatic for a market-less lead, even when a market is automatic
  assert.equal(leadSalesMode(hybridLess(), 'mysore'), 'manual'); // not a market: manual, as effectiveMode
});

test('draftRefusal: default 409 AGENT_MODE_MANUAL for a market-less lead (same answer as before); hybrid allows the draft', () => {
  const before = draftRefusal({ settings: s(), market: '' });
  assert.deepEqual(before, { status: 409, code: 'AGENT_MODE_MANUAL', message: 'The agent is in manual mode for this market: it writes no drafts.' });
  assert.equal(draftRefusal({ settings: hybridLess(), market: '' }), null);
  assert.equal(draftRefusal({ settings: hybridLess(), market: undefined }), null);
  assert.equal(draftRefusal({ settings: hybridLess(), market: '', handoverStatus: 'waiting' }), null);
});

test('draftRefusal: the admin stop (423) and a person taking over (409 BOT_PAUSED) still win in hybrid', () => {
  const stopped = draftRefusal({ settings: hybridLess({ stopped: { sales: true } }), market: '' });
  assert.deepEqual([stopped.status, stopped.code], [423, 'AGENT_STOPPED']);
  const paused = draftRefusal({ settings: hybridLess(), market: '', handoverStatus: 'assigned' });
  assert.deepEqual([paused.status, paused.code], [409, 'BOT_PAUSED']);
  const both = draftRefusal({ settings: hybridLess({ stopped: { sales: true } }), market: '', handoverStatus: 'assigned' });
  assert.equal(both.code, 'AGENT_STOPPED');
  // a lead with a manual market stays refused whatever marketlessLeadMode says
  assert.equal(draftRefusal({ settings: hybridLess(), market: 'bangalore' }).code, 'AGENT_MODE_MANUAL');
});

test('botStatusOf: a market-less lead shows manual by default and active / limited / paused / stopped in hybrid', () => {
  assert.equal(botStatusOf({ settings: s(), market: '' }), 'manual');
  assert.equal(botStatusOf({ settings: hybridLess(), market: '' }), 'active');
  assert.equal(botStatusOf({ settings: hybridLess(), market: '', handoverStatus: 'waiting' }), 'limited');
  assert.equal(botStatusOf({ settings: hybridLess(), market: '', handoverStatus: 'assigned' }), 'paused');
  assert.equal(botStatusOf({ settings: hybridLess({ stopped: { sales: true } }), market: '' }), 'stopped');
  assert.equal(botStatusOf({ settings: hybridLess(), market: 'chennai' }), 'manual');
});

test('agent-config: market=unknown answers for a market-less lead; a missing market is still refused', () => {
  assert.deepEqual(validateConfigQuery({ market: 'unknown' }), { ok: true, market: 'unknown', errors: [] });
  assert.equal(validateConfigQuery({ market: 'UNKNOWN' }).market, 'unknown');
  assert.equal(validateConfigQuery({}).ok, false);
  assert.equal(validateConfigQuery({ market: '' }).ok, false);
  assert.equal(validateConfigQuery({ market: 'mysore' }).ok, false);
  assert.match(validateConfigQuery({ market: 'mysore' }).errors[0], /unknown/);

  const off = { market: 'unknown', model: null, effort: null, enabledLanguages: null, mode: 'manual', quotesEnabled: false, sendEnabled: false, stopped: false, callsEnabled: false, callingHours: null, maxCallAttempts: null, voiceNotesEnabled: false };
  assert.deepEqual(botConfigOf(s(), 'unknown'), off);
  assert.deepEqual(botConfigOf(hybridLess(), 'unknown'), { ...off, mode: 'hybrid' });
  // every market switched on and automatic: a market-less lead still has no quotes, no sending, no model of its own, never automatic
  const allOn = hybridLess({
    model: { kerala: 'claude-sonnet-5-5', bangalore: 'claude-sonnet-5-5', chennai: 'claude-sonnet-5-5' },
    quotesEnabled: { kerala: true, bangalore: true, chennai: true },
    sendEnabled: { kerala: true, bangalore: true, chennai: true },
    modes: { sales: { kerala: 'automatic', bangalore: 'automatic', chennai: 'automatic' } },
  });
  assert.deepEqual(botConfigOf(allOn, 'unknown'), { ...off, mode: 'hybrid' });
  // stopped: manual, standing still
  assert.deepEqual(botConfigOf(hybridLess({ stopped: { sales: true } }), 'unknown'), { ...off, stopped: true });
  // the per-market answer is unchanged by the new setting
  assert.equal(botConfigOf(hybridLess(), 'chennai').mode, 'manual');
});

test('quotes and sent messages stay refused for a market-less lead in hybrid (no market = no price, no send)', () => {
  const allOn = hybridLess({ sendEnabled: { kerala: true, bangalore: true, chennai: true }, quotesEnabled: { kerala: true, bangalore: true, chennai: true } });
  assert.equal(sendRefusal({ settings: allOn, market: '' }).code, 'SEND_DISABLED');
  assert.equal(sendRefusal({ settings: allOn, market: 'unknown' }).code, 'SEND_DISABLED');
  const q = quoteRefusal({ settings: allOn, market: '', mode: leadSalesMode(allOn, ''), handoverStatus: null });
  assert.equal(q.code, 'QUOTES_DISABLED');
});
