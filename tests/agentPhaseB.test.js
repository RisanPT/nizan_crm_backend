// Phase B rules (no database): the per-market agent config settings, the bot's agent-config answer, recording a sent message, the new
// scopes and the no_price handover reason. node --test tests/agentPhaseB.test.js
// Every id, name and number below is SAMPLE data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_AGENT_SETTINGS, applyChanges, diffChanges, mergeSettings, validatePatch } from '../utils/agentSettings.js';
import { AGENT_LANGUAGES, EFFORTS, LANGUAGES_NEEDING_REVIEW, checkLanguages, checkModel } from '../utils/agentModelConfig.js';
import { botConfigOf, validateConfigQuery } from '../utils/agentBotConfig.js';
import { sendRefusal, validateSentMessage } from '../utils/agentSentMessages.js';
import { BOT_SCOPES, validateScopes } from '../utils/botAuth.js';
import { HANDOVER_REASONS, validateBotHandover } from '../utils/agentHandovers.js';
import { DIRECTIONS, toMessageView } from '../utils/agentMessages.js';

const LEAD = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const DRAFT = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const PKG = 'cccccccccccccccccccccccc';

test('the new per-market settings start OFF and empty: no model, effort or languages of our own, quotes and sending off, no package listed', () => {
  const s = mergeSettings();
  for (const m of ['kerala', 'bangalore', 'chennai']) {
    assert.equal(s.model[m], null);
    assert.equal(s.effort[m], null);
    assert.equal(s.enabledLanguages[m], null);
    assert.equal(s.quotesEnabled[m], false);
    assert.equal(s.sendEnabled[m], false);
  }
  assert.deepEqual(s.quotePackageIds, []);
  assert.equal(DEFAULT_AGENT_SETTINGS.quotesEnabled.bangalore, false);
});

test('stored per-market values win over the defaults; a list survives the merge', () => {
  const s = mergeSettings({ model: { chennai: 'claude-sonnet-5-5' }, enabledLanguages: { chennai: ['en', 'ta'] }, sendEnabled: { kerala: true }, quotePackageIds: [PKG] });
  assert.equal(s.model.chennai, 'claude-sonnet-5-5');
  assert.equal(s.model.bangalore, null);
  assert.deepEqual(s.enabledLanguages.chennai, ['en', 'ta']);
  assert.equal(s.sendEnabled.kerala, true);
  assert.equal(s.sendEnabled.chennai, false);
  assert.deepEqual(s.quotePackageIds, [PKG]);
});

test('a valid Phase B patch: models, efforts, languages, switches and the package list (null clears back to the service default)', () => {
  const r = validatePatch({
    model: { bangalore: 'claude-opus-5-5', chennai: null, kerala: '' },
    effort: { bangalore: 'xhigh', chennai: null },
    enabledLanguages: { bangalore: ['en', 'kn'], chennai: null },
    quotesEnabled: { bangalore: true },
    sendEnabled: { chennai: false },
    quotePackageIds: [PKG],
  });
  assert.equal(r.ok, true, r.errors.join(' '));
  assert.deepEqual(r.changes, {
    'model.bangalore': 'claude-opus-5-5',
    'model.chennai': null,
    'model.kerala': null,
    'effort.bangalore': 'xhigh',
    'effort.chennai': null,
    'enabledLanguages.bangalore': ['en', 'kn'],
    'enabledLanguages.chennai': null,
    'quotesEnabled.bangalore': true,
    'sendEnabled.chennai': false,
    quotePackageIds: [PKG],
  });
});

