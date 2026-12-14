// Handovers: a lead the AI passes to a person (short notice, outside the served area, asked for a person, a complaint, a returning
// customer). The rules only; the database side is services/agentHandovers.js. Nothing here sends anything to a customer.
import { MARKETS } from './agentSettings.js';
import { HANDOVER_REASONS } from './botRouter.js';

export { HANDOVER_REASONS };
export const HANDOVER_STATUSES = ['waiting', 'assigned', 'resolved', 'returned_to_ai'];
export const OPEN_STATUSES = ['waiting', 'assigned'];
export const OUTCOMES = ['quote_sent', 'booked', 'custom_package_agreed', 'not_interested', 'no_response', 'other'];
export const TIMELINE_ACTIONS = ['created', 'assigned', 'taken_over', 'returned_to_ai', 'resolved', 'updated'];
export const SUMMARY_MIN = 3;
export const SUMMARY_MAX = 1000;
export const NOTE_MIN = 3;

const text = (v, max) => String(v ?? '').trim().slice(0, max);
const OBJECT_ID = /^[a-f\d]{24}$/i;
export const isObjectId = (v) => OBJECT_ID.test(String(v ?? ''));

/** Checks POST /api/bot/handovers: { ok, value, errors }. */
export const validateBotHandover = (body = {}) => {
  const errors = [];
  if (!isObjectId(body.leadId)) errors.push('"leadId" is required and must be a valid id.');
  if (!HANDOVER_REASONS.includes(body.reason)) errors.push(`"reason" must be one of ${HANDOVER_REASONS.join(', ')}.`);
  const summary = text(body.summary, SUMMARY_MAX);
  if (summary.length < SUMMARY_MIN) errors.push(`"summary" needs ${SUMMARY_MIN} to ${SUMMARY_MAX} characters.`);
  const market = body.market == null || body.market === '' ? '' : String(body.market).toLowerCase();
  if (market && !MARKETS.includes(market)) errors.push(`"market" must be one of ${MARKETS.join(', ')}.`);
  if (errors.length) return { ok: false, value: null, errors };
  return { ok: true, errors: [], value: { leadId: String(body.leadId), reason: body.reason, summary, market } };
};

/** complaints are shown first (derived, never stored). */
export const priorityOf = (reason) => (reason === 'complaint' ? 'high' : 'normal');

/**
 * The facts a person needs, in one line of words. Only what is known: no price, no invented number, no promise.
 *   reason, routeReason, daysAhead, windowDays, eventDate, market, pincode, city, language, pendingLost, pastDate
 */
export const buildSummary = (f = {}) => {
  const parts = [];
  if (f.eventDate) {
    const when = f.daysAhead != null && f.daysAhead >= 0 ? ` (${f.daysAhead} days away${f.windowDays ? `, window ${f.windowDays}` : ''})` : '';
    parts.push(`Date ${f.eventDate}${when}.`);
  } else parts.push('No event date given yet.');
  if (f.daysAhead != null && f.daysAhead < 0) parts.push('The date is in the past, confirmed by the customer.');
  if (f.market || f.city) parts.push(`Market ${f.market || 'not known'}${f.city ? `, city "${text(f.city, 60)}"` : ''}.`);
  parts.push(f.pincode ? `Venue pincode ${f.pincode}.` : 'Location not given yet.');
  if (f.language) parts.push(`Language ${f.language}.`);
  switch (f.routeReason) {
    case 'short_notice': parts.push('The date is inside the booking window; no quote on file.'); break;
    case 'short_notice_quote_expired_or_changed': parts.push('The date is inside the booking window; the earlier quote expired, changed or was for another date.'); break;
    case 'outside_area':
      parts.push('The venue is outside the served areas: custom package, price set by sales after consulting management.');
      if (f.daysAhead != null && f.windowDays == null && f.daysAhead >= 0) parts.push('See days to the event above.');
      break;
    case 'kerala_team': parts.push('Kerala enquiry on the ads number: the Kerala team takes it.'); break;
    case 'returning_converted': parts.push('A customer who already booked wrote again (repeat customer or a new event). No quote.'); break;
    case 'asked_for_person': parts.push('The customer asked to speak to a person.'); break;
    case 'complaint': parts.push('The customer made a complaint. Handle first.'); break;
    case 'settings_unavailable': parts.push('The agent settings could not be read, so a person decides.'); break;
    default: break;
  }
  if (f.reason === 'returning_lead' && f.pendingLost) parts.push('A Lost request is pending for this lead; the customer wrote again.');
  if (f.reason === 'returning_lead' && f.reopened) parts.push('A Lost lead wrote again and was reopened by the AI chat.');
  return text(parts.join(' '), SUMMARY_MAX);
};

// ── moves ────────────────────────────────────────────────────────────────────────────────────────────────────────
const FINAL = ['resolved', 'returned_to_ai'];
const isFinal = (s) => FINAL.includes(s);

