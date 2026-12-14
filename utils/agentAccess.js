// Which staff roles see the agents' alerts, audit log, handovers, conversations and drafts. Settings changes stay admin-only
// (routes/agentSettingsRoutes.js). Marketing roles have NO access to handovers, conversations or drafts (customer messages are personal data).
export const ALERT_ROLES = ['admin', 'manager', 'sales_manager', 'regional_manager'];
export const AUDIT_ROLES = ['admin', 'manager'];
// Handovers, conversations, drafts: the managers and the sales roles.
export const MANAGER_ROLES = ['admin', 'manager', 'sales_manager', 'regional_manager'];
export const SALES_ROLES = ['sales', 'sales_executive'];
export const HANDOVER_ROLES = [...MANAGER_ROLES, ...SALES_ROLES];
// Who may decide a refund request (besides a holder of the refund_approver duty).
export const REFUND_ROLES = ['admin', 'manager'];

export const DUTIES = ['payment_alert_owner', 'payment_alert_backup', 'refund_approver'];

export const roleAllowed = (user, roles) => roles.includes(String(user?.role ?? '').trim().toLowerCase());

/** The duties this user holds: their id is in the duty's list in the agent settings (a duty is an assignment, not a login role). */
export const dutiesOf = (user, settings) => {
  const id = String(user?._id ?? user?.id ?? '');
  if (!id) return [];
  return DUTIES.filter((d) => (settings?.alertDuties?.[d] ?? []).map(String).includes(id));
};

/** Alert routes: an alert role, or any duty. */
export const mayUseAlerts = (user, settings) => roleAllowed(user, ALERT_ROLES) || dutiesOf(user, settings).length > 0;

/** Refund decisions: the refund_approver duty, a manager or an admin. */
export const mayDecideRefund = (user, settings) => roleAllowed(user, REFUND_ROLES) || dutiesOf(user, settings).includes('refund_approver');
