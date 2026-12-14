// Who may use the agent alert routes: an alert role (admin, manager, sales manager, regional manager) OR a holder of an alert duty
// (payment_alert_owner, payment_alert_backup, refund_approver; a duty is an assignment in the agent settings, not a login role).
import { loadAgentSettings } from '../services/agentSettings.js';
import { ALERT_ROLES, mayUseAlerts, roleAllowed } from '../utils/agentAccess.js';

export const alertAccess = async (req, res, next) => {
  if (roleAllowed(req.user, ALERT_ROLES)) return next();
  const { settings } = await loadAgentSettings();
  if (mayUseAlerts(req.user, settings)) return next();
  return res.status(403).json({ message: 'Not authorized for this role.' });
};
