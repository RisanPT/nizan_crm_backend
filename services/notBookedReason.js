// The reason a lead did not book — the database side (rules: utils/notBookedReason.js).
//  • applyNotBookedReason: sets the reason on a lead document; an older one stays in the lead's auditLog. The caller saves.
//  • checkLostReason: the gate of the existing Lost flow. It accepts `reasonCode`, and only REQUIRES it when the agent setting
//    `requireNotBookedReason` is true (default false), so the existing Flutter CRM keeps working until it sends a code.
//  • setStaffReason / reasonReport: staff routes (PUT /api/agent-leads/:id/not-booked-reason, GET /api/agent-leads/not-booked-reasons).
import mongoose from 'mongoose';
import Lead from '../models/Lead.js';
import { rangeCondition } from '../utils/istDate.js';
import { MARKETS } from '../utils/agentSettings.js';
import { newReason, reasonCounts, reasonView, validateNotBooked } from '../utils/notBookedReason.js';
import { loadAgentSettings } from './agentSettings.js';

/** Sets lead.notBookedReason (the lead document is changed, not saved). The earlier reason is kept as an auditLog entry. */
export const applyNotBookedReason = (lead, value, source, capturedBy, byName = '') => {
  const old = lead.notBookedReason;
  const now = new Date();
  if (old?.code) lead.auditLog.push({ action: 'not_booked_reason_set', byName, note: `replaced "${old.code}"${old.text ? ` (${old.text})` : ''} from ${old.source || 'unknown'}`, at: now });
  lead.notBookedReason = newReason(value, source, capturedBy, now);
  lead.auditLog.push({ action: 'not_booked_reason_set', byName, note: `${value.code}${value.text ? `: ${value.text}` : ''} (${source})`, at: now });
};

/**
 * body: the request of the Lost dialog or the activity log ({ reasonCode?, reason?, remark? }).
 * Returns { ok: true, value: { code, text } | null } or { ok: false, errors }. The code is required only while `requireNotBookedReason` is true;
 * a code that is sent is always checked (an unknown one is refused whatever the setting).
 */
export const checkLostReason = async (body = {}) => {
  let required = false;
  try {
    required = (await loadAgentSettings()).settings.requireNotBookedReason === true;
  } catch {
    required = false; // never block the existing Lost flow because the agent settings could not be read
  }
  const text = String(body.reason ?? body.remark ?? '').trim();
  const r = validateNotBooked({ code: body.reasonCode, text }, { required });
  return r.ok ? { ok: true, value: r.value } : { ok: false, errors: r.errors };
};

const notFound = { ok: false, status: 404, errors: ['Lead not found.'] };

/** Staff set or change the reason (source `sales`). Returns { ok, lead } or { ok: false, status, errors }. */
export const setStaffReason = async (leadId, user, body) => {
  const check = validateNotBooked(body ?? {});
  if (!check.ok) return { ok: false, status: 400, errors: check.errors };
  if (!mongoose.isValidObjectId(leadId)) return notFound;
  const lead = await Lead.findById(leadId);
  if (!lead) return notFound;
  applyNotBookedReason(lead, check.value, 'sales', user._id, user.name ?? '');
  await lead.save();
  return {
    ok: true,
    lead: { id: String(lead._id), name: lead.name, status: lead.status, agentMarket: lead.agentMarket ?? '', notBookedReason: { ...reasonView(lead.notBookedReason), source: lead.notBookedReason.source, capturedAt: lead.notBookedReason.capturedAt } },
    code: check.value.code,
  };
};

/** query: { market, from, to } (from / to are Indian-time days on capturedAt). Returns { items: [{ code, count }] }. */
export const reasonReport = async (query = {}) => {
  const match = { 'notBookedReason.code': { $nin: ['', null] } };
  if (MARKETS.includes(query.market)) match.agentMarket = query.market;
  Object.assign(match, rangeCondition('notBookedReason.capturedAt', query.from, query.to));
  const groups = await Lead.aggregate([{ $match: match }, { $group: { _id: '$notBookedReason.code', n: { $sum: 1 } } }]);
  return { items: reasonCounts(groups) };
};
