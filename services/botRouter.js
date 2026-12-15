// The router — the database side (the rules: utils/botRouter.js, a pure function; the spec: plans/router-spec-ads-number.md v0.3).
// routeLead: finds the lead, reopens a returning Lost lead, looks up the pincode, asks the pure function who handles it, saves the decision on
// the lead, and creates the handover when the route needs one (one open handover per lead and reason, so a bot that forgets cannot lose it).
// It never sends, quotes, holds a date or books anything. A settings failure is not an error: it answers sales / settings_unavailable.
import mongoose from 'mongoose';
import Lead from '../models/Lead.js';
import { phoneSuffixFilter } from '../utils/phone.js';
import { istDayKey, todayIst } from '../utils/istDate.js';
import { effectiveMode, leadSalesMode } from '../utils/agentSettings.js';
import { decideRoute, validateRouteInput } from '../utils/botRouter.js';
import { buildSummary } from '../utils/agentHandovers.js';
import { loadAgentSettings } from './agentSettings.js';
import { findServiceArea } from './serviceAreas.js';
import { createHandover, openHandoverOf } from './agentHandovers.js';
import { noteReturningLead, reopenLostLead } from './botLeads.js';

const findLead = async ({ leadId, phone }) => {
  if (leadId) return mongoose.isValidObjectId(leadId) ? Lead.findById(leadId) : null;
  return Lead.findOne(phoneSuffixFilter(phone)).sort({ createdAt: 1 });
};

/**
 * body: the request of POST /api/bot/route. botName: the bot client's name (for the timeline and the lead's trail).
 * Returns { ok: true, answer (the response body), audit: { settingsFailed, reopened, handoverCreated, handoverId, leadId } }
 * or { ok: false, status, errors }.
 */
export const routeLead = async (body, botName, today = todayIst()) => {
  const check = validateRouteInput(body);
  if (!check.ok) return { ok: false, status: 400, errors: check.errors };
  const input = check.value;

  let lead = await findLead(input);
  if (!lead) return { ok: false, status: 404, errors: ['Lead not found. Call leads/upsert first.'] };
  const originalStatus = lead.status;
  const by = `AI agent (${botName})`;

  let settings = null;
  let settingsFailed = false;
  try {
    settings = (await loadAgentSettings()).settings;
  } catch (err) {
    settingsFailed = true;
    console.error('[router] settings could not be read:', err?.message || err);
  }

  // The reopen rule (only for a message from the customer): Lost -> reopened; Converted and a pending Lost request -> sales is told.
  let reopened = { reopened: false, previousStatus: null, lostReason: null };
  const extraHandovers = []; // handovers the server made for the returning customer (each one is audited by the caller)
  if (input.trigger === 'inbound_message') {
    if (originalStatus === 'Lost') {
      const r = await reopenLostLead(lead._id, by);
      reopened = { reopened: r.reopened, previousStatus: r.previousStatus, lostReason: r.lostReason };
      lead = r.lead ?? lead;
      if (r.reopened && r.handover) extraHandovers.push({ id: r.handover.id, reason: 'returning_lead', created: true });
    } else if (originalStatus === 'Converted' || originalStatus === 'Pending Lost Approval') {
      const n = await noteReturningLead(lead, originalStatus === 'Converted' ? 'converted' : 'pending_lost', by);
      if (n?.created) extraHandovers.push({ id: n.handover.id, reason: 'returning_lead', created: true });
    }
  }

  const area = settings && input.pincode ? await findServiceArea(input.pincode) : null;
  const decision = decideRoute({ today, leadStatus: originalStatus, input, settings, area });

  // Save the decision on the lead; blank fields are filled, filled ones are never overwritten.
  const set = { agentRoute: { route: decision.route, reason: decision.reason, windowDays: decision.windowDays, daysAhead: decision.daysAhead, decidedAt: new Date() } };
  if (decision.market) set.agentMarket = decision.market;
  if (input.pincode && !lead.pincode) set.pincode = input.pincode;
  if (input.district && !lead.district) set.district = input.district;
  if (input.language && !lead.language) set.language = input.language;
  if (input.city && !lead.location) set.location = input.city;
  await Lead.updateOne({ _id: lead._id }, { $set: set });
  lead = await Lead.findById(lead._id);

  // The handover, made by the server so it cannot be forgotten.
  const notes = [...decision.notes];
  let handover = { required: false, reason: null, id: null, created: false };
  if (decision.handoverReason) {
    const made = await createHandover({
      lead,
      reason: decision.handoverReason,
      summary: buildSummary({
        reason: decision.handoverReason,
        routeReason: decision.reason,
        daysAhead: input.eventDate ? decision.daysAhead : null,
        windowDays: decision.windowDays,
        eventDate: input.eventDate,
        market: decision.market,
        city: input.city,
        pincode: input.pincode,
        language: input.language || lead.language,
      }),
      market: decision.market,
      by,
      today,
    });
    // A handover the server opened a moment ago for the returning customer (same lead and reason) counts as created by this call.
    const justOpened = made.ok ? extraHandovers.findIndex((h) => h.id === made.handover.id) : -1;
    if (justOpened >= 0) extraHandovers.splice(justOpened, 1);
    handover = { required: true, reason: decision.handoverReason, id: made.ok ? made.handover.id : null, created: made.ok ? made.created || justOpened >= 0 : false };
  }
  if (settings) {
    // Option B: only a lead with no market at all (none decided now, none on the lead) follows marketlessLeadMode (manual by default, so
    // 'mode_manual' as before). Every other case is exactly as before Option B.
    const noMarket = !decision.market && !lead.agentMarket;
    const mode = noMarket ? leadSalesMode(settings, '') : effectiveMode(settings, 'sales', decision.market);
    if (mode === 'manual') notes.push('mode_manual');
  }
  const open = await openHandoverOf(lead._id);
  if (open?.status === 'assigned') notes.push('handover_assigned_bot_paused');

  const answer = {
    route: decision.route,
    reason: decision.reason,
    market: decision.market,
    windowDays: decision.windowDays,
    daysAhead: decision.daysAhead,
    handover,
    reopened: reopened.reopened,
    previousStatus: reopened.previousStatus,
    lostReason: reopened.lostReason,
    notes,
    lead: { id: String(lead._id), status: lead.status, agentMarket: lead.agentMarket ?? '' },
  };
  return {
    ok: true,
    answer,
    audit: {
      leadId: String(lead._id),
      settingsFailed,
      reopened: reopened.reopened,
      handoverCreated: handover.created,
      handoverId: handover.id,
      handoverReason: handover.reason,
      extraHandovers,
      today,
      eventDay: input.eventDate || (lead.probableDate ? istDayKey(lead.probableDate) : ''),
    },
  };
};
