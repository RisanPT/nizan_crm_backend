// The bot's lead upsert — the database side (the rules: utils/botLeads.js).
// One lead per phone number (the last 10 digits, so +91 and spaces do not matter): found and added to, or created. Two calls for the same
// number at the same moment are made to wait for each other, so they cannot both create it (this backend runs as one process; if it is ever
// run as several, the Lead collection would need a unique key on the phone). Repeating a call changes nothing.
import Lead from '../models/Lead.js';
import { phoneSuffixFilter } from '../utils/phone.js';
import { istDayKey } from '../utils/istDate.js';
import { leadUpdates, newLeadFields, validateUpsert } from '../utils/botLeads.js';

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
});

/** Returns { ok, lead, created, changed: [fields], externalId } or { ok: false, status, errors }. */
export const upsertBotLead = async (body, botName) => {
  const check = validateUpsert(body);
  if (!check.ok) return { ok: false, status: 400, errors: check.errors };
  const v = check.value;

  return inLine(v.phone, async () => {
    const found = await Lead.findOne(phoneSuffixFilter(v.phone)).sort({ createdAt: 1 });
    if (!found) {
      const lead = await Lead.create({
        ...newLeadFields(v, botName),
        auditLog: [{ action: 'bot_created', byName: botName, note: v.market ? `market: ${v.market}` : '', at: new Date() }],
      });
      return { ok: true, lead: toLeadView(lead), created: true, changed: [], market: v.market, externalId: v.externalId };
    }
    const { set, changed } = leadUpdates(found, v);
    if (!changed.length) return { ok: true, lead: toLeadView(found), created: false, changed, market: v.market, externalId: v.externalId };
    found.set(set);
    found.auditLog.push({ action: 'bot_updated', byName: botName, note: changed.join(', '), at: new Date() });
    await found.save();
    return { ok: true, lead: toLeadView(found), created: false, changed, market: v.market, externalId: v.externalId };
  });
};
