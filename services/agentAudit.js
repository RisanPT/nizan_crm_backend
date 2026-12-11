// The AI agents' audit trail — the database side (the rules: utils/agentAudit.js).
//  • recordAudit: adds one entry. It never throws: a failure to write the trail is logged and must not undo the action that was just done
//    (the callers are settings saves, alert actions and bot calls that have already happened).
//  • listAudit: newest first, filtered by actor type, action and a "before" time.
import AgentAuditLog from '../models/AgentAuditLog.js';
import { cleanEntry, parseAuditQuery, toAuditView } from '../utils/agentAudit.js';

/** entry: { actorType, actorId, actorName, action, targetType, targetId, summary, result, ip, details }. Returns the saved row, or null. */
export const recordAudit = async (entry) => {
  try {
    return await AgentAuditLog.create(cleanEntry(entry));
  } catch (err) {
    console.error('[agent-audit] could not record an entry:', err?.message || err);
    return null;
  }
};

export const listAudit = async (query) => {
  const { filter, limit } = parseAuditQuery(query);
  const rows = await AgentAuditLog.find(filter).sort({ at: -1, _id: -1 }).limit(limit).lean();
  return { items: rows.map(toAuditView) };
};
