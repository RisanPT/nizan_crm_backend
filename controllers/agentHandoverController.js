import { assignHandover, getHandover, listHandovers, resolveHandover, returnToAi, takeOverHandover } from '../services/agentHandovers.js';
import { auditStaff, refuse } from './agentStaffHelpers.js';

const act = (action, run, okSummary) => async (req, res) => {
  const r = await run(req);
  await auditStaff(req, { action, targetType: 'handover', targetId: req.params.id, r, okSummary: r.ok ? okSummary(r.handover) : '' });
  return r.ok ? res.json(r.handover) : refuse(res, r);
};

// @route GET /api/agent-handovers?status=&reason=&market=&assignedTo=&limit=&before= — { items, counts: { byStatus, byReason } }
export const getHandovers = async (req, res) => {
  res.json(await listHandovers(req.query, req.user));
};

// @route GET /api/agent-handovers/:id
export const getOneHandover = async (req, res) => {
  const r = await getHandover(req.params.id);
  return r.ok ? res.json(r.handover) : refuse(res, r);
};

// @route POST /api/agent-handovers/:id/assign (managers) — body { userId, note? }
export const assign = act('handover.assign', (req) => assignHandover(req.params.id, req.user, req.body ?? {}), (h) => `Assigned the ${h.reason} handover to ${h.assignedToName}`);

// @route POST /api/agent-handovers/:id/take-over — body { note? }
export const takeOver = act('handover.take_over', (req) => takeOverHandover(req.params.id, req.user, req.body?.note), (h) => `Took over the ${h.reason} handover`);

// @route POST /api/agent-handovers/:id/return-to-ai — body { note } (the assignee or a manager)
export const returnToAiAction = act('handover.return_to_ai', (req) => returnToAi(req.params.id, req.user, req.body?.note), (h) => `Returned the ${h.reason} handover to the AI`);

// @route POST /api/agent-handovers/:id/resolve — body { note, outcome? } (the assignee or a manager)
export const resolve = act('handover.resolve', (req) => resolveHandover(req.params.id, req.user, req.body ?? {}), (h) => `Resolved the ${h.reason} handover${h.outcome ? ` (${h.outcome})` : ''}`);