test('bad Phase B values are refused, and one bad value refuses the whole patch', () => {
  for (const patch of [
    { model: { bangalore: 'gpt-4' } },
    { model: { bangalore: 'Claude-Sonnet' } },
    { model: { bangalore: 'claude-' + 'x'.repeat(80) } },
    { model: { bangalore: 5 } },
    { model: { mysore: 'claude-sonnet-5-5' } },
    { effort: { chennai: 'extreme' } },
    { enabledLanguages: { chennai: [] } },
    { enabledLanguages: { chennai: ['en', 'en'] } },
    { enabledLanguages: { chennai: ['fr'] } },
    { enabledLanguages: { chennai: 'en' } },
    { enabledLanguages: null },
    { quotesEnabled: { bangalore: 'yes' } },
    { sendEnabled: { bangalore: 1 } },
    { quotesEnabled: true },
    { quotePackageIds: ['not-an-id'] },
    { quotePackageIds: [PKG, PKG] },
    { quotePackageIds: Array.from({ length: 21 }, (_, i) => i.toString(16).padStart(24, '0')) },
  ]) {
    const r = validatePatch({ ...patch, lockMinutes: 12 });
    assert.equal(r.ok, false, JSON.stringify(patch));
    assert.deepEqual(r.changes.lockMinutes, 12);
  }
});

test('the model and language checks', () => {
  assert.deepEqual(checkModel('claude-haiku-5-5'), { ok: true, value: 'claude-haiku-5-5' });
  assert.deepEqual(checkModel(null), { ok: true, value: null });
  assert.equal(checkModel('claude-Sonnet').ok, false);
  assert.equal(checkLanguages([]).ok, false);
  assert.deepEqual(AGENT_LANGUAGES, ['en', 'ml', 'ta', 'kn', 'hi', 'te']);
  assert.deepEqual(LANGUAGES_NEEDING_REVIEW, ['kn', 'hi', 'te']);
  assert.deepEqual(EFFORTS, ['low', 'medium', 'high', 'xhigh', 'max']);
});

test('the diff of a change shows the old and new value, a list in another order is no change, null and a list differ', () => {
  const current = mergeSettings({ enabledLanguages: { chennai: ['en', 'ta'] } });
  const d = diffChanges(current, { 'enabledLanguages.chennai': ['ta', 'en'], 'enabledLanguages.bangalore': ['en'], 'quotesEnabled.bangalore': true, 'model.kerala': null });
  assert.deepEqual(d, [
    { field: 'enabledLanguages.bangalore', from: null, to: ['en'] },
    { field: 'quotesEnabled.bangalore', from: false, to: true },
  ]);
  const next = applyChanges(current, { 'quotesEnabled.bangalore': true });
  assert.equal(next.quotesEnabled.bangalore, true);
  assert.equal(current.quotesEnabled.bangalore, false);
});

test('the bot config: null means the service default; mode is the effective one; while stopped both switches read false', () => {
  const s = mergeSettings({ model: { bangalore: 'claude-sonnet-5-5' }, effort: { bangalore: 'high' }, enabledLanguages: { bangalore: ['en', 'kn'] }, modes: { sales: { bangalore: 'hybrid' } }, quotesEnabled: { bangalore: true }, sendEnabled: { bangalore: true } });
  assert.deepEqual(botConfigOf(s, 'bangalore'), { market: 'bangalore', model: 'claude-sonnet-5-5', effort: 'high', enabledLanguages: ['en', 'kn'], mode: 'hybrid', quotesEnabled: true, sendEnabled: true, stopped: false, callsEnabled: false, callingHours: { start: '09:00', end: '21:00' }, maxCallAttempts: 3, voiceNotesEnabled: false });
  assert.deepEqual(botConfigOf(s, 'chennai'), { market: 'chennai', model: null, effort: null, enabledLanguages: null, mode: 'manual', quotesEnabled: false, sendEnabled: false, stopped: false, callsEnabled: false, callingHours: { start: '09:00', end: '21:00' }, maxCallAttempts: 3, voiceNotesEnabled: false });
  const stopped = applyChanges(s, { 'stopped.sales': true });
  const c = botConfigOf(stopped, 'bangalore');
  assert.deepEqual([c.mode, c.quotesEnabled, c.sendEnabled, c.stopped], ['manual', false, false, true]);
  assert.equal(validateConfigQuery({ market: 'Chennai' }).market, 'chennai');
  assert.equal(validateConfigQuery({ market: 'mysore' }).ok, false);
  assert.equal(validateConfigQuery({}).ok, false);
});

