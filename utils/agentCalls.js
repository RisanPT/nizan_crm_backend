// The AI calling agent's call records and the do-not-call list. Rules only (no database, no clock: `now` is passed in); the database side is
// services/agentCalls.js. Everything is OFF until an admin switches callsEnabled on for a market (utils/agentSettings.js).
//
// The rules (plan 6.3, 6.5, 6.10):
//  • The CRM places no call and stores no audio and no transcript: the calling agent's service reports each call (a record with a short,
//    factual summary and an outcome) and may keep a pointer to its own transcript (`transcriptRef`).
//  • An INBOUND call is always recorded (the customer called; staff must see it), whatever the switches say.
//  • An OUTBOUND call is refused while the sales agent is stopped (423), unless the lead's market has callsEnabled (409 CALLS_DISABLED), for a
//    lead on the do-not-call list (409 DO_NOT_CALL), outside the market's calling hours in Indian time (409 OUTSIDE_CALLING_HOURS), and once
//    the outbound attempts since the lead's last connected call reach maxCallAttempts (409 MAX_ATTEMPTS).
//  • "Don't call me" is honoured at once: an `opted_out` outcome puts the lead on the do-not-call list; only an admin or a manager may take a
//    lead off it again (with a reason).
import { isObjectId } from './agentHandovers.js';
import { LANGUAGES } from './botRouter.js';
import { MARKETS, getPath } from './agentSettings.js';
import { IST_OFFSET_MS, isDay, istEnd, istStart } from './istDate.js';
import { HHMM, checkHhmm } from './agentCallsMarketingConfig.js';

export const CALL_DIRECTIONS = ['inbound', 'outbound'];
export const CALL_STATUSES = ['queued', 'ringing', 'answered', 'no_answer', 'busy', 'failed', 'completed'];
export const CALL_OUTCOMES = ['qualified', 'callback_requested', 'handover', 'not_interested', 'wrong_number', 'opted_out', 'other'];
/** A call that reached the customer: it resets the outbound attempt count. */
export const CONNECTED_STATUSES = ['answered', 'completed'];
export const FINAL_STATUSES = ['no_answer', 'busy', 'failed', 'completed'];
/** The status moves a PATCH may make (the same status again is always fine). */
export const STATUS_MOVES = {
  queued: ['ringing', 'answered', 'no_answer', 'busy', 'failed', 'completed'],
  ringing: ['answered', 'no_answer', 'busy', 'failed', 'completed'],
  answered: ['completed', 'failed'],
  no_answer: [],
  busy: [],
  failed: [],
  completed: [],
};
export const DNC_SOURCES = ['call', 'chat', 'staff'];
/** Taking a lead OFF the do-not-call list (a compliance decision): admin and manager only. Putting one on: any handover role. */
export const DNC_REVERT_ROLES = ['admin', 'manager'];

export const SUMMARY_MAX = 1000;
export const TRANSCRIPT_REF_MAX = 300;
export const PROVIDER_MAX = 60;
export const PROVIDER_CALL_ID_MAX = 200;
export const DURATION_MAX = 6 * 3600;
export const REASON_MIN = 3;
export const REASON_MAX = 300;
export const CALL_LIMIT_DEFAULT = 50;
export const CALL_LIMIT_MAX = 200;
export const LEAD_CALLS_LIMIT = 50;
// A run of 10 or more digits (spaces, dashes and dots between them allowed) looks like a phone number: never in a summary.
const PHONE_LIKE = /(?:\d[\s.-]?){10,}/;

const text = (v, max) => String(v ?? '').trim().slice(0, max);
const blank = (v) => v === undefined || v === null || v === '';

export { HHMM, checkHhmm };

/** The Indian clock time of an instant as 'HH:MM'. */
export const istHhmm = (now) => new Date(new Date(now).getTime() + IST_OFFSET_MS).toISOString().slice(11, 16);

/** Inside the market's window: start <= now (IST) < end. A missing or broken window is never inside. */
export const withinCallingHours = (hours, now) => {
  const start = hours?.start;
  const end = hours?.end;
  if (!HHMM.test(String(start ?? '')) || !HHMM.test(String(end ?? '')) || !(start < end)) return false;
  const t = istHhmm(now);
  return t >= start && t < end;
};

