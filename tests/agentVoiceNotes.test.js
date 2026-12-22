// Voice-notes step: the rules (no database). Every value below is SAMPLE data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { VOICE_NOTE_FAIL_REASONS, validateVoiceNote, voiceNoteView } from '../utils/agentVoiceNotes.js';
import { toMessageView, validateBotMessage } from '../utils/agentMessages.js';
import { DEFAULT_AGENT_SETTINGS, mergeSettings, validatePatch } from '../utils/agentSettings.js';
import { botConfigOf } from '../utils/agentBotConfig.js';

const LEAD = '65a000000000000000000001';
const MSG = '65a000000000000000000002';
const ok = { durationSec: 42, transcribed: true, confidence: 0.91, language: 'ml', provider: 'mock', failReason: '' };

test('voiceNotesEnabled starts OFF in every market and is a plain admin switch', () => {
  for (const m of ['kerala', 'bangalore', 'chennai']) assert.equal(DEFAULT_AGENT_SETTINGS.voiceNotesEnabled[m], false);
  assert.equal(mergeSettings({}).voiceNotesEnabled.chennai, false);
  assert.deepEqual(validatePatch({ voiceNotesEnabled: { chennai: true } }).changes, { 'voiceNotesEnabled.chennai': true });
  assert.equal(validatePatch({ voiceNotesEnabled: { chennai: 'yes' } }).ok, false);
  assert.equal(validatePatch({ voiceNotesEnabled: { mumbai: true } }).ok, false);
  assert.equal(validatePatch({ voiceNotesEnabled: true }).ok, false);
});

test('agent config: voiceNotesEnabled only when exactly on; false while stopped and for a lead without a market', () => {
  assert.equal(botConfigOf(mergeSettings({}), 'bangalore').voiceNotesEnabled, false);
  const on = mergeSettings({ voiceNotesEnabled: { bangalore: true } });
  assert.equal(botConfigOf(on, 'bangalore').voiceNotesEnabled, true);
  assert.equal(botConfigOf(on, 'chennai').voiceNotesEnabled, false);
  assert.equal(botConfigOf(mergeSettings({ voiceNotesEnabled: { bangalore: true }, stopped: { sales: true } }), 'bangalore').voiceNotesEnabled, false);
  assert.equal(botConfigOf(on, 'unknown').voiceNotesEnabled, false);
});

test('validateVoiceNote: a transcribed note, a failed one, and nonsense', () => {
  assert.deepEqual(validateVoiceNote(ok), { ok: true, errors: [], value: ok });
  const failed = validateVoiceNote({ durationSec: null, transcribed: false, failReason: 'feature_off' });
  assert.deepEqual(failed.value, { durationSec: null, transcribed: false, confidence: null, language: '', provider: '', failReason: 'feature_off' });
  assert.equal(validateVoiceNote({ ...ok, durationSec: 42.04 }).value.durationSec, 42);
  assert.equal(validateVoiceNote({ ...ok, confidence: 0.12345 }).value.confidence, 0.123);
  assert.equal(validateVoiceNote({ ...ok, language: 'BN' }).value.language, 'bn'); // a language the agent does not write is still stored
  for (const r of VOICE_NOTE_FAIL_REASONS) assert.equal(validateVoiceNote({ transcribed: false, failReason: r }).ok, true, r);
  for (const bad of [
    null,
    'x',
    [],
    { ...ok, transcribed: 'yes' },
    { ...ok, durationSec: -1 },
    { ...ok, durationSec: 99999 },
    { ...ok, durationSec: '42' },
    { ...ok, confidence: 1.5 },
    { ...ok, confidence: -0.1 },
    { ...ok, language: 'malayalam' },
    { ...ok, provider: 'Bad Provider!' },
    { ...ok, failReason: 'silence' }, // transcribed with a reason
    { transcribed: false }, // not transcribed without a reason
    { transcribed: false, failReason: 'something_else' },
  ]) assert.equal(validateVoiceNote(bad).ok, false, JSON.stringify(bad));
});

test('POST /api/bot/messages rules: voiceNote only on an inbound message; absent = null (every older message is unchanged)', () => {
  const base = { leadId: LEAD, direction: 'inbound', text: 'Sample transcript: wedding in Kochi' };
  assert.equal(validateBotMessage(base).value.voiceNote, null);
  assert.deepEqual(validateBotMessage({ ...base, voiceNote: ok }).value.voiceNote, ok);
  const draft = validateBotMessage({ ...base, direction: 'outbound_draft', voiceNote: ok });
  assert.equal(draft.ok, false);
  assert.match(draft.errors.join(' '), /only on an inbound/);
  assert.equal(validateBotMessage({ ...base, voiceNote: { transcribed: 'no' } }).ok, false);
});

test('views: voiceNote is null for older and typed messages, the stored facts otherwise', () => {
  assert.equal(toMessageView({ _id: MSG, leadId: LEAD, direction: 'inbound', text: 'Sample' }).voiceNote, null);
  assert.equal(toMessageView({ _id: MSG, leadId: LEAD, direction: 'inbound', text: 'Sample', voiceNote: null }).voiceNote, null);
  const v = toMessageView({ _id: MSG, leadId: LEAD, direction: 'inbound', text: '[Voice note, 0:42, not transcribed]', voiceNote: { durationSec: 42, transcribed: false, failReason: 'low_confidence' } });
  assert.deepEqual(v.voiceNote, { durationSec: 42, transcribed: false, confidence: null, language: '', provider: '', failReason: 'low_confidence' });
  assert.equal(voiceNoteView({}), null);
});
