import { acknowledgeAlert, decideRefund, getAlert, listAlerts, resolveAlert } from '../services/agentAlerts.js';
import { loadAgentSettings } from '../services/agentSettings.js';
import { mayDecideRefund } from '../utils/agentAccess.js';
import { recordAudit } from '../services/agentAudit.js';
import { ipOf, staffActor } from '../utils/agentAudit.js';

const refuse = (res, r) => res.status(r.status ?? 400).json({ message: r.errors.join(' '), errors: r.errors });

const audit = (req, action, r, okSummary) =>
  recordAudit({
    ...staffActor(req.user),
    action,
    targetType: 'agent_alert',
    targetId: String(req.params.id ?? ''),
    summary: r.ok ? okSummary : `Refused: ${r.errors.join(' ')}`,
    result: r.ok ? 'ok' : 'refused',
    ip: ipOf(req),
  });

// @route GET /api/agent-alerts?status=&kind=&limit= — { items, counts: { open, acknowledged, resolved } }, newest first, urgent first within open.
export const getAlerts = async (req, res) => {
  res.json(await listAlerts(req.query));
};

// @route GET /api/agent-alerts/:id — one alert with its timeline.
export const getOneAlert = async (req, res) => {
  const r = await getAlert(req.params.id);
  return r.ok ? res.json(r.alert) : refuse(res, r);
};

// @route POST /api/agent-alerts/:id/acknowledge — body { note? }
export const acknowledge = async (req, res) => {
  const r = await acknowledgeAlert(req.params.id, req.user, req.body?.note);
  await audit(req, 'alert.acknowledge', r, `Acknowledged alert "${r.alert?.title ?? ''}"`);
  return r.ok ? res.json(r.alert) : refuse(res, r);
};

// @route POST /api/agent-alerts/:id/resolve — body { note, resolution }. Records the note only: it never moves money or touches a booking.
export const resolve = async (req, res) => {
  const r = await resolveAlert(req.params.id, req.user, req.body);
  await audit(req, 'alert.resolve', r, `Resolved alert "${r.alert?.title ?? ''}" as ${r.resolution}`);
  if (r.ok && r.resolution === 'refund_requested') await audit(req, 'alert.refund_request', r, `Requested a refund on alert "${r.alert?.title ?? ''}" (no money moves)`);
  return r.ok ? res.json(r.alert) : refuse(res, r);
};

const refundDecision = (decision, action, word) => async (req, res) => {
  const { settings } = await loadAgentSettings();
  const r = mayDecideRefund(req.user, settings)
    ? await decideRefund(req.params.id, req.user, decision, req.body?.note)
    : { ok: false, status: 403, errors: ['Only a refund approver, a manager or an admin can decide a refund request.'] };
  await audit(req, action, r, `${word} the refund request on alert "${r.alert?.title ?? ''}" (decision only, no money moves)`);
  return r.ok ? res.json(r.alert) : refuse(res, r);
};

// @route POST /api/agent-alerts/:id/refund/approve — body { note }. Records the decision only; the requester cannot approve their own request.
export const approveRefund = refundDecision('approved', 'alert.refund_approve', 'Approved');

// @route POST /api/agent-alerts/:id/refund/reject — body { note }. Records the decision only.
export const rejectRefund = refundDecision('rejected', 'alert.refund_reject', 'Rejected');
