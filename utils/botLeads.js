// What the AI bot may do to a lead: find it by its phone number, fill in what is missing, and never lower its status. Rules only; the
// database side is services/botLeads.js.
// THE ONE EXCEPTION to "never lower a status" (step 3): a Lost lead that writes again is reopened to Contacted (reopenLostLead in
// services/botLeads.js; plans/router-spec-ads-number.md section 7). Pending Lost Approval and Converted leads are never reopened.
import { MARKETS } from './agentSettings.js';
import { normalizePhone } from './phone.js';
import { sourceKeyOf } from './marketingLeadStages.js';
import { validateNotBooked } from './notBookedReason.js';

/** The pipeline from the bottom. The bot may only move a lead up it, and only as far as Qualified. */
export const STATUS_RANK = { New: 0, Contacted: 1, Qualified: 2, 'Follow-up': 3, 'Pending Lost Approval': 4, Lost: 5, Converted: 6 };
export const BOT_MAY_SET = ['New', 'Contacted', 'Qualified'];

/** The status after a request for `requested`: the higher of the two, and never one the bot may not set. */
export const nextStatus = (current, requested) => {
  const cur = current in STATUS_RANK ? current : 'New';
  if (!requested || !BOT_MAY_SET.includes(requested)) return cur;
  return STATUS_RANK[requested] > STATUS_RANK[cur] ? requested : cur;
};

const text = (v, max) => String(v ?? '').trim().slice(0, max);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isRealDay = (s) => DAY.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/** The 10-digit Indian mobile of whatever was typed, or '' when there is not one (the bot's number is never guessed at). */
export const botPhone = (v) => {
  const p = normalizePhone(v);
  return p.length === 10 && /^[6-9]/.test(p) ? p : '';
};

/** Origin on the lead (utils/leadResponse.js counts a 'whatsapp' or 'website' origin as a lead that came in on its own). */
export const originOf = (source) => {
  const k = sourceKeyOf(source);
  return k === 'whatsapp' || k === 'website' ? k : '';
};

const istMidnight = (day) => new Date(`${day}T00:00:00+05:30`);

/** Checks the upsert body: { ok, value, errors }. */
export const validateUpsert = (body = {}) => {
  const errors = [];
  const phone = botPhone(body.phone);
  if (!phone) errors.push('"phone" must be an Indian mobile number (10 digits, with or without +91).');
  const source = text(body.source, 80);
  if (!source) errors.push('"source" is required.');
  const market = body.market == null || body.market === '' ? '' : String(body.market).toLowerCase();
  if (market && !MARKETS.includes(market)) errors.push(`"market" must be one of ${MARKETS.join(', ')}.`);
  const eventDate = body.eventDate == null || body.eventDate === '' ? '' : String(body.eventDate);
  if (eventDate && !isRealDay(eventDate)) errors.push('"eventDate" must be a real date as YYYY-MM-DD.');
  if (body.status != null && body.status !== '' && !BOT_MAY_SET.includes(body.status)) errors.push(`"status" may only be ${BOT_MAY_SET.join(', ')}.`);
  // The customer's one-tap answer to "why not booked": { code, text? } (the source is forced to customer_tap by the service).
  let notBookedReason = null;
  if (body.notBookedReason != null) {
    const nb = validateNotBooked(body.notBookedReason);
    if (!nb.ok) errors.push(...nb.errors.map((e) => `notBookedReason: ${e}`));
    else notBookedReason = nb.value;
  }
  if (errors.length) return { ok: false, value: null, errors };
  return {
    ok: true,
    errors: [],
    value: {
      phone,
      name: text(body.name, 120),
      source,
      market,
      location: text(body.location, 200),
      eventDate,
      language: text(body.language, 40),
      remarks: text(body.remarks, 1000),
      externalId: text(body.externalId, 80),
      status: body.status || '',
      // A malformed pincode is dropped, not refused: the bot may be halfway through asking for it.
      pincode: /^[1-8][0-9]{5}$/.test(String(body.pincode ?? '').trim()) ? String(body.pincode).trim() : '',
      district: text(body.district, 120),
      notBookedReason,
    },
  };
};

export const UNKNOWN_NAME = 'Unknown (AI chat)';

/** The fields of a new lead. No name is made up: a number with no name is saved as "Unknown (AI chat)". */
export const newLeadFields = (v, botName, now = new Date()) => ({
  name: v.name || UNKNOWN_NAME,
  phone: v.phone,
  source: v.source,
  origin: originOf(v.source),
  location: v.location,
  language: v.language,
  remarks: v.remarks,
  probableDate: v.eventDate ? istMidnight(v.eventDate) : null,
  pincode: v.pincode ?? '',
  district: v.district ?? '',
  enquiryDate: now,
  status: nextStatus('New', v.status),
  createdByName: botName,
});

const hasText = (haystack, needle) => String(haystack ?? '').toLowerCase().includes(String(needle).toLowerCase());

/**
 * What an upsert changes on an existing lead, and only ever by adding. Returns { set, changed: [field names] }.
 *   name, location, language, probable date: filled only when the lead has none (staff edits are never overwritten);
 *   remarks: added to the end, once (the same text again changes nothing);
 *   status: raised along the pipeline, never lowered.
 * The source, origin, phone and enquiry date of an existing lead are left alone.
 */
export const leadUpdates = (lead, v) => {
  const set = {};
  if (v.name && (!lead.name || lead.name === UNKNOWN_NAME)) set.name = v.name;
  if (v.location && !lead.location) set.location = v.location;
  if (v.language && !lead.language) set.language = v.language;
  if (v.eventDate && !lead.probableDate) set.probableDate = istMidnight(v.eventDate);
  if (v.pincode && !lead.pincode) set.pincode = v.pincode;
  if (v.district && !lead.district) set.district = v.district;
  if (v.remarks && !hasText(lead.remarks, v.remarks)) set.remarks = lead.remarks ? `${lead.remarks}\n${v.remarks}` : v.remarks;
  const status = nextStatus(lead.status, v.status);
  if (status !== (lead.status ?? 'New')) set.status = status;
  return { set, changed: Object.keys(set) };
};
