// The router: who handles a lead's next step (the AI, the AI on an existing quote, the sales team, the sales team for a custom package),
// or what the AI must ask first (the location, the date). A PURE function: no database, no clock (today is passed in, as an Indian-time
// 'YYYY-MM-DD'). The database side is services/botRouter.js; the rules and examples are plans/router-spec-ads-number.md (v0.3).
// It wraps bookingRoute (utils/bookingWindow.js) for the window and the grandfather rule and adds location, lead status and flags.
import { MARKETS, windowDaysFor } from './agentSettings.js';
import { bookingRoute, daysBetween } from './bookingWindow.js';
import { addDays, istDayKey } from './istDate.js';
import { botPhone } from './botLeads.js';

export const ROUTES = ['ask_location', 'ask_date', 'ai', 'ai_on_existing_quote', 'sales', 'outside_area'];
export const FLAGS = ['asked_for_person', 'complaint'];
export const TRIGGERS = ['inbound_message', 'recheck'];
export const LANGUAGES = ['en', 'ml', 'ta', 'kn', 'te', 'hi'];
// no_price (Phase B): the CRM holds no price for the package at the venue, so the quote engine hands the lead to sales.
export const HANDOVER_REASONS = ['short_notice', 'outside_area', 'asked_for_person', 'complaint', 'returning_lead', 'other', 'no_price'];
export const ROUTE_REASONS = [
  'missing_location', 'missing_date', 'past_date_check', 'inside_ai_window', 'quote_made_inside_window', 'short_notice',
  'short_notice_quote_expired_or_changed', 'past_date', 'outside_area', 'kerala_team', 'returning_converted', 'asked_for_person',
  'complaint', 'settings_unavailable',
];

const PINCODE = /^[1-8]\d{5}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const text = (v, max) => String(v ?? '').trim().slice(0, max);
const isRealDay = (s) => DAY.test(s) && daysBetween(s, s) === 0;
const OBJECT_ID = /^[a-f\d]{24}$/i;

// The city as the customer wrote it, to a market. Only used when no market and no pincode were given. A city that is not here is "another
// city" (outside_area): the safe answer is a person, never a guess.
const CITY_WORDS = {
  bangalore: ['bangalore', 'bengaluru', 'bangaluru'],
  chennai: ['chennai', 'madras'],
  kerala: ['kerala', 'kochi', 'cochin', 'ernakulam', 'thiruvananthapuram', 'trivandrum', 'kozhikode', 'calicut', 'thrissur', 'kannur', 'kollam', 'malappuram', 'palakkad', 'alappuzha', 'kottayam'],
};
export const marketOfCity = (city) => {
  const t = String(city ?? '').toLowerCase();
  if (!t.trim()) return '';
  for (const [market, words] of Object.entries(CITY_WORDS)) if (words.some((w) => t.includes(w))) return market;
  return 'other';
};