const checkSummary = (raw, errors) => {
  const s = text(raw, SUMMARY_MAX + 1);
  if (s.length > SUMMARY_MAX) errors.push(`"summary" may hold at most ${SUMMARY_MAX} characters.`);
  else if (PHONE_LIKE.test(s)) errors.push('"summary" must not hold a phone number (facts only; the lead record has the number).');
  return s;
};

const checkTime = (raw, name, errors) => {
  if (blank(raw)) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) {
    errors.push(`"${name}" must be an ISO time.`);
    return null;
  }
  return d;
};

/** The optional fields shared by create and update. Only the fields present in the body are returned. */
const checkCommon = (body, errors) => {
  const out = {};
  if ('status' in body && !blank(body.status)) {
    if (!CALL_STATUSES.includes(body.status)) errors.push(`"status" must be one of ${CALL_STATUSES.join(', ')}.`);
    else out.status = body.status;
  }
  if ('startedAt' in body) out.startedAt = checkTime(body.startedAt, 'startedAt', errors);
  if ('endedAt' in body) out.endedAt = checkTime(body.endedAt, 'endedAt', errors);
  if ('durationSec' in body) {
    if (body.durationSec === null) out.durationSec = null;
    else if (!Number.isInteger(body.durationSec) || body.durationSec < 0 || body.durationSec > DURATION_MAX) errors.push(`"durationSec" must be a whole number from 0 to ${DURATION_MAX}, or null.`);
    else out.durationSec = body.durationSec;
  }
  if ('language' in body) {
    const l = blank(body.language) ? '' : String(body.language).toLowerCase();
    if (l && !LANGUAGES.includes(l)) errors.push(`"language" must be one of ${LANGUAGES.join(', ')} or empty.`);
    else out.language = l;
  }
  if ('recordingConsent' in body) {
    if (body.recordingConsent !== null && typeof body.recordingConsent !== 'boolean') errors.push('"recordingConsent" must be true, false or null.');
    else out.recordingConsent = body.recordingConsent;
  }
  if ('summary' in body) out.summary = checkSummary(body.summary, errors);
  if ('outcome' in body) {
    if (body.outcome === null || body.outcome === '') out.outcome = null;
    else if (!CALL_OUTCOMES.includes(body.outcome)) errors.push(`"outcome" must be one of ${CALL_OUTCOMES.join(', ')}, or null.`);
    else out.outcome = body.outcome;
  }
  if ('transcriptRef' in body) {
    const t = text(body.transcriptRef, TRANSCRIPT_REF_MAX + 1);
    if (t.length > TRANSCRIPT_REF_MAX) errors.push(`"transcriptRef" may hold at most ${TRANSCRIPT_REF_MAX} characters.`);
    else out.transcriptRef = t;
  }
  if (out.startedAt && out.endedAt && out.endedAt < out.startedAt) errors.push('"endedAt" is before "startedAt".');
  return out;
};

/**
 * Checks POST /api/bot/calls: { ok, value, errors }.
 *   { leadId, direction, provider, providerCallId, status?, startedAt?, endedAt?, durationSec?, language?, recordingConsent?, summary?, outcome?, transcriptRef? }
 */
export const validateCallInput = (body = {}) => {
  const errors = [];
  if (!isObjectId(body.leadId)) errors.push('"leadId" is required and must be a valid id.');
  if (!CALL_DIRECTIONS.includes(body.direction)) errors.push(`"direction" must be one of ${CALL_DIRECTIONS.join(', ')}.`);
  const provider = text(body.provider, PROVIDER_MAX + 1);
  if (!provider || provider.length > PROVIDER_MAX) errors.push(`"provider" is required (1 to ${PROVIDER_MAX} characters).`);
  const providerCallId = text(body.providerCallId, PROVIDER_CALL_ID_MAX + 1);
  if (!providerCallId || providerCallId.length > PROVIDER_CALL_ID_MAX) errors.push(`"providerCallId" is required (1 to ${PROVIDER_CALL_ID_MAX} characters).`);
  const common = checkCommon(body, errors);
  if (errors.length) return { ok: false, value: null, errors };
  return {
    ok: true,
    errors: [],
    value: {
      leadId: String(body.leadId),
      direction: body.direction,
      provider,
      providerCallId,
      status: common.status ?? 'queued',
      startedAt: common.startedAt ?? null,
      endedAt: common.endedAt ?? null,
      durationSec: common.durationSec ?? null,
      language: common.language ?? '',
      recordingConsent: common.recordingConsent === undefined ? null : common.recordingConsent,
      summary: common.summary ?? '',
      outcome: common.outcome ?? null,
      transcriptRef: common.transcriptRef ?? '',
    },
  };
};