/** Is this move allowed? waiting -> assigned | resolved | returned_to_ai; assigned -> assigned | resolved | returned_to_ai; the rest is final. */
export const canMove = (from, to) => {
  if (isFinal(from)) return false;
  if (from === 'waiting') return ['assigned', 'resolved', 'returned_to_ai'].includes(to);
  if (from === 'assigned') return ['assigned', 'resolved', 'returned_to_ai'].includes(to);
  return false;
};

/** The note a person must write (return to AI, resolve): { ok, note, errors }. */
export const requireNote = (v) => {
  const note = text(v, 1000);
  return note.length >= NOTE_MIN ? { ok: true, note, errors: [] } : { ok: false, note, errors: [`Write a note (at least ${NOTE_MIN} characters).`] };
};

export const cleanOutcome = (v) => (v == null || v === '' ? { ok: true, outcome: '' } : OUTCOMES.includes(v) ? { ok: true, outcome: v } : { ok: false, outcome: '' });

/** Who may return a handover to the AI or resolve it: the assignee, or a manager role. */
export const mayFinish = ({ isManager, userId, assignedTo }) => Boolean(isManager || (assignedTo && String(assignedTo) === String(userId)));

// ── lists ────────────────────────────────────────────────────────────────────────────────────────────────────────
export const HANDOVER_LIMIT_DEFAULT = 50;
export const HANDOVER_LIMIT_MAX = 200;

/** The query string of the list as a Mongo filter and a limit; a bad value is ignored (as for the audit log). `me` = the caller. */
export const parseHandoverQuery = (q = {}, userId = null) => {
  const filter = {};
  const market = {};
  if (HANDOVER_STATUSES.includes(q.status)) filter.status = q.status;
  if (HANDOVER_REASONS.includes(q.reason)) filter.reason = q.reason;
  if (MARKETS.includes(q.market)) market.market = q.market;
  if (q.assignedTo === 'me' && userId) filter.assignedTo = userId;
  else if (isObjectId(q.assignedTo)) filter.assignedTo = String(q.assignedTo);
  const before = q.before ? new Date(q.before) : null;
  if (before && !Number.isNaN(before.getTime())) filter.createdAt = { $lt: before };
  const n = Math.floor(Number(q.limit));
  const limit = Number.isFinite(n) && n >= 1 ? Math.min(n, HANDOVER_LIMIT_MAX) : HANDOVER_LIMIT_DEFAULT;
  return { filter: { ...filter, ...market }, market, limit };
};

const time = (h) => new Date(h.createdAt).getTime();

/** Waiting first (complaints first within waiting, then the oldest first), then the rest newest first. */
export const sortHandovers = (rows) =>
  [...rows].sort((a, b) => {
    const wa = a.status === 'waiting';
    const wb = b.status === 'waiting';
    if (wa !== wb) return wa ? -1 : 1;
    if (wa) {
      const ca = a.reason === 'complaint';
      const cb = b.reason === 'complaint';
      if (ca !== cb) return ca ? -1 : 1;
      return time(a) - time(b);
    }
    return time(b) - time(a);
  });

/** { byStatus, byReason } from the grouped rows ([{ _id: { status, reason }, n }]). */
export const countsOf = (groups = []) => {
  const byStatus = Object.fromEntries(HANDOVER_STATUSES.map((s) => [s, 0]));
  const byReason = Object.fromEntries(HANDOVER_REASONS.map((r) => [r, 0]));
  for (const g of groups) {
    if (g._id?.status in byStatus) byStatus[g._id.status] += g.n;
    if (g._id?.reason in byReason) byReason[g._id.reason] += g.n;
  }
  return { byStatus, byReason };
};

/** The shape the console reads (the contract's). `lead` is the populated lead or null. */
export const toHandoverView = (h, lead = null) => {
  const l = lead ?? (h.leadId && typeof h.leadId === 'object' && h.leadId.name !== undefined ? h.leadId : null);
  const leadId = h.leadId && typeof h.leadId === 'object' && h.leadId._id ? h.leadId._id : h.leadId;
  return {
    id: String(h._id),
    leadId: leadId ? String(leadId) : null,
    lead: l ? { id: String(l._id), name: l.name ?? '', phone: l.phone ?? '', status: l.status ?? '', language: l.language ?? '' } : null,
    market: h.market ?? '',
    reason: h.reason,
    priority: priorityOf(h.reason),
    summary: h.summary ?? '',
    status: h.status,
    assignedTo: h.assignedTo ? String(h.assignedTo._id ?? h.assignedTo) : null,
    assignedToName: h.assignedToName ?? '',
    daysToEvent: h.daysToEvent ?? null,
    createdAt: h.createdAt,
    updatedAt: h.updatedAt,
    resolvedAt: h.resolvedAt ?? null,
    resolution: h.resolution ?? '',
    outcome: h.outcome ?? '',
    timeline: (h.timeline ?? []).map((t) => ({ at: t.at, by: t.by ?? '', action: t.action, note: t.note ?? '' })),
  };
};
