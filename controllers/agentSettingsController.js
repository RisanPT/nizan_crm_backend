import { listAgentSettingsChanges, listAssignableUsers, loadAgentSettings, readinessOf, saveAgentSettings, setStopped } from '../services/agentSettings.js';
import { recordAudit } from '../services/agentAudit.js';
import { ipOf, staffActor } from '../utils/agentAudit.js';

const refuse = (res, r) => res.status(r.status ?? 400).json({ message: r.errors.join(' '), errors: r.errors });

// Every settings change, stop and resume goes in the audit log (services/agentAudit.js), refused ones too.
const audit = (req, action, r, reason) =>
  recordAudit({
    ...staffActor(req.user),
    action,
    targetType: 'agent_settings',
    targetId: 'main',
    summary: r.ok
      ? `${r.changes.length ? r.changes.map((c) => `${c.field} ${c.from} -> ${c.to}`).join('; ') : 'No change'} (reason: ${String(reason ?? '').trim()})`
      : `Refused: ${r.errors.join(' ')}`,
    result: r.ok ? 'ok' : 'refused',
    ip: ipOf(req),
    details: r.ok ? { changes: r.changes, reason: String(reason ?? '').trim() } : null,
  });

// @route GET /api/agent-settings — any signed-in staff may read the settings.
export const getSettings = async (req, res) => {
  const r = await loadAgentSettings();
  res.json({ ...r, readiness: readinessOf(r.settings) });
};

// @route GET /api/agent-settings/assignable-users (admin, manager, sales manager, regional manager; others 403) — { items: [{ id, name, role }] }: the staff a duty may be given to.
export const getAssignableUsers = async (req, res) => {
  res.json(await listAssignableUsers());
};

// @route GET /api/agent-settings/history?limit=100 — who changed what, from, to, why.
export const getHistory = async (req, res) => {
  res.json(await listAgentSettingsChanges(req.query.limit));
};

// @route PUT /api/agent-settings (admin) — body { changes: { bookingWindowDays: { bangalore: 117 } }, reason: '...' }
export const updateSettings = async (req, res) => {
  const r = await saveAgentSettings(req.body?.changes, req.user, req.body?.reason);
  await audit(req, 'settings.update', r, req.body?.reason);
  return r.ok ? res.json(r) : refuse(res, r);
};

// @route POST /api/agent-settings/stop (admin) — body { functions: 'all' | ['sales'] | ['marketing'], reason: '...' }
export const stopAgents = async (req, res) => {
  const r = await setStopped(req.body?.functions, true, req.user, req.body?.reason);
  await audit(req, 'settings.stop', r, req.body?.reason);
  return r.ok ? res.json(r) : refuse(res, r);
};

// @route POST /api/agent-settings/resume (admin) — same body as stop.
export const resumeAgents = async (req, res) => {
  const r = await setStopped(req.body?.functions, false, req.user, req.body?.reason);
  await audit(req, 'settings.resume', r, req.body?.reason);
  return r.ok ? res.json(r) : refuse(res, r);
};
