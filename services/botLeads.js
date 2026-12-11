// The bot's lead upsert — the database side (the rules: utils/botLeads.js).
// One lead per phone number (the last 10 digits, so +91 and spaces do not matter): found and added to, or created. Two calls for the same
// number at the same moment are made to wait for each other, so they cannot both create it (this backend runs as one process; if it is ever
// run as several, the Lead collection would need a unique key on the phone). Repeating a call changes nothing.
// Step 3: a Lost lead that writes again is REOPENED (reopenLostLead): the one exception to "never lower a status". A Converted lead and a
// lead with a pending Lost request are not reopened; sales is told through a `returning_lead` handover.
import Lead from '../models/Lead.js';
import { phoneSuffixFilter } from '../utils/phone.js';
import { istDayKey } from '../utils/istDate.js';
import { leadUpdates, newLeadFields, validateUpsert } from '../utils/botLeads.js';
import { reasonView } from '../utils/notBookedReason.js';
import { applyNotBookedReason } from './notBookedReason.js';
import { buildSummary } from '../utils/agentHandovers.js';
import { createHandover } from './agentHandovers.js';

const queues = new Map(); // phone -> the end of the line of calls waiting for that number
const inLine = async (key, work) => {
  const before = queues.get(key) ?? Promise.resolve();
  const mine = before.catch(() => {}).then(work);
  const tail = mine.catch(() => {});
  queues.set(key, tail);
  try {
    return await mine;
  } finally {
    if (queues.get(key) === tail) queues.delete(key);
  }
};

export const toLeadView = (l) => ({
  id: String(l._id),
  name: l.name,
  phone: l.phone,
  source: l.source,
  location: l.location ?? '',
  language: l.language ?? '',
  status: l.status,
  eventDate: l.probableDate ? istDayKey(l.probableDate) : null,
  enquiryDate: l.enquiryDate ?? null,
  pincode: l.pincode ?? '',
  agentMarket: l.agentMarket ?? '',
  reopenedAt: l.reopenedAt ?? null,
  reopenCount: l.reopenCount ?? 0,
  notBookedReason: reasonView(l.notBookedReason),
});

/** The lost reason of a lead as { code, text }: the structured one if there is one, else the free text the old Lost dialog saved. */
export const lostReasonOf = (lead) => reasonView(lead.notBookedReason) ?? (lead.reason ? { code: '', text: String(lead.reason) } : null);

/**
 * Reopens a Lost lead: status Contacted, history kept (reason, remarks, quotes, chat, audit trail), reopenedAt and reopenCount set, a
 * `returning_lead` handover recorded as `returned_to_ai` (a record for sales, not a pause) and sales told. ONE conditional update, so
 * two calls at once reopen it once; a lead that is not Lost answers { reopened: false }. Never throws on the handover or the notice.
 * Returns { reopened, previousStatus, lostReason, handover, lead } (`lead` is the fresh document).
 */
export const reopenLostLead = async (leadId, botName) => {
  const now = new Date();
  const before = await Lead.findOneAndUpdate(
    { _id: leadId, status: 'Lost' },
    {
      $set: { status: 'Contacted', reopenedAt: now },
      $inc: { reopenCount: 1 },
      $push: { auditLog: { action: 'reopened_by_bot', byName: botName, note: 'previous status Lost', at: now } },
    },
    { new: false },
  );
  const lead = await Lead.findById(leadId);
  if (!before) return { reopened: false, previousStatus: null, lostReason: null, handover: null, lead };
  let handover = null;
  try {
    const made = await createHandover({
      lead,
      reason: 'returning_lead',
      summary: buildSummary({ reason: 'returning_lead', reopened: true, eventDate: lead.probableDate ? istDayKey(lead.probableDate) : '', language: lead.language, pincode: lead.pincode, market: lead.agentMarket }),
      by: botName,
      status: 'returned_to_ai',
      note: 'lost lead reopened',
    });
    handover = made.ok ? made.handover : null;
  } catch (err) {
    console.error('[reopen] could not record the handover:', err?.message || err);
  }
  return { reopened: true, previousStatus: 'Lost', lostReason: lostReasonOf(before), handover, lead };
};

