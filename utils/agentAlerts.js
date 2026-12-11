// Alerts the AI agents raise for people to look at (a payment on a date that was taken, a number that stopped working, a rejected
// template or ad). Rules only; the database side is services/agentAlerts.js. Resolving an alert is a note and a status: it never moves
// money and never touches a booking. A refund is only requested here; a manager approves it elsewhere.
import { MARKETS } from './agentSettings.js';

export const REFUND_STATUSES = ['requested', 'approved', 'rejected'];
export const ALERT_KINDS = ['payment_conflict', 'number_quality', 'template_rejected', 'ad_rejected', 'system'];
export const ALERT_SEVERITIES = ['urgent', 'high', 'normal'];
export const ALERT_STATUSES = ['open', 'acknowledged', 'resolved'];
export const RESOLUTIONS = ['moved_date', 'spare_capacity', 'refund_requested', 'no_action', 'other'];
export const NOTE_MIN = 3;

const text = (v, max) => String(v ?? '').trim().slice(0, max);
const OBJECT_ID = /^[a-f\d]{24}$/i;

/** Checks an alert raised by the bot: { ok, value, errors }. */
export const validateNewAlert = (body = {}) => {
  const errors = [];
  if (!ALERT_KINDS.includes(body.kind)) errors.push(`"kind" must be one of ${ALERT_KINDS.join(', ')}.`);
  if (!ALERT_SEVERITIES.includes(body.severity)) errors.push(`"severity" must be one of ${ALERT_SEVERITIES.join(', ')}.`);
  const title = text(body.title, 160);
  if (!title) errors.push('"title" is required.');
  const market = body.market == null || body.market === '' ? '' : String(body.market).toLowerCase();
  if (market && !MARKETS.includes(market)) errors.push(`"market" must be one of ${MARKETS.join(', ')}.`);
  for (const f of ['leadId', 'bookingId']) {
    if (body[f] != null && body[f] !== '' && !OBJECT_ID.test(String(body[f]))) errors.push(`"${f}" is not a valid id.`);
  }
  if (errors.length) return { ok: false, value: null, errors };
  return {
    ok: true,
    errors: [],
    value: {
      kind: body.kind,
      severity: body.severity,
      title,
      detail: text(body.detail, 2000),
      market,
      leadId: body.leadId ? String(body.leadId) : null,
      bookingId: body.bookingId ? String(body.bookingId) : null,
    },
  };
};

/** Checks a resolve: the note is required, the resolution must be a known one. */
export const validateResolve = (body = {}) => {
  const errors = [];
  const note = text(body.note, 1000);
  if (note.length < NOTE_MIN) errors.push('Write a note saying what was done.');
  if (!RESOLUTIONS.includes(body.resolution)) errors.push(`"resolution" must be one of ${RESOLUTIONS.join(', ')}.`);
  return errors.length ? { ok: false, errors } : { ok: true, errors: [], note, resolution: body.resolution };
};

export const cleanNote = (note) => text(note, 1000);

const SEVERITY_RANK = Object.fromEntries(ALERT_SEVERITIES.map((s, i) => [s, i]));
const time = (a) => new Date(a.createdAt).getTime();

/** Newest first; the open ones come before the rest, and within the open ones urgent first (then high, then normal). */
export const sortAlerts = (alerts) => {
  const group = (a) => (a.status === 'open' ? 0 : 1);
  return [...alerts].sort((a, b) => {
    if (group(a) !== group(b)) return group(a) - group(b);
    if (a.status === 'open' && a.severity !== b.severity) return SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    return time(b) - time(a);
  });
};

/** { open, acknowledged, resolved } from the rows grouped by status ([{ _id: 'open', n: 3 }]). */
export const countsFrom = (groups = []) => {
  const counts = { open: 0, acknowledged: 0, resolved: 0 };
  for (const g of groups) if (g._id in counts) counts[g._id] = g.n;
  return counts;
};

/** The refund request as the console reads it, or null when there is none. */
export const toRefundView = (r) =>
  r && r.status
    ? {
        status: r.status,
        requestedBy: r.requestedBy ? String(r.requestedBy) : null,
        requestedByName: r.requestedByName ?? '',
        requestedAt: r.requestedAt ?? null,
        decidedBy: r.decidedBy ? String(r.decidedBy) : null,
        decidedByName: r.decidedByName ?? '',
        decidedAt: r.decidedAt ?? null,
        note: r.note ?? '',
      }
    : null;

/** The shape the console reads (the contract's, plus the resolution once there is one). */
export const toAlertView = (a) => ({
  id: String(a._id),
  kind: a.kind,
  severity: a.severity,
  status: a.status,
  title: a.title,
  detail: a.detail ?? '',
  market: a.market ?? '',
  leadId: a.leadId ? String(a.leadId) : null,
  bookingId: a.bookingId ? String(a.bookingId) : null,
  assignedTo: a.assignedTo ? String(a.assignedTo) : null,
  createdAt: a.createdAt,
  acknowledgedAt: a.acknowledgedAt ?? null,
  resolvedAt: a.resolvedAt ?? null,
  resolution: a.resolution ?? '',
  escalatedAt: a.escalatedAt ?? null,
  escalationLevel: a.escalationLevel ?? 0,
  refundRequest: toRefundView(a.refundRequest),
  timeline: (a.timeline ?? []).map((t) => ({ at: t.at, by: t.by ?? '', action: t.action, note: t.note ?? '' })),
});
