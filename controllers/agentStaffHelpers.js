// Shared by the staff controllers of the agent routes (handovers, conversations, drafts, not-booked reasons).
import { recordAudit } from '../services/agentAudit.js';
import { ipOf, staffActor } from '../utils/agentAudit.js';

export const refuse = (res, r) => res.status(r.status ?? 400).json({ message: r.errors.join(' '), errors: r.errors });

/** Writes the audit entry of a staff action; a refusal is written too (result 'refused'). The summary never holds a customer's message text. */
export const auditStaff = (req, { action, targetType, targetId, r, okSummary }) =>
  recordAudit({
    ...staffActor(req.user),
    action,
    targetType,
    targetId: String(targetId ?? ''),
    summary: r.ok ? okSummary : `Refused: ${r.errors.join(' ')}`,
    result: r.ok ? 'ok' : 'refused',
    ip: ipOf(req),
  });