/**
 * A returning customer who is NOT reopened (Converted, or a pending Lost request): sales is told through a `returning_lead` handover that
 * waits for a person. One open handover per lead and reason, so repeating the call adds nothing. Returns { handover, created } or null.
 */
export const noteReturningLead = async (lead, kind, botName) => {
  const pending = kind === 'pending_lost';
  const made = await createHandover({
    lead,
    reason: 'returning_lead',
    summary: buildSummary({
      reason: 'returning_lead',
      routeReason: pending ? '' : 'returning_converted',
      pendingLost: pending,
      eventDate: lead.probableDate ? istDayKey(lead.probableDate) : '',
      language: lead.language,
      pincode: lead.pincode,
      market: lead.agentMarket,
    }),
    by: botName,
    status: 'waiting',
    note: pending ? 'lost request pending' : 'returning customer (converted)',
  });
  return made.ok ? { handover: made.handover, created: made.created } : null;
};

/** Returns { ok, lead, created, changed: [fields], reopened, previousStatus, lostReason, returning, handover } or { ok: false, status, errors }. */
export const upsertBotLead = async (body, botName, botId = '') => {
  const check = validateUpsert(body);
  if (!check.ok) return { ok: false, status: 400, errors: check.errors };
  const v = check.value;
  const none = { reopened: false, previousStatus: null, lostReason: null, returning: null, handover: null };

  return inLine(v.phone, async () => {
    let found = await Lead.findOne(phoneSuffixFilter(v.phone)).sort({ createdAt: 1 });
    if (!found) {
      const lead = await Lead.create({
        ...newLeadFields(v, botName),
        auditLog: [{ action: 'bot_created', byName: botName, note: v.market ? `market: ${v.market}` : '', at: new Date() }],
      });
      if (v.notBookedReason) {
        applyNotBookedReason(lead, v.notBookedReason, 'customer_tap', botId, botName);
        await lead.save();
      }
      return { ok: true, lead: toLeadView(lead), created: true, changed: [], market: v.market, externalId: v.externalId, ...none };
    }

    // A Lost lead that writes again is reopened (the one exception to "never lower a status"); a Converted lead or a pending Lost request is not.
    let reopen = { ...none };
    const changed = [];
    if (found.status === 'Lost') {
      const r = await reopenLostLead(found._id, botName);
      found = r.lead;
      reopen = { reopened: r.reopened, previousStatus: r.previousStatus, lostReason: r.lostReason, returning: r.reopened ? 'reopen' : null, handover: r.handover, handoverCreated: Boolean(r.reopened && r.handover) };
      if (r.reopened) changed.push('status (reopened from Lost)');
    } else if (found.status === 'Converted' || found.status === 'Pending Lost Approval') {
      const kind = found.status === 'Converted' ? 'converted' : 'pending_lost';
      const n = await noteReturningLead(found, kind, botName);
      reopen = { ...none, returning: kind, handover: n?.handover ?? null, handoverCreated: Boolean(n?.created) };
    }

    const { set, changed: fields } = leadUpdates(found, v);
    changed.push(...fields);
    if (fields.length) {
      found.set(set);
      found.auditLog.push({ action: 'bot_updated', byName: botName, note: fields.join(', '), at: new Date() });
    }
    if (v.notBookedReason) {
      applyNotBookedReason(found, v.notBookedReason, 'customer_tap', botId, botName);
      changed.push('notBookedReason');
    }
    if (fields.length || v.notBookedReason) await found.save();
    return { ok: true, lead: toLeadView(found), created: false, changed, market: v.market, externalId: v.externalId, ...reopen };
  });
};
