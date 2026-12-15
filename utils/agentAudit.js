// The AI agents' audit trail: what an entry looks like and how it is read back. The database side is services/agentAudit.js.
// Entries are only ever added (nothing updates or deletes them); every settings change, stop, resume, alert action, bot login, bot call and
// bot-client change is written here.

export const ACTOR_TYPES = ['staff', 'bot', 'system'];
export const RESULTS = ['ok', 'refused', 'error'];

const text = (v, max) => String(v ?? '').trim().slice(0, max);

/** An entry as it is stored: known actor type and result only, texts cut to a sane length. */
export const cleanEntry = (e = {}) => ({
  actorType: ACTOR_TYPES.includes(e.actorType) ? e.actorType : 'system',
  actorId: text(e.actorId, 64),
  actorName: text(e.actorName, 120),
  action: text(e.action, 80) || 'unknown',
  targetType: text(e.targetType, 60),
  targetId: text(e.targetId, 64),
  summary: text(e.summary, 500),
  result: RESULTS.includes(e.result) ? e.result : 'ok',
  ip: text(e.ip, 64),
  details: e.details && typeof e.details === 'object' ? e.details : null,
});

export const AUDIT_LIMIT_DEFAULT = 100;
export const AUDIT_LIMIT_MAX = 500;

/** The query string of GET /api/agent-audit as a Mongo filter and a limit; a bad value is ignored rather than refused. */
export const parseAuditQuery = (q = {}) => {
  const filter = {};
  if (ACTOR_TYPES.includes(q.actorType)) filter.actorType = q.actorType;
  const action = text(q.action, 80);
  if (action) filter.action = action;
  const before = q.before ? new Date(q.before) : null;
  if (before && !Number.isNaN(before.getTime())) filter.at = { $lt: before };
  const n = Math.floor(Number(q.limit));
  const limit = Number.isFinite(n) && n >= 1 ? Math.min(n, AUDIT_LIMIT_MAX) : AUDIT_LIMIT_DEFAULT;
  return { filter, limit };
};

/** The shape the console reads (the contract's). */
export const toAuditView = (row) => ({
  id: String(row._id),
  at: row.at,
  actorType: row.actorType,
  actorId: row.actorId ?? '',
  actorName: row.actorName ?? '',
  action: row.action,
  targetType: row.targetType ?? '',
  targetId: row.targetId ?? '',
  summary: row.summary ?? '',
  result: row.result,
  ip: row.ip ?? '',
});

/** The actor fields for a signed-in staff member. */
export const staffActor = (user) => ({ actorType: 'staff', actorId: String(user?._id ?? ''), actorName: user?.name ?? '' });

/** The caller's address, whichever way the request carries it. */
export const ipOf = (req) => String(req?.ip ?? req?.socket?.remoteAddress ?? '');
