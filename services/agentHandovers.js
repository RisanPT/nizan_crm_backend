// Handovers — the database side (rules: utils/agentHandovers.js).
//  • createHandover: opens one (the bot, or the server itself on a route that needs one). At most ONE open handover per lead and reason: a
//    second create updates the open one. A `returning_lead` handover for a reopened Lost lead is created already as `returned_to_ai`.
//  • listHandovers / getHandover: for the staff console.
//  • assign / takeOver / returnToAi / resolve: each is ONE conditional update, so two people acting at once cannot both win.
// Nothing here sends anything to a customer.
import mongoose from 'mongoose';
import AgentHandover from '../models/AgentHandover.js';
import User from '../models/User.js';
import { daysBetween } from '../utils/bookingWindow.js';
import { istDayKey, todayIst } from '../utils/istDate.js';
import { NOTIFICATION_TYPES, getSalesLeadIds, notify } from '../utils/notify.js';
import { HANDOVER_ROLES, MANAGER_ROLES, roleAllowed } from '../utils/agentAccess.js';
import {
  HANDOVER_REASONS,
  OPEN_STATUSES,
  SUMMARY_MAX,
  cleanOutcome,
  countsOf,
  mayFinish,
  parseHandoverQuery,
  requireNote,
  sortHandovers,
  toHandoverView,
} from '../utils/agentHandovers.js';

const notFound = { ok: false, status: 404, errors: ['Handover not found.'] };
const LEAD_FIELDS = 'name phone status language';

const view = (row) => toHandoverView(row);

/** Whole days from today (Indian time) to the lead's tentative date, or null. Never invented. */
export const daysToEventOf = (lead, today = todayIst()) => (lead?.probableDate ? daysBetween(today, istDayKey(lead.probableDate)) : null);

/** Who hears about a handover: the lead's own salesperson, else the sales managers (admins are always copied by notify). */
export const handoverRecipients = async (lead) => (lead?.assignedTo ? [lead.assignedTo] : getSalesLeadIds());

const tell = async (handover, lead, title) => {
  await notify({
    recipients: await handoverRecipients(lead),
    type: NOTIFICATION_TYPES.AGENT_HANDOVER,
    title,
    body: `${lead?.name ?? 'A lead'}: ${handover.reason.replace(/_/g, ' ')}`,
    leadId: lead?._id ?? null,
    link: '/agent/handovers',
  });
};

/**
 * input: { lead (a Lead document or lean row), reason, summary, market?, by (text for the timeline), status? ('waiting' default | 'returned_to_ai'), note? }
 * Returns { ok, handover (view), created } or { ok: false, status, errors }.
 */
export const createHandover = async ({ lead, reason, summary, market = '', by = 'AI agent', status = 'waiting', note = '', today = todayIst() }) => {
  if (!HANDOVER_REASONS.includes(reason)) return { ok: false, status: 400, errors: ['Unknown handover reason.'] };
  const now = new Date();
  const base = {
    leadId: lead._id,
    market: market || lead.agentMarket || '',
    reason,
    summary: String(summary).slice(0, SUMMARY_MAX),
    daysToEvent: daysToEventOf(lead, today),
    createdByName: by,
  };
  if (status === 'returned_to_ai') {
    // A record for sales, not a pause: created already closed.
    const row = await AgentHandover.create({
      ...base,
      status: 'returned_to_ai',
      open: false,
      resolvedAt: now,
      resolution: note,
      timeline: [
        { at: now, by, action: 'created', note: note || reason },
        { at: now, by, action: 'returned_to_ai', note: 'reopened lead continues with the AI chat' },
      ],
    });
    await tell(row, lead, 'A lost lead wrote again and was reopened');
    return { ok: true, handover: view(row), created: true };
  }
  try {
    const row = await AgentHandover.create({ ...base, status: 'waiting', open: true, timeline: [{ at: now, by, action: 'created', note: note || reason }] });
    await tell(row, lead, 'A lead needs a person');
    return { ok: true, handover: view(row), created: true };
  } catch (err) {
    if (err?.code !== 11000) throw err;
    const existing = await AgentHandover.findOne({ leadId: lead._id, reason, open: true });
    if (!existing) throw err;
    if (base.summary.length > (existing.summary ?? '').length) {
      existing.summary = base.summary;
      existing.timeline.push({ at: now, by, action: 'updated', note: 'summary updated' });
      await existing.save();
    }
    return { ok: true, handover: view(existing), created: false };
  }
};

/** The open handover of a lead (any reason), preferring an assigned one; null when none. */
export const openHandoverOf = async (leadId) => {
  const rows = await AgentHandover.find({ leadId, open: true }).lean();
  if (!rows.length) return null;
  return rows.find((r) => r.status === 'assigned') ?? rows.sort((a, b) => a.createdAt - b.createdAt)[0];
};

