// WhatsApp voice notes (voice-notes step). Rules only, NO imports (utils/agentMessages.js imports this file).
//
// A customer's voice note is stored as an ordinary INBOUND message: its text is the automatic transcript when the agent service could
// transcribe it, else a placeholder such as "[Voice note, 0:42, not transcribed]". The optional `voiceNote` object says it was a voice note
// and how the transcript came about, so staff see it in the console. The CRM NEVER stores audio, a link to the audio or the WhatsApp
// media id: only these facts. Messages without it (every message before this step, and every typed one) are unchanged.
//
// The agent service transcribes only when its own switch (VOICE_NOTES_ENABLED + a transcriber) AND the market's `voiceNotesEnabled`
// setting are on. The setting starts OFF in every market (utils/agentSettings.js).

/** Why a voice note was not transcribed. '' only when it was. */
export const VOICE_NOTE_FAIL_REASONS = [
  'feature_off', // the switch is off (the agent service's or the market's): nothing was downloaded
  'silence', // nothing was said, or the transcript was empty
  'low_confidence', // the transcriber was not sure enough
  'too_long', // longer than the service's limit (VOICE_NOTE_MAX_SECONDS)
  'too_large', // bigger than WhatsApp's 16 MB audio limit
  'unsupported_format', // not an audio type the service accepts
  'unsupported_language', // a language the agent does not write (or that is switched off)
  'download_failed', // WhatsApp's media could not be fetched
  'transcription_failed', // the speech-to-text service failed or timed out
  'daily_cap', // the day's minutes cap (VOICE_NOTE_DAILY_MINUTES_CAP) was reached
];
/** The longest duration stored (seconds). The service's own cap is much lower (120 s by default); this only refuses nonsense. */
export const VOICE_NOTE_DURATION_MAX = 4 * 3600;
const LANGUAGE_CODE = /^[a-z]{2,3}$/;
const PROVIDER = /^[a-z0-9][a-z0-9_.-]{0,39}$/;

/**
 * Checks the optional `voiceNote` of POST /api/bot/messages (inbound only; the caller checks the direction).
 * { durationSec: number|null, transcribed: boolean, confidence: number|null (0..1), language: '' | 'ml' | ..., provider: '' | 'sarvam' | ...,
 *   failReason: '' when transcribed, else one of VOICE_NOTE_FAIL_REASONS }.
 * Returns { ok, value, errors }. `language` is any 2-3 letter code (a transcriber may hear a language the agent does not write).
 */
export const validateVoiceNote = (raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, value: null, errors: ['"voiceNote" must be an object.'] };
  const errors = [];
  const d = raw.durationSec;
  let durationSec = null;
  if (d != null) {
    if (typeof d !== 'number' || !Number.isFinite(d) || d < 0 || d > VOICE_NOTE_DURATION_MAX) errors.push(`"voiceNote.durationSec" must be a number of seconds from 0 to ${VOICE_NOTE_DURATION_MAX}, or null.`);
    else durationSec = Math.round(d * 10) / 10;
  }
  if (typeof raw.transcribed !== 'boolean') errors.push('"voiceNote.transcribed" must be true or false.');
  const c = raw.confidence;
  let confidence = null;
  if (c != null) {
    if (typeof c !== 'number' || !Number.isFinite(c) || c < 0 || c > 1) errors.push('"voiceNote.confidence" must be a number from 0 to 1, or null.');
    else confidence = Math.round(c * 1000) / 1000;
  }
  const language = raw.language == null ? '' : String(raw.language).trim().toLowerCase();
  if (language && !LANGUAGE_CODE.test(language)) errors.push('"voiceNote.language" must be a 2 or 3 letter language code, or empty.');
  const provider = raw.provider == null ? '' : String(raw.provider).trim().toLowerCase();
  if (provider && !PROVIDER.test(provider)) errors.push('"voiceNote.provider" must be a short name (letters, digits, - _ .; at most 40), or empty.');
  const failReason = raw.failReason == null ? '' : String(raw.failReason);
  if (raw.transcribed === true && failReason) errors.push('"voiceNote.failReason" must be empty when the voice note was transcribed.');
  if (raw.transcribed === false && !VOICE_NOTE_FAIL_REASONS.includes(failReason)) errors.push(`"voiceNote.failReason" must be one of ${VOICE_NOTE_FAIL_REASONS.join(', ')} when the voice note was not transcribed.`);
  if (errors.length) return { ok: false, value: null, errors };
  return { ok: true, errors: [], value: { durationSec, transcribed: raw.transcribed, confidence, language, provider, failReason } };
};

/** What the console and the bot read; null for a message that is not a voice note (every message stored before this step). */
export const voiceNoteView = (v) => {
  if (!v || typeof v !== 'object' || typeof v.transcribed !== 'boolean') return null;
  return {
    durationSec: typeof v.durationSec === 'number' ? v.durationSec : null,
    transcribed: v.transcribed,
    confidence: typeof v.confidence === 'number' ? v.confidence : null,
    language: v.language ?? '',
    provider: v.provider ?? '',
    failReason: v.failReason ?? '',
  };
};
