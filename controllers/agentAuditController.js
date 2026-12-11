import { listAudit } from '../services/agentAudit.js';

// @route GET /api/agent-audit?limit=&actorType=&action=&before= (admin, manager) — { items: [...] }, newest first. Read-only: there is no
// route that changes or removes an entry.
export const getAudit = async (req, res) => {
  res.json(await listAudit(req.query));
};
