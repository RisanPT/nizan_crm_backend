// The calling agent's bot routes (mounted in routes/botRoutes.js): call records and do-not-call. Every call is written to the audit log,
// refusals too. The audit summary never holds the call summary or a phone number. The CRM places no call.
import { changeDoNotCall, createBotCall, leadCalls, updateBotCall } from '../services/agentCalls.js';
import { recordAudit } from '../services/agentAudit.js';
import { ipOf } from '../utils/agentAudit.js';
import { callAuditLine, validateDncInput } from '../utils/agentCalls.js';
import { botActor } from '../middleware/botAuthMiddleware.js';

const refuse = (res, r) => res.status(r.status ?? 400).json({ message: r.errors.join(' '), errors: r.errors, ...(r.code ? { code: r.code } : {}) });

const createSummary = (r) => {
  if (!r.ok) return `Refused: ${r.errors.join(' ')}`;
  const d = r.details ?? {};
  const parts = [`${r.created ? 'Recorded' : 'Repeat of'} ${callAuditLine(r.call)}`];
  if (r.created && r.call.attemptNo) parts.push(`attempt ${r.call.attemptNo}`);
  if (r.created && d.stopped) parts.push('while the sales agent was stopped');
  if (r.created && d.inboundWhileDisabled) parts.push('calls are switched off for this market (inbound is always recorded)');
  if (d.doNotCallSet) parts.push('lead put on do-not-call');
  return parts.join('; ');
};

// @route POST /api/bot/calls (scope calls:write)
//   body { leadId, direction, provider, providerCallId, status?, startedAt?, endedAt?, durationSec?, language?, recordingConsent?, summary?,
//          outcome?, transcriptRef? }
//   201 { call, created: true } | 200 { call, created: false } (the same providerCallId again)
//   outbound only: 423 AGENT_STOPPED | 409 CALLS_DISABLED | DO_NOT_CALL | OUTSIDE_CALLING_HOURS | MAX_ATTEMPTS; 409 PROVIDER_ID_IN_USE; 400; 404
//   An INBOUND call is always recorded.
export const postCall = async (req, res) => {
  const r = await createBotCall(req.body ?? {}, req.botClient);
  await recordAudit({
    ...botActor(req.botClient),
    action: 'bot.calls.create',
    targetType: r.ok ? 'call' : 'lead',
    targetId: r.ok ? r.call.id : String(req.body?.leadId ?? ''),
    summary: createSummary(r),
    result: r.ok ? 'ok' : 'refused',
    ip: ipOf(req),
    details: r.ok
      ? { providerCallId: r.call.providerCallId, direction: r.call.direction, market: r.call.market, ...(r.details ?? {}) }
      : r.code
        ? { code: r.code, direction: String(req.body?.direction ?? '') }
        : null,
  });
  return r.ok ? res.status(r.created ? 201 : 200).json({ call: r.call, created: r.created }) : refuse(res, r);
};

// @route PATCH /api/bot/calls/:id (scope calls:write) — body any of { status, endedAt, durationSec, summary, outcome, recordingConsent, language,
//   transcriptRef } -> { call }. Works while stopped (the call already happened). 409 INVALID_STATUS_CHANGE; 400; 404.
export const patchCall = async (req, res) => {
  const r = await updateBotCall(req.params.id, req.body ?? {}, req.botClient);
  await recordAudit({
    ...botActor(req.botClient),
    action: 'bot.calls.update',
    targetType: 'call',
    targetId: String(req.params.id ?? ''),
    summary: r.ok
      ? `Updated (${r.details.fields.join(', ')}) ${callAuditLine(r.call)}${r.details.stopped ? '; while the sales agent was stopped' : ''}${r.details.doNotCallSet ? '; lead put on do-not-call' : ''}`
      : `Refused: ${r.errors.join(' ')}`,
    result: r.ok ? 'ok' : 'refused',
    ip: ipOf(req),
    details: r.ok ? { fields: r.details.fields } : r.code ? { code: r.code } : null,
  });
  return r.ok ? res.json({ call: r.call }) : refuse(res, r);
};

// @route GET /api/bot/leads/:id/calls (scope calls:read; 423 while stopped) — { leadId, doNotCall, attempts: { used, max, remaining }, items }
export const getLeadCalls = async (req, res) => {
  const r = await leadCalls(req.params.id);
  await recordAudit({
    ...botActor(req.botClient),
    action: 'bot.calls.read',
    targetType: 'lead',
    targetId: String(req.params.id ?? ''),
    summary: r.ok ? `Read the calls (${r.items.length}, do-not-call ${r.pref.doNotCall ? 'yes' : 'no'}, attempts ${r.attempts.used}/${r.attempts.max ?? '-'})` : `Refused: ${r.errors.join(' ')}`,
    result: r.ok ? 'ok' : 'refused',
    ip: ipOf(req),
  });
  return r.ok ? res.json({ leadId: r.leadId, doNotCall: r.pref.doNotCall, attempts: r.attempts, items: r.items }) : refuse(res, r);
};

// @route POST /api/bot/leads/:id/do-not-call (scope calls:write) — body { reason?, source?: 'call'|'chat' } -> { pref, changed }.
// The bot can only PUT a lead on the list (the customer said "don't call me"); works while stopped. Only staff take a lead off.
export const postDoNotCall = async (req, res) => {
  const check = validateDncInput(req.body ?? {}, 'bot');
  const r = check.ok
    ? await changeDoNotCall(req.params.id, { ...check.value, by: `bot:${req.botClient.name}`, byName: `AI agent (${req.botClient.name})` })
    : { ok: false, status: 400, errors: check.errors };
  await recordAudit({
    ...botActor(req.botClient),
    action: 'bot.calls.do_not_call',
    targetType: 'lead',
    targetId: String(req.params.id ?? ''),
    summary: r.ok ? `${r.changed ? 'Put the lead on' : 'The lead was already on'} the do-not-call list (source ${r.pref.source})` : `Refused: ${r.errors.join(' ')}`,
    result: r.ok ? 'ok' : 'refused',
    ip: ipOf(req),
  });
  return r.ok ? res.json({ pref: r.pref, changed: r.changed }) : refuse(res, r);
};