test('a sent message needs the lead, the provider id and the text (or a draft); the time may not be far in the future', () => {
  const now = new Date('2026-12-15T10:00:00Z');
  const ok = validateSentMessage({ leadId: LEAD, direction: 'outbound_sent', providerMessageId: ' wamid.SAMPLE1 ', text: 'Sample reply', sentAt: '2026-12-15T09:59:00Z', language: 'EN' }, now);
  assert.equal(ok.ok, true, ok.errors.join(' '));
  assert.deepEqual(ok.value, { leadId: LEAD, providerMessageId: 'wamid.SAMPLE1', draftId: null, text: 'Sample reply', sentAt: new Date('2026-12-15T09:59:00Z'), language: 'en' });
  const fromDraft = validateSentMessage({ leadId: LEAD, direction: 'outbound_sent', providerMessageId: 'wamid.SAMPLE2', draftId: DRAFT }, now);
  assert.equal(fromDraft.ok, true);
  assert.equal(fromDraft.value.text, '');
  assert.equal(fromDraft.value.sentAt.getTime(), now.getTime()); // no time given: now
  for (const bad of [
    { direction: 'outbound_sent', providerMessageId: 'x', text: 't' },
    { leadId: LEAD, direction: 'outbound_sent', text: 't' },
    { leadId: LEAD, direction: 'outbound_sent', providerMessageId: 'x' },
    { leadId: LEAD, direction: 'outbound_sent', providerMessageId: 'x', text: 't', draftId: 'nope' },
    { leadId: LEAD, direction: 'outbound_sent', providerMessageId: 'x', text: 't', sentAt: 'yesterday-ish' },
    { leadId: LEAD, direction: 'outbound_sent', providerMessageId: 'x', text: 't', sentAt: '2026-12-15T11:00:00Z' },
    { leadId: LEAD, direction: 'outbound_sent', providerMessageId: 'x'.repeat(201), text: 't' },
    { leadId: LEAD, direction: 'outbound_sent', providerMessageId: 'x', text: 't', language: 'fr' },
    { leadId: LEAD, direction: 'inbound', providerMessageId: 'x', text: 't' },
  ]) assert.equal(validateSentMessage(bad, now).ok, false, JSON.stringify(bad));
});

test('a sent message is refused unless the lead\'s market has sendEnabled on', () => {
  const off = mergeSettings();
  const on = mergeSettings({ sendEnabled: { chennai: true } });
  assert.equal(sendRefusal({ settings: off, market: 'chennai' }).code, 'SEND_DISABLED');
  assert.equal(sendRefusal({ settings: on, market: 'bangalore' }).code, 'SEND_DISABLED');
  assert.equal(sendRefusal({ settings: on, market: '' }).code, 'SEND_DISABLED');
  assert.equal(sendRefusal({ settings: on, market: 'chennai' }), null);
  assert.equal(sendRefusal({ settings: off, market: 'chennai' }).status, 409);
});

test('the new scopes can be granted, the no_price reason exists, outbound_sent is a direction and its fields are in the view', () => {
  assert.ok(BOT_SCOPES.includes('quotes:write'));
  assert.ok(BOT_SCOPES.includes('settings:read'));
  assert.deepEqual(validateScopes(['quotes:write', 'settings:read']), { ok: true, scopes: ['quotes:write', 'settings:read'], errors: [] });
  assert.ok(HANDOVER_REASONS.includes('no_price'));
  assert.equal(validateBotHandover({ leadId: LEAD, reason: 'no_price', summary: 'Sample: no CRM price' }).ok, true);
  assert.ok(DIRECTIONS.includes('outbound_sent'));
  const v = toMessageView({ _id: DRAFT, leadId: LEAD, direction: 'outbound_sent', text: 'Sample', providerMessageId: 'wamid.SAMPLE', draftId: LEAD, sentAt: new Date('2026-12-15T09:00:00Z') });
  assert.deepEqual([v.providerMessageId, v.draftId, v.sentAt.toISOString(), v.deliveredAt], ['wamid.SAMPLE', LEAD, '2026-12-15T09:00:00.000Z', null]);
  const old = toMessageView({ _id: DRAFT, leadId: LEAD, direction: 'inbound', text: 'Sample' });
  assert.deepEqual([old.providerMessageId, old.draftId, old.sentAt], ['', null, null]);
});
