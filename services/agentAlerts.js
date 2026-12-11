// Alerts — the database side (the rules: utils/agentAlerts.js).
//  • raiseAlert: the bot (or the system) opens an alert.
//  • acknowledgeAlert / resolveAlert: a person takes it on, then closes it with a note. Each is one conditional update, so two people
//    acting at once cannot both win. Resolving only records the note and the resolution: no booking, payment or lead is touched.
import mongoose from 'mongoose';
import AgentAlert from '../models/AgentAlert.js';
import { ALERT_KINDS, ALERT_STATUSES, cleanNote, countsFrom, sortAlerts, toAlertView, validateNewAlert, validateResolve } from '../utils/agentAlerts.js';

const notFound = { ok: false, status: 404, errors: ['Alert not found.'] };

export const raiseAlert = async (body, byName, clientId = '') => {
  const check = validateNewAlert(body);
  if (!check.ok) return { ok: false, status: 400, errors: check.errors };
  const alert = await AgentAlert.create({
    ...check.value,
    raisedByClientId: String(clientId),
    timeline: [{ at: new Date(), by: byName, action: 'raised', note: check.value.detail.slice(0, 200) }],
  });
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
      $set: { status: 'resolved', resolvedAt: now, resolution: check.resolution },
      $push: { timeline: { at: now, by: user?.name ?? '', action: 'resolved', note: `${check.resolution}: ${check.note}` } },
    },
    { new: true },
  ).lean();
  if (row) return { ok: true, alert: toAlertView(row), resolution: check.resolution };
  const existing = await AgentAlert.findById(id).lean();
  return existing ? conflict(existing) : notFound;
};
