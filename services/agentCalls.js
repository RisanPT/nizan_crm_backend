// The AI calling agent's call records and the do-not-call list — the database side (rules: utils/agentCalls.js).
//  • createBotCall: records a call the calling service reports. Idempotent on providerCallId. INBOUND is always recorded; OUTBOUND is refused
//    while stopped, switched off, do-not-call, outside the calling hours or past the attempts (utils/agentCalls.js outboundRefusal).
//  • updateBotCall: the call's later facts (status, end, duration, summary, outcome, consent, language). Works while stopped (the call happened).
//  • An `opted_out` outcome puts the lead on the do-not-call list (setDoNotCall, source 'call').
//  • listCalls / getCall / leadCalls: for staff and the bot. Reads only.
// The CRM places no call, stores no audio and no transcript, and sends nothing to a customer.
import mongoose from 'mongoose';
import AgentCall from '../models/AgentCall.js';
import AgentContactPref from '../models/AgentContactPref.js';
import Lead from '../models/Lead.js';
import {
  CALL_OUTCOMES,
  CALL_STATUSES,
  CONNECTED_STATUSES,
  LEAD_CALLS_LIMIT,
  attemptsOf,
  outboundRefusal,
  parseCallQuery,
  statusMoveAllowed,
  toCallView,
  toPrefView,
  validateCallInput,
  validateCallPatch,
} from '../utils/agentCalls.js';
import { loadAgentSettings } from './agentSettings.js';

const callNotFound = { ok: false, status: 404, errors: ['Call not found.'] };
const leadNotFound = { ok: false, status: 404, errors: ['Lead not found.'] };
const LEAD_FIELDS = 'name status';

/** Outbound calls to the lead since its last connected call (either direction). A connected call resets the count. */
export const outboundAttemptsUsed = async (leadId) => {
  const last = await AgentCall.findOne({ leadId, status: { $in: CONNECTED_STATUSES } }).sort({ createdAt: -1, _id: -1 }).select('createdAt').lean();
  return AgentCall.countDocuments({ leadId, direction: 'outbound', ...(last ? { createdAt: { $gt: last.createdAt } } : {}) });
};

export const prefOf = async (leadId) => toPrefView(leadId, await AgentContactPref.findOne({ leadId }).lean());

/**
 * Puts a lead on (value true) or takes it off (false) the do-not-call list. Returns { ok, pref, changed }. Taking a lead OFF is a staff
 * decision (the route checks the role); a bot can only put a lead on. Every change is kept in the row's history.
 */
