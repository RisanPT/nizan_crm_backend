// Which staff roles see the agents' alerts and audit log. Settings changes stay admin-only (routes/agentSettingsRoutes.js).
export const ALERT_ROLES = ['admin', 'manager', 'sales_manager', 'regional_manager'];
export const AUDIT_ROLES = ['admin', 'manager'];

export const roleAllowed = (user, roles) => roles.includes(String(user?.role ?? '').trim().toLowerCase());