/** Checks the body of POST /api/bot/route: { ok, value, errors }. A malformed pincode is not an error: it is kept as '' (treated as missing). */
export const validateRouteInput = (body = {}) => {
  const errors = [];
  const leadId = body.leadId == null || body.leadId === '' ? '' : String(body.leadId);
  if (leadId && !OBJECT_ID.test(leadId)) errors.push('"leadId" is not a valid id.');
  const phoneRaw = body.phone == null || body.phone === '' ? '' : body.phone;
  const phone = phoneRaw ? botPhone(phoneRaw) : '';
  if (phoneRaw && !phone) errors.push('"phone" must be an Indian mobile number (10 digits, with or without +91).');
  if (!leadId && !phoneRaw) errors.push('Give "leadId" or "phone".');

  const market = body.market == null || body.market === '' ? '' : String(body.market).toLowerCase();
  if (market && !MARKETS.includes(market)) errors.push(`"market" must be one of ${MARKETS.join(', ')}.`);
  const eventDate = body.eventDate == null || body.eventDate === '' ? '' : String(body.eventDate);
  if (eventDate && !isRealDay(eventDate)) errors.push('"eventDate" must be a real date as YYYY-MM-DD.');
  const language = body.language == null || body.language === '' ? '' : String(body.language).toLowerCase();
  if (language && !LANGUAGES.includes(language)) errors.push(`"language" must be one of ${LANGUAGES.join(', ')}.`);

  let flags = [];
  if (body.flags != null) {
    if (!Array.isArray(body.flags) || body.flags.some((f) => !FLAGS.includes(f))) errors.push(`"flags" may only hold ${FLAGS.join(', ')}.`);
    else flags = [...new Set(body.flags)];
  }
  const trigger = body.trigger == null || body.trigger === '' ? 'inbound_message' : String(body.trigger);
  if (!TRIGGERS.includes(trigger)) errors.push(`"trigger" must be one of ${TRIGGERS.join(', ')}.`);

  let existingQuote = null;
  if (body.existingQuote != null) {
    const q = body.existingQuote;
    const issued = q && typeof q === 'object' ? new Date(q.issuedAt) : null;
    if (!q || typeof q !== 'object' || !q.issuedAt || Number.isNaN(issued?.getTime())) errors.push('"existingQuote.issuedAt" must be an ISO time.');
    else if (!isRealDay(String(q.forDate ?? ''))) errors.push('"existingQuote.forDate" must be a real date as YYYY-MM-DD.');
    else existingQuote = { issuedAt: String(q.issuedAt), forDate: String(q.forDate), changed: q.changed === true };
  }
  if (body.pastDateChecked != null && typeof body.pastDateChecked !== 'boolean') errors.push('"pastDateChecked" must be true or false.');

  const pin = text(body.pincode, 12);
  if (errors.length) return { ok: false, value: null, errors };
  return {
    ok: true,
    errors: [],
    value: {
      leadId,
      phone,
      market,
      city: text(body.city, 120),
      pincode: PINCODE.test(pin) ? pin : '',
      pincodeGiven: Boolean(pin),
      district: text(body.district, 120),
      eventDate,
      language,
      existingQuote,
      flags,
      trigger,
      pastDateChecked: body.pastDateChecked === true,
    },
  };
};

/** The lead's status against the reopen rule (spec section 7), for an inbound customer message only. */
export const returningRule = (status, trigger) => {
  if (trigger !== 'inbound_message') return null;
  if (status === 'Lost') return 'reopen';
  if (status === 'Pending Lost Approval') return 'pending_lost';
  if (status === 'Converted') return 'converted';
  return null;
};

/** The bot's quote as bookingRoute wants it: valid for `validityDays` after the Indian day it was made. */
export const quoteForRoute = (q, validityDays) => {
  if (!q) return null;
  const issued = new Date(q.issuedAt);
  if (Number.isNaN(issued.getTime())) return null;
  const issuedOn = istDayKey(issued);
  return { issuedOn, validUntil: addDays(issuedOn, validityDays), eventDate: q.forDate, changed: q.changed === true };
};

const HANDOVER_OF = {
  short_notice: 'short_notice',
  short_notice_quote_expired_or_changed: 'short_notice',
  past_date: 'short_notice',
  outside_area: 'outside_area',
  kerala_team: 'other',
  returning_converted: 'returning_lead',
  asked_for_person: 'asked_for_person',
  complaint: 'complaint',
  settings_unavailable: 'other',
};

const result = (route, reason, extra = {}) => ({
  route,
  reason,
  market: extra.market ?? '',
  windowDays: extra.windowDays ?? null,
  daysAhead: extra.daysAhead ?? null,
  handoverReason: route === 'sales' || route === 'outside_area' ? HANDOVER_OF[reason] ?? 'other' : null,
  notes: extra.notes ?? [],
  returning: extra.returning ?? null,
});