export const setDoNotCall = async (leadId, { value, source, reason = '', by = '', byName = '' }, now = new Date()) => {
  const current = await AgentContactPref.findOne({ leadId }).lean();
  if ((current?.doNotCall === true) === value) return { ok: true, pref: toPrefView(leadId, current), changed: false };
  const row = await AgentContactPref.findOneAndUpdate(
    { leadId },
    {
      $set: { doNotCall: value, doNotCallAt: value ? now : null, source, reason, updatedByName: byName },
      $push: { history: { at: now, value, source, by, byName, reason } },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  ).lean();
  return { ok: true, pref: toPrefView(leadId, row), changed: true };
};

/**
 * body: POST /api/bot/calls. client: the bot client. Returns
 *   { ok: true, call, created, pref?, details }        (created false = the same providerCallId again: the stored call, nothing new)
 *   { ok: false, status, code?, errors, refused? }
 */
export const createBotCall = async (body, client, { now = new Date() } = {}) => {
  const check = validateCallInput(body);
  if (!check.ok) return { ok: false, status: 400, errors: check.errors };
  const input = check.value;

  const lead = await Lead.findById(input.leadId).select('agentMarket').lean();
  if (!lead) return leadNotFound;

  // Idempotent: the same provider call id again answers the stored call (even if the switch was turned off since).
  const existing = await AgentCall.findOne({ providerCallId: input.providerCallId }).populate('leadId', LEAD_FIELDS).lean();
  if (existing) {
    if (String(existing.leadId?._id ?? existing.leadId) !== input.leadId) {
      return { ok: false, status: 409, code: 'PROVIDER_ID_IN_USE', errors: ['This providerCallId is already recorded for another lead.'] };
    }
    return { ok: true, call: toCallView(existing), created: false, details: { repeat: true } };
  }

  const market = lead.agentMarket || '';
  const { settings } = await loadAgentSettings();
  const stopped = settings?.stopped?.sales === true;
  const pref = await prefOf(lead._id);
  let attemptNo = null;
  if (input.direction === 'outbound') {
    const used = await outboundAttemptsUsed(lead._id);
    const refusal = outboundRefusal({ settings, market, doNotCall: pref.doNotCall, attemptsUsed: used, now });
    if (refusal) return { ok: false, status: refusal.status, code: refusal.code, errors: [refusal.message], refused: true, market };
    attemptNo = used + 1;
  }

  const by = `AI agent (${client.name})`;
  let row;
  try {
    row = await AgentCall.create({
      ...input,
      leadId: lead._id,
      market,
      attemptNo,
      createdBy: { type: 'bot', id: String(client._id ?? ''), name: client.name ?? '' },
      updatedByName: by,
    });
  } catch (err) {
    // Two posts of the same provider call id at the same moment: the unique index lets one through; the other reads it back.
    if (err?.code === 11000) {
      const again = await AgentCall.findOne({ providerCallId: input.providerCallId }).populate('leadId', LEAD_FIELDS).lean();
      if (again && String(again.leadId?._id ?? again.leadId) === input.leadId) return { ok: true, call: toCallView(again), created: false, details: { repeat: true } };
      return { ok: false, status: 409, code: 'PROVIDER_ID_IN_USE', errors: ['This providerCallId is already recorded for another lead.'] };
    }
    throw err;
  }
  let dnc = null;
  if (input.outcome === 'opted_out') dnc = await setDoNotCall(lead._id, { value: true, source: 'call', reason: 'Opted out on a call', by: `bot:${client.name}`, byName: by }, now);
  const saved = await AgentCall.findById(row._id).populate('leadId', LEAD_FIELDS).lean();
  return {
    ok: true,
    call: toCallView(saved),
    created: true,
    details: { stopped, market, doNotCallSet: dnc?.changed === true, inboundWhileDisabled: input.direction === 'inbound' && settings?.callsEnabled?.[market] !== true },
  };
};

/** PATCH /api/bot/calls/:id. Returns { ok, call, details } or { ok: false, status, code?, errors }. */
export const updateBotCall = async (id, body, client, { now = new Date() } = {}) => {
  if (!mongoose.isValidObjectId(id)) return callNotFound;
  const check = validateCallPatch(body);
  if (!check.ok) return { ok: false, status: 400, errors: check.errors };
  const current = await AgentCall.findById(id).lean();
  if (!current) return callNotFound;
  const change = check.value;
  if (change.status && !statusMoveAllowed(current.status, change.status)) {
    return { ok: false, status: 409, code: 'INVALID_STATUS_CHANGE', errors: [`A call cannot move from ${current.status} to ${change.status}.`] };
  }
  if (change.endedAt && current.startedAt && change.endedAt < current.startedAt) return { ok: false, status: 400, errors: ['"endedAt" is before the call started.'] };
  const by = `AI agent (${client.name})`;
  // Conditional on the status read above, so two updates at once cannot both move it.
  const row = await AgentCall.findOneAndUpdate({ _id: id, status: current.status }, { $set: { ...change, updatedByName: by } }, { new: true }).populate('leadId', LEAD_FIELDS).lean();
  if (!row) return { ok: false, status: 409, code: 'INVALID_STATUS_CHANGE', errors: ['The call changed at the same moment; read it again.'] };
  let dnc = null;
  if (change.outcome === 'opted_out') dnc = await setDoNotCall(row.leadId?._id ?? row.leadId, { value: true, source: 'call', reason: 'Opted out on a call', by: `bot:${client.name}`, byName: by }, now);
  const { settings } = await loadAgentSettings();
  return { ok: true, call: toCallView(row), details: { fields: Object.keys(change), stopped: settings?.stopped?.sales === true, doNotCallSet: dnc?.changed === true } };
};

/** The lead's calls, its do-not-call state and its attempts: for the bot (GET /api/bot/leads/:id/calls) and staff. */
export const leadCalls = async (leadId) => {
  if (!mongoose.isValidObjectId(leadId)) return leadNotFound;
  const lead = await Lead.findById(leadId).select('agentMarket').lean();
  if (!lead) return leadNotFound;
  const [{ settings }, rows, used, pref] = await Promise.all([
    loadAgentSettings(),
    AgentCall.find({ leadId }).populate('leadId', LEAD_FIELDS).sort({ createdAt: -1, _id: -1 }).limit(LEAD_CALLS_LIMIT).lean(),
    outboundAttemptsUsed(lead._id),
    prefOf(lead._id),
  ]);
  return { ok: true, leadId: String(lead._id), pref, attempts: attemptsOf(settings, lead.agentMarket || '', used), items: rows.map(toCallView) };
};

/** query: { market, status, outcome, direction, from, to, leadId, limit, before }. Newest first; counts follow market, dates and lead only. */
export const listCalls = async (query = {}) => {
  const { filter, countFilter, limit } = parseCallQuery(query);
  const match = { ...countFilter, ...(countFilter.leadId ? { leadId: new mongoose.Types.ObjectId(countFilter.leadId) } : {}) };
  const [rows, byStatusRows, byOutcomeRows] = await Promise.all([
    AgentCall.find(filter).populate('leadId', LEAD_FIELDS).sort({ createdAt: -1, _id: -1 }).limit(limit).lean(),
    AgentCall.aggregate([{ $match: match }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    AgentCall.aggregate([{ $match: match }, { $group: { _id: '$outcome', n: { $sum: 1 } } }]),
  ]);
  const byStatus = Object.fromEntries(CALL_STATUSES.map((s) => [s, 0]));
  for (const r of byStatusRows) if (r._id in byStatus) byStatus[r._id] = r.n;
  const byOutcome = Object.fromEntries([...CALL_OUTCOMES, 'none'].map((s) => [s, 0]));
  for (const r of byOutcomeRows) byOutcome[r._id ?? 'none'] = (byOutcome[r._id ?? 'none'] ?? 0) + r.n;
  const leadIds = [...new Set(rows.map((r) => String(r.leadId?._id ?? r.leadId)))];
  const dnc = new Set((await AgentContactPref.find({ leadId: { $in: leadIds }, doNotCall: true }).select('leadId').lean()).map((p) => String(p.leadId)));
  return { items: rows.map((r) => ({ ...toCallView(r), doNotCall: dnc.has(String(r.leadId?._id ?? r.leadId)) })), counts: { byStatus, byOutcome } };
};

/** One call for staff: { call, contactPref, attempts }. */
export const getCall = async (id) => {
  if (!mongoose.isValidObjectId(id)) return callNotFound;
  const row = await AgentCall.findById(id).populate('leadId', LEAD_FIELDS).lean();
  if (!row) return callNotFound;
  const leadId = row.leadId?._id ?? row.leadId;
  const lead = await Lead.findById(leadId).select('agentMarket').lean();
  const [{ settings }, used, pref] = await Promise.all([loadAgentSettings(), outboundAttemptsUsed(leadId), prefOf(leadId)]);
  return { ok: true, call: toCallView(row), contactPref: pref, attempts: attemptsOf(settings, lead?.agentMarket || '', used) };
};

/** A do-not-call change on a lead that must exist. */
export const changeDoNotCall = async (leadId, change, now = new Date()) => {
  if (!mongoose.isValidObjectId(leadId)) return leadNotFound;
  const lead = await Lead.findById(leadId).select('_id').lean();
  if (!lead) return leadNotFound;
  return setDoNotCall(lead._id, change, now);
};
