// The calling agent's calls, for staff (mounted at /api/agent-calls). Reads are audited too (call summaries are about customers).
import { changeDoNotCall, getCall, leadCalls, listCalls } from '../services/agentCalls.js';
import { DNC_REVERT_ROLES, validateDncInput } from '../utils/agentCalls.js';
import { roleAllowed } from '../utils/agentAccess.js';
import { auditStaff, refuse } from './agentStaffHelpers.js';

// @route GET /api/agent-calls?market=&status=&outcome=&direction=&from=&to=&leadId=&limit=&before= — { items, counts: { byStatus, byOutcome } }
export const getCalls = async (req, res) => {
  const r = await listCalls(req.query);
  await auditStaff(req, {
    action: 'call.list',
    targetType: 'call',
    targetId: '',
    r: { ok: true },
    okSummary: `Listed ${r.items.length} calls${req.query.market ? ` (${String(req.query.market).slice(0, 20)})` : ''}`,
  });
  res.json(r);
};

// @route GET /api/agent-calls/:id — { call, contactPref, attempts }
export const getOneCall = async (req, res) => {
  const r = await getCall(req.params.id);
  await auditStaff(req, { action: 'call.read', targetType: 'call', targetId: req.params.id, r, okSummary: r.ok ? `Read the ${r.call.direction} call ${r.call.providerCallId} (lead ${r.call.leadId})` : '' });
  return r.ok ? res.json({ call: r.call, contactPref: r.contactPref, attempts: r.attempts }) : refuse(res, r);
};

// @route GET /api/agent-calls/leads/:id — { leadId, contactPref, attempts, items }
export const getLeadCallsStaff = async (req, res) => {
  const r = await leadCalls(req.params.id);
  await auditStaff(req, { action: 'call.read', targetType: 'lead', targetId: req.params.id, r, okSummary: r.ok ? `Read the calls of lead ${r.leadId} (${r.items.length})` : '' });
  return r.ok ? res.json({ leadId: r.leadId, contactPref: r.pref, attempts: r.attempts, items: r.items }) : refuse(res, r);
};

// @route POST /api/agent-calls/leads/:id/do-not-call — body { value: true|false, reason } -> { pref, changed }.
// Putting a lead ON the list: any handover role. Taking it OFF: admin or manager only (403 otherwise).
export const postStaffDoNotCall = async (req, res) => {
  const check = validateDncInput(req.body ?? {}, 'staff');
  let r;
  if (!check.ok) r = { ok: false, status: 400, errors: check.errors };
  else if (check.value.value === false && !roleAllowed(req.user, DNC_REVERT_ROLES)) r = { ok: false, status: 403, errors: ['Only an admin or a manager can take a lead off the do-not-call list.'] };
  else r = await changeDoNotCall(req.params.id, { ...check.value, by: `staff:${req.user?._id ?? ''}`, byName: req.user?.name ?? '' });
  let okSummary = '';
  if (r.ok) {
    const what = !r.changed ? 'No change to' : r.pref.doNotCall ? 'Put the lead on' : 'Took the lead off';
    okSummary = `${what} the do-not-call list (reason: ${check.value.reason})`;
  }
  await auditStaff(req, { action: 'call.do_not_call', targetType: 'lead', targetId: req.params.id, r, okSummary });
  return r.ok ? res.json({ pref: r.pref, changed: r.changed }) : refuse(res, r);
};