export const PATCH_FIELDS = ['status', 'endedAt', 'durationSec', 'summary', 'outcome', 'recordingConsent', 'language', 'transcriptRef'];

/** Checks PATCH /api/bot/calls/:id: { ok, value: { only the fields given }, errors }. Unknown fields are refused (never silently dropped). */
export const validateCallPatch = (body = {}) => {
  const errors = [];
  const unknown = Object.keys(body ?? {}).filter((k) => !PATCH_FIELDS.includes(k));
  if (unknown.length) errors.push(`These fields cannot be changed here: ${unknown.join(', ')}. Use ${PATCH_FIELDS.join(', ')}.`);
  const value = checkCommon(body ?? {}, errors);
  if (!Object.keys(value).length && !errors.length) errors.push('Nothing to change.');
  return errors.length ? { ok: false, value: null, errors } : { ok: true, value, errors: [] };
};

/** May a call move from `from` to `to`? The same status is fine; final statuses stay. */
export const statusMoveAllowed = (from, to) => from === to || (STATUS_MOVES[from] ?? []).includes(to);

/**
 * Why an OUTBOUND call may not be recorded now, or null. Order: stopped (423), switch off (409 CALLS_DISABLED), do-not-call, calling hours,
 * attempts. `market` is the LEAD's market ('' = none: never on). `attemptsUsed` = outbound calls since the last connected call.
 */
export const outboundRefusal = ({ settings, market, doNotCall, attemptsUsed, now }) => {
  if (settings?.stopped?.sales === true) return { status: 423, code: 'AGENT_STOPPED', message: 'The sales agent is stopped by an administrator. No outbound call may be placed.' };
  if (!market) return { status: 409, code: 'CALLS_DISABLED', message: 'The lead has no market, so calls are not switched on for it. Nothing was stored.' };
  if (getPath(settings, `callsEnabled.${market}`) !== true) return { status: 409, code: 'CALLS_DISABLED', message: `Outbound calls are switched off for ${market} (callsEnabled). Nothing was stored.` };
  if (doNotCall) return { status: 409, code: 'DO_NOT_CALL', message: 'This lead asked not to be called. Nothing was stored.' };
  const hours = getPath(settings, `callingHours.${market}`);
  if (!withinCallingHours(hours, now)) {
    return { status: 409, code: 'OUTSIDE_CALLING_HOURS', message: `Outside the calling hours for ${market} (${hours?.start ?? '?'}-${hours?.end ?? '?'} Indian time; now ${istHhmm(now)}). Nothing was stored.` };
  }
  const max = getPath(settings, `maxCallAttempts.${market}`);
  if (Number.isInteger(max) && attemptsUsed >= max) return { status: 409, code: 'MAX_ATTEMPTS', message: `The lead has had ${attemptsUsed} outbound attempts since the last call that connected (the most is ${max}). Nothing was stored.` };
  return null;
};

/** { used, max, remaining } for a lead. max is null for a lead without a market. */
export const attemptsOf = (settings, market, used) => {
  const max = market ? getPath(settings, `maxCallAttempts.${market}`) ?? null : null;
  return { used, max, remaining: Number.isInteger(max) ? Math.max(0, max - used) : null };
};

/** A short, safe audit summary of a call: never its summary text, never a phone number. */
export const callAuditLine = (call) =>
  `${call.direction} call ${call.providerCallId} (${call.provider}) for lead ${call.leadId}: ${call.status}${call.outcome ? `, outcome ${call.outcome}` : ''}${call.market ? `, ${call.market}` : ''}`;

