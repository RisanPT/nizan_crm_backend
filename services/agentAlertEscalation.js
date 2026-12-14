// Alert escalation — the database side (the rules, tested with fake clocks: utils/agentAlertEscalation.js).
// runAlertEscalation(now) finds the open payment_conflict alerts that waited longer than `paymentAlertEscalationMinutes` without anyone
// acknowledging them and, ONCE each, moves them on: it tells the backup (or the managers if there is no backup, or the admins if there is no
// duty at all), sets escalatedAt and escalationLevel 1, adds a timeline entry `escalated` (by system) and writes the audit entry `alert.escalate`.
// With the minutes not set (null) nothing escalates.
//
// NOTHING STARTS THIS AUTOMATICALLY. The backend has no cron; to run it, either
//   • call `runAlertEscalation()` from the in-process interval pattern of services/marketingReportScheduler.js once the owner decides, or
//   • run `node scripts/runAlertEscalation.js` from a task scheduler every minute.
import AgentAlert from '../models/AgentAlert.js';
import { escalationRecipients, minutesUsable } from '../utils/agentAlertEscalation.js';
import { MANAGER_ROLES } from '../utils/agentAccess.js';
import { NOTIFICATION_TYPES, getUserIdsByRoles, notify } from '../utils/notify.js';
import { recordAudit } from './agentAudit.js';
import { loadAgentSettings } from './agentSettings.js';

/** Returns { escalated: [{ id, via }], skipped: 'not_configured' | null }. Safe to call twice: each alert is claimed by one conditional update. */
export const runAlertEscalation = async (now = new Date()) => {
  const { settings } = await loadAgentSettings();
  const minutes = settings.paymentAlertEscalationMinutes;
  if (!minutesUsable(minutes)) return { escalated: [], skipped: 'not_configured' };

  const cutoff = new Date(new Date(now).getTime() - minutes * 60_000);
  const due = await AgentAlert.find({ kind: 'payment_conflict', status: 'open', escalatedAt: null, createdAt: { $lte: cutoff } }).select('_id').lean();
  const escalated = [];
  for (const { _id } of due) {
    const claimed = await AgentAlert.findOneAndUpdate(
      { _id, status: 'open', escalatedAt: null },
      { $set: { escalatedAt: new Date(now), escalationLevel: 1 }, $push: { timeline: { at: new Date(now), by: 'system', action: 'escalated', note: `no one acknowledged it in ${minutes} minutes` } } },
      { new: true },
    ).lean();
    if (!claimed) continue; // acknowledged or escalated by someone else a moment ago
    const [managerIds, adminIds] = await Promise.all([getUserIdsByRoles(MANAGER_ROLES.filter((r) => r !== 'admin')), getUserIdsByRoles(['admin'])]);
    const target = escalationRecipients({ duties: settings.alertDuties, managerIds, adminIds });
    await notify({
      recipients: target.ids,
      type: NOTIFICATION_TYPES.AGENT_ALERT,
      title: 'Payment alert not answered',
      body: `${claimed.title} (${minutes} minutes without an answer)`,
      leadId: claimed.leadId ?? null,
      bookingId: claimed.bookingId ?? null,
      link: '/agent/alerts',
    });
    await recordAudit({
      actorType: 'system',
      actorName: 'Alert escalation',
      action: 'alert.escalate',
      targetType: 'agent_alert',
      targetId: String(_id),
      summary: `Escalated "${claimed.title}" to the ${target.via} after ${minutes} minutes`,
      details: { via: target.via, recipients: target.ids.length, minutes },
    });
    escalated.push({ id: String(_id), via: target.via });
  }
  return { escalated, skipped: null };
};
