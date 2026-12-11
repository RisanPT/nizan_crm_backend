// Alerts — the database side (the rules: utils/agentAlerts.js).
//  • raiseAlert: the bot (or the system) opens an alert.
//  • acknowledgeAlert / resolveAlert: a person takes it on, then closes it with a note. Each is one conditional update, so two people
//    acting at once cannot both win. Resolving only records the note and the resolution: no booking, payment or lead is touched.
import mongoose from 'mongoose';
import AgentAlert from '../models/AgentAlert.js';
import { ALERT_KINDS, ALERT_STATUSES, NOTE_MIN, cleanNote, countsFrom, sortAlerts, toAlertView, validateNewAlert, validateResolve } from '../utils/agentAlerts.js';
import { paymentAlertRecipients } from '../utils/agentAlertEscalation.js';
import { NOTIFICATION_TYPES, getUserIdsByRoles, notify } from '../utils/notify.js';
import { loadAgentSettings } from './agentSettings.js';

const notFound = { ok: false, status: 404, errors: ['Alert not found.'] };

/** A payment alert goes to the person in charge, or to the admins while nobody holds the duty. Best-effort: never blocks raising the alert. */
const tellPaymentOwners = async (alert) => {
  try {
    const { settings } = await loadAgentSettings();
    const admins = await getUserIdsByRoles(['admin']);
    const { ids } = paymentAlertRecipients({ duties: settings.alertDuties, adminIds: admins });
    await notify({ recipients: ids, type: NOTIFICATION_TYPES.AGENT_ALERT, title: 'Payment alert', body: alert.title, leadId: alert.leadId ?? null, bookingId: alert.bookingId ?? null, link: '/agent/alerts' });
  } catch (err) {
    console.error('[agent-alerts] could not notify:', err?.message || err);
  }
};

export const raiseAlert = async (body, byName, clientId = '') => {
  const check = validateNewAlert(body);
  if (!check.ok) return { ok: false, status: 400, errors: check.errors };
  const alert = await AgentAlert.create({
    ...check.value,
    raisedByClientId: String(clientId),
    timeline: [{ at: new Date(), by: byName, action: 'raised', note: check.value.detail.slice(0, 200) }],
  });
  if (alert.kind === 'payment_conflict') await tellPaymentOwners(alert);
  return { ok: true, alert: toAlertView(alert) };
};

/** query: { status, kind, limit }. Counts are over every status (for the kind asked), so the tabs always show their numbers. */
export const listAlerts = async (query = {}) => {
  const filter = {};
  if (ALERT_KINDS.includes(query.kind)) filter.kind = query.kind;
  const n = Math.floor(Number(query.limit));
  const limit = Number.isFinite(n) && n >= 1 ? Math.min(n, 500) : 100;

  const [rows, groups] = await Promise.all([
    AgentAlert.find({ ...filter, ...(ALERT_STATUSES.includes(query.status) ? { status: query.status } : {}) })
      .sort({ createdAt: -1 })
      .limit(500)
      .lean(),
    AgentAlert.aggregate([{ $match: filter }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
  ]);
  return { items: sortAlerts(rows).slice(0, limit).map(toAlertView), counts: countsFrom(groups) };
};

export const getAlert = async (id) => {
  if (!mongoose.isValidObjectId(id)) return notFound;
  const row = await AgentAlert.findById(id).lean();
  return row ? { ok: true, alert: toAlertView(row) } : notFound;
};

const conflict = (row) => ({ ok: false, status: 409, errors: [`This alert is already ${row.status}.`] });

export const acknowledgeAlert = async (id, user, note) => {
  if (!mongoose.isValidObjectId(id)) return notFound;
  const now = new Date();
  const row = await AgentAlert.findOneAndUpdate(
    { _id: id, status: 'open' },
    {
      $set: { status: 'acknowledged', acknowledgedAt: now, assignedTo: user?._id ?? null },
      $push: { timeline: { at: now, by: user?.name ?? '', action: 'acknowledged', note: cleanNote(note) } },
    },
    { new: true },
  ).lean();
  if (row) return { ok: true, alert: toAlertView(row) };
  const existing = await AgentAlert.findById(id).lean();
  return existing ? conflict(existing) : notFound;
};

export const resolveAlert = async (id, user, body) => {
  const check = validateResolve(body);
  if (!check.ok) return { ok: false, status: 400, errors: check.errors };
  if (!mongoose.isValidObjectId(id)) return notFound;
  const now = new Date();
  const row = await AgentAlert.findOneAndUpdate(
    { _id: id, status: { $in: ['open', 'acknowledged'] } },
    {
      $set: {
        status: 'resolved',
        resolvedAt: now,
        resolution: check.resolution,
        // A refund is only REQUESTED here; a person decides it elsewhere (refund/approve, refund/reject). No money moves.
        ...(check.resolution === 'refund_requested'
          ? { refundRequest: { status: 'requested', requestedBy: user?._id ?? null, requestedByName: user?.name ?? '', requestedAt: now, decidedBy: null, decidedByName: '', decidedAt: null, note: check.note } }
          : {}),
      },
      $push: {
        timeline: {
          $each: [
            { at: now, by: user?.name ?? '', action: 'resolved', note: `${check.resolution}: ${check.note}` },
            ...(check.resolution === 'refund_requested' ? [{ at: now, by: user?.name ?? '', action: 'refund_requested', note: check.note }] : []),
          ],
        },
      },
    },
    { new: true },
  ).lean();
  if (row) return { ok: true, alert: toAlertView(row), resolution: check.resolution };
  const existing = await AgentAlert.findById(id).lean();
  return existing ? conflict(existing) : notFound;
};

/**
 * A person decides a refund request: 'approved' or 'rejected'. Records the decision ONLY: no money moves, no booking changes (the real refund
 * is step 6). The requester cannot approve their own request (403); a request that is not open or already decided gets 409.
 * The caller has already checked that the user may decide refunds (utils/agentAccess.js: mayDecideRefund).
 */
export const decideRefund = async (id, user, decision, note) => {
  const n = cleanNote(note);
  if (n.length < NOTE_MIN) return { ok: false, status: 400, errors: ['Write a note for the decision.'] };
  if (!mongoose.isValidObjectId(id)) return notFound;
  const existing = await AgentAlert.findById(id).lean();
  if (!existing) return notFound;
  if (existing.refundRequest?.status !== 'requested') return { ok: false, status: 409, errors: ['There is no open refund request on this alert.'] };
  if (decision === 'approved' && String(existing.refundRequest.requestedBy ?? '') === String(user._id)) {
    return { ok: false, status: 403, errors: ['You cannot approve your own refund request.'] };
  }
  const now = new Date();
  const row = await AgentAlert.findOneAndUpdate(
    { _id: id, 'refundRequest.status': 'requested' },
    {
      $set: { 'refundRequest.status': decision, 'refundRequest.decidedBy': user._id, 'refundRequest.decidedByName': user.name ?? '', 'refundRequest.decidedAt': now, 'refundRequest.note': n },
      $push: { timeline: { at: now, by: user.name ?? '', action: decision === 'approved' ? 'refund_approved' : 'refund_rejected', note: n } },
    },
    { new: true },
  ).lean();
  if (row) return { ok: true, alert: toAlertView(row) };
  const again = await AgentAlert.findById(id).lean();
  return again ? { ok: false, status: 409, errors: ['This refund request was already decided.'] } : notFound;
};
