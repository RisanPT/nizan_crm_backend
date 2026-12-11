// Payment-alert duties and escalation: who receives a payment alert, and when an unanswered one moves on. PURE (no database, no clock: `now`
// is passed in), so it is tested with fake clocks. The database side and the job entry are services/agentAlertEscalation.js. Nothing starts a
// scheduler automatically.

export const ESCALATING_KIND = 'payment_conflict';

/** Is the escalation setting a usable number of minutes (whole, 2 to 240)? null = not set: nothing escalates. */
export const minutesUsable = (m) => Number.isInteger(m) && m >= 2 && m <= 240;

/**
 * Does this alert escalate now? An open (not acknowledged) payment_conflict alert that was never escalated, older than `minutes`.
 * alert: { kind, status, createdAt, escalatedAt }; now: Date or ms.
 */
export const dueForEscalation = (alert, { now, minutes }) => {
  if (!minutesUsable(minutes)) return false;
  if (alert?.kind !== ESCALATING_KIND || alert.status !== 'open' || alert.escalatedAt) return false;
  const waited = new Date(now).getTime() - new Date(alert.createdAt).getTime();
  return Number.isFinite(waited) && waited >= minutes * 60_000;
};

/** Minutes until it escalates (0 or less = due), or null when it never will (not set, not open, already escalated, another kind). */
export const minutesToEscalation = (alert, { now, minutes }) => {
  if (!minutesUsable(minutes) || alert?.kind !== ESCALATING_KIND || alert.status !== 'open' || alert.escalatedAt) return null;
  return Math.ceil((new Date(alert.createdAt).getTime() + minutes * 60_000 - new Date(now).getTime()) / 60_000);
};

/**
 * Who receives a NEW payment alert: the person in charge, else every admin ("until assigned, the admin handles those alerts").
 * duties: settings.alertDuties; adminIds: ids of active admins. Returns { ids, via: 'owner' | 'admin' }.
 */
export const paymentAlertRecipients = ({ duties, adminIds }) => {
  const owners = (duties?.payment_alert_owner ?? []).map(String);
  return owners.length ? { ids: owners, via: 'owner' } : { ids: (adminIds ?? []).map(String), via: 'admin' };
};

/**
 * Who an escalated alert goes to:
 *   a backup is named                         -> the backup
 *   a person in charge but no backup          -> the managers (manager, sales_manager, regional_manager); the admins if there are none
 *   no duty holder at all                     -> the admins (they were the ones handling it; the managers never heard of it)
 * Returns { ids, via: 'backup' | 'managers' | 'admins' }.
 */
export const escalationRecipients = ({ duties, managerIds, adminIds }) => {
  const backup = (duties?.payment_alert_backup ?? []).map(String);
  if (backup.length) return { ids: backup, via: 'backup' };
  const owners = (duties?.payment_alert_owner ?? []).map(String);
  const managers = (managerIds ?? []).map(String);
  if (owners.length && managers.length) return { ids: managers, via: 'managers' };
  return { ids: (adminIds ?? []).map(String), via: 'admins' };
};