export const listHandovers = async (query = {}, user = null) => {
  const { filter, market, limit } = parseHandoverQuery(query, user?._id ? String(user._id) : null);
  const [rows, groups] = await Promise.all([
    AgentHandover.find(filter).populate('leadId', LEAD_FIELDS).sort({ createdAt: -1 }).limit(Math.max(limit * 4, 400)).lean(),
    AgentHandover.aggregate([{ $match: market }, { $group: { _id: { status: '$status', reason: '$reason' }, n: { $sum: 1 } } }]),
  ]);
  return { items: sortHandovers(rows).slice(0, limit).map(view), counts: countsOf(groups) };
};

export const getHandover = async (id) => {
  if (!mongoose.isValidObjectId(id)) return notFound;
  const row = await AgentHandover.findById(id).populate('leadId', LEAD_FIELDS).lean();
  return row ? { ok: true, handover: view(row) } : notFound;
};

const conflict = (row) => ({ ok: false, status: 409, errors: [`This handover is already ${row.status.replace(/_/g, ' ')}.`] });

const reload = async (id) => view(await AgentHandover.findById(id).populate('leadId', LEAD_FIELDS).lean());

/** A manager gives it to a staff member who has a handover role. waiting or assigned only. */
export const assignHandover = async (id, user, { userId, note }) => {
  if (!mongoose.isValidObjectId(userId)) return { ok: false, status: 400, errors: ['"userId" must be a valid staff user id.'] };
  if (!mongoose.isValidObjectId(id)) return notFound;
  const target = await User.findOne({ _id: userId, active: { $ne: false } }).select('name role').lean();
  if (!target || !roleAllowed(target, HANDOVER_ROLES)) return { ok: false, status: 400, errors: ['That user cannot take handovers (they need a sales or manager role).'] };
  const now = new Date();
  const row = await AgentHandover.findOneAndUpdate(
    { _id: id, status: { $in: OPEN_STATUSES } },
    {
      $set: { status: 'assigned', assignedTo: target._id, assignedToName: target.name ?? '' },
      $push: { timeline: { at: now, by: user?.name ?? '', action: 'assigned', note: `${target.name ?? ''}${note ? `: ${String(note).trim().slice(0, 500)}` : ''}` } },
    },
    { new: true },
  ).lean();
  if (row) return { ok: true, handover: await reload(id) };
  const existing = await AgentHandover.findById(id).lean();
  return existing ? conflict(existing) : notFound;
};

/** The caller takes it. Already theirs: it stays theirs. Someone else's: 409 (a manager reassigns). */
export const takeOverHandover = async (id, user, note) => {
  if (!mongoose.isValidObjectId(id)) return notFound;
  const now = new Date();
  const row = await AgentHandover.findOneAndUpdate(
    { _id: id, $or: [{ status: 'waiting' }, { status: 'assigned', assignedTo: user._id }] },
    {
      $set: { status: 'assigned', assignedTo: user._id, assignedToName: user.name ?? '' },
      $push: { timeline: { at: now, by: user.name ?? '', action: 'taken_over', note: String(note ?? '').trim().slice(0, 500) } },
    },
    { new: true },
  ).lean();
  if (row) return { ok: true, handover: await reload(id) };
  const existing = await AgentHandover.findById(id).lean();
  if (!existing) return notFound;
  if (existing.status === 'assigned') return { ok: false, status: 409, errors: [`Already taken by ${existing.assignedToName || 'someone else'}; a manager can reassign it.`] };
  return conflict(existing);
};

// returned_to_ai and resolved share one path: the note is required, only the assignee or a manager may do it, and the move must be allowed.
const finish = async (id, user, { to, action, note, outcome = '' }) => {
  const n = requireNote(note);
  if (!n.ok) return { ok: false, status: 400, errors: n.errors };
  if (!mongoose.isValidObjectId(id)) return notFound;
  const existing = await AgentHandover.findById(id).lean();
  if (!existing) return notFound;
  if (!mayFinish({ isManager: roleAllowed(user, MANAGER_ROLES), userId: user._id, assignedTo: existing.assignedTo })) {
    return { ok: false, status: 403, errors: ['Only the person it is assigned to, or a manager, can do this.'] };
  }
  const now = new Date();
  const row = await AgentHandover.findOneAndUpdate(
    { _id: id, status: { $in: OPEN_STATUSES } },
    {
      $set: { status: to, open: false, resolvedAt: now, resolution: n.note, outcome },
      $push: { timeline: { at: now, by: user.name ?? '', action, note: `${outcome ? `${outcome}: ` : ''}${n.note}` } },
    },
    { new: true },
  ).lean();
  if (row) return { ok: true, handover: await reload(id) };
  const again = await AgentHandover.findById(id).lean();
  return again ? conflict(again) : notFound;
};

export const returnToAi = (id, user, note) => finish(id, user, { to: 'returned_to_ai', action: 'returned_to_ai', note });

export const resolveHandover = (id, user, { note, outcome }) => {
  const o = cleanOutcome(outcome);
  if (!o.ok) return { ok: false, status: 400, errors: ['"outcome" is not a known outcome.'] };
  return finish(id, user, { to: 'resolved', action: 'resolved', note, outcome: o.outcome });
};