/**
 * The decision. Inputs:
 *   today       'YYYY-MM-DD' in Indian time
 *   leadStatus  the lead's status BEFORE any reopen (the service reopens a Lost lead and the answer here is for the reopened lead)
 *   input       the validated body (validateRouteInput(...).value)
 *   settings    the agent settings, or null when they could not be read
 *   area        the ServiceArea row found for input.pincode ({ market, ... }), or null when there is none (the database lookup is the caller's)
 * Returns { route, reason, market, windowDays, daysAhead, handoverReason, notes, returning }. The first rule that fires wins.
 */
export const decideRoute = ({ today, leadStatus = 'New', input, settings, area = null }) => {
  const notes = [];
  const returning = returningRule(leadStatus, input.trigger);
  const flags = input.flags ?? [];
  const base = { returning, notes };

  // 1. a person asked for / a complaint: a person always wins (this also beats "returning customer")
  if (flags.includes('complaint')) return result('sales', 'complaint', { ...base, market: input.market });
  if (flags.includes('asked_for_person')) return result('sales', 'asked_for_person', { ...base, market: input.market });
  // 2. a customer who already booked writes again: sales decides, the AI quotes nothing
  if (returning === 'converted') return result('sales', 'returning_converted', { ...base, market: input.market });
  // 3. no settings, no guessing
  if (!settings) return result('sales', 'settings_unavailable', { ...base, market: input.market });

  // 4. where is the wedding?
  let market = '';
  let locationMissing = false;
  if (input.pincode) {
    if (!area) return result('outside_area', 'outside_area', { ...base, market: input.market, daysAhead: daysBetween(today, input.eventDate) });
    market = area.market;
    if (input.market && input.market !== market) notes.push('pincode_overrode_city');
    else if (!input.market && input.city) {
      const said = marketOfCity(input.city);
      if (said && said !== 'other' && said !== market) notes.push('city_pincode_mismatch');
    }
  } else if (input.market) {
    market = input.market;
  } else if (input.city) {
    const said = marketOfCity(input.city);
    if (said === 'other') return result('outside_area', 'outside_area', { ...base, daysAhead: daysBetween(today, input.eventDate) });
    market = said;
  } else {
    locationMissing = true;
  }
  if (market === 'kerala') return result('sales', 'kerala_team', { ...base, market, daysAhead: daysBetween(today, input.eventDate) });
  if (market && !MARKETS.includes(market)) return result('outside_area', 'outside_area', { ...base, daysAhead: daysBetween(today, input.eventDate) });

  // 5. when is it?
  const daysAhead = daysBetween(today, input.eventDate);
  if (daysAhead == null) {
    return locationMissing ? result('ask_location', 'missing_location', { ...base, market }) : result('ask_date', 'missing_date', { ...base, market });
  }
  if (daysAhead < 0) {
    return input.pastDateChecked
      ? result('sales', 'past_date', { ...base, market, daysAhead })
      : result('ask_date', 'past_date_check', { ...base, market, daysAhead });
  }
  if (locationMissing) {
    // The market is not known, so neither is its window. A date inside the smallest window is inside every window: sales collects the rest.
    const smallest = Math.min(...MARKETS.map((m) => windowDaysFor(settings, m)));
    if (daysAhead < smallest) {
      notes.push('location_missing_short_notice');
      return result('sales', 'short_notice', { ...base, windowDays: smallest, daysAhead });
    }
    return result('ask_location', 'missing_location', { ...base, daysAhead });
  }

  // 6. the window (utils/bookingWindow.js: the booking rule and the grandfathered quote)
  const windowDays = windowDaysFor(settings, market);
  const quote = quoteForRoute(input.existingQuote, settings.quoteValidityDays ?? 3);
  const r = bookingRoute({ eventDate: input.eventDate, today, windowDays, quote });
  return result(r.route, r.reason, { ...base, market, windowDays, daysAhead: r.daysAhead });
};