const leadOf = (v) => (v && typeof v === 'object' && v._id ? { id: String(v._id), name: v.name ?? '', status: v.status ?? '' } : null);
const idOf = (v) => (v && typeof v === 'object' && v._id ? String(v._id) : v == null ? '' : String(v));

/** The shape the bot and the console read. */
export const toCallView = (row) => ({
  id: String(row._id),
  leadId: idOf(row.leadId),
  lead: leadOf(row.leadId),
  market: row.market ?? '',
  direction: row.direction,
  provider: row.provider ?? '',
  providerCallId: row.providerCallId ?? '',
  status: row.status,
  startedAt: row.startedAt ?? null,
  endedAt: row.endedAt ?? null,
  durationSec: row.durationSec ?? null,
  language: row.language ?? '',
  recordingConsent: row.recordingConsent ?? null,
  summary: row.summary ?? '',
  outcome: row.outcome ?? null,
  attemptNo: row.attemptNo ?? null,
  transcriptRef: row.transcriptRef ?? '',
  createdBy: { type: row.createdBy?.type ?? 'bot', id: row.createdBy?.id ?? '', name: row.createdBy?.name ?? '' },
  updatedByName: row.updatedByName ?? '',
  createdAt: row.createdAt ?? null,
  updatedAt: row.updatedAt ?? null,
});

/** The do-not-call view of a lead (no row = not on the list). */
export const toPrefView = (leadId, row) => ({
  leadId: String(leadId),
  doNotCall: row?.doNotCall === true,
  doNotCallAt: row?.doNotCall === true ? row.doNotCallAt ?? null : null,
  source: row?.source ?? '',
  reason: row?.reason ?? '',
  updatedByName: row?.updatedByName ?? '',
  updatedAt: row?.updatedAt ?? null,
});

/** Checks a do-not-call change: { ok, value: { value, reason, source }, errors }. `who` is 'bot' or 'staff'. */
export const validateDncInput = (body = {}, who) => {
  const errors = [];
  const reason = text(body.reason, REASON_MAX);
  if (who === 'bot') {
    if (body.value !== undefined && body.value !== true) errors.push('A bot can only put a lead on the do-not-call list ("value" true); only staff can take a lead off it.');
    const source = blank(body.source) ? 'call' : String(body.source);
    if (!['call', 'chat'].includes(source)) errors.push('"source" must be call or chat.');
    return errors.length ? { ok: false, value: null, errors } : { ok: true, value: { value: true, reason, source }, errors: [] };
  }
  if (typeof body.value !== 'boolean') errors.push('"value" must be true or false.');
  if (reason.length < REASON_MIN) errors.push('Write the reason for the change.');
  return errors.length ? { ok: false, value: null, errors } : { ok: true, value: { value: body.value, reason, source: 'staff' }, errors: [] };
};

/** The query of GET /api/agent-calls as a Mongo filter (bad values are ignored), the count filter and a limit. */
export const parseCallQuery = (q = {}) => {
  const base = {};
  if (MARKETS.includes(q.market)) base.market = q.market;
  if (isObjectId(q.leadId)) base.leadId = String(q.leadId);
  const created = {};
  if (isDay(q.from)) created.$gte = istStart(q.from);
  if (isDay(q.to)) created.$lte = istEnd(q.to);
  if (Object.keys(created).length) base.createdAt = created;
  const filter = { ...base };
  if (CALL_STATUSES.includes(q.status)) filter.status = q.status;
  if (CALL_OUTCOMES.includes(q.outcome)) filter.outcome = q.outcome;
  else if (q.outcome === 'none') filter.outcome = null;
  if (CALL_DIRECTIONS.includes(q.direction)) filter.direction = q.direction;
  const before = q.before ? new Date(q.before) : null;
  if (before && !Number.isNaN(before.getTime())) filter.createdAt = { ...(filter.createdAt ?? {}), $lt: before };
  const n = Math.floor(Number(q.limit));
  const limit = Number.isFinite(n) && n >= 1 ? Math.min(n, CALL_LIMIT_MAX) : CALL_LIMIT_DEFAULT;
  return { filter, countFilter: base, limit };
};
