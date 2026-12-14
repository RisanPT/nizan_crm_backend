import { reasonReport, setStaffReason } from '../services/notBookedReason.js';
import { auditStaff, refuse } from './agentStaffHelpers.js';

// @route PUT /api/agent-leads/:id/not-booked-reason — body { code, text? } -> { lead }. The earlier reason stays in the lead's audit trail.
export const putNotBookedReason = async (req, res) => {
  const r = await setStaffReason(req.params.id, req.user, req.body);
  await auditStaff(req, { action: 'lead.not_booked_reason', targetType: 'lead', targetId: req.params.id, r, okSummary: `Set the reason for not booking to "${r.code ?? ''}"` });
  return r.ok ? res.json({ lead: r.lead }) : refuse(res, r);
};

// @route GET /api/agent-leads/not-booked-reasons?market=&from=&to= (managers) -> { items: [{ code, count }] }
export const getReasonReport = async (req, res) => {
  res.json(await reasonReport(req.query));
};
