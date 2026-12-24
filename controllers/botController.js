import { loginBot } from '../services/agentBotClients.js';
import { raiseAlert } from '../services/agentAlerts.js';
import { recordAudit } from '../services/agentAudit.js';
import { upsertBotLead } from '../services/botLeads.js';
import { checkBotAvailability } from '../services/botAvailability.js';
import { routeLead } from '../services/botRouter.js';
import { createHandover } from '../services/agentHandovers.js';
import { leadHistory, postBotMessage } from '../services/agentMessages.js';
import Lead from '../models/Lead.js';
import { ipOf } from '../utils/agentAudit.js';
import { validateBotHandover } from '../utils/agentHandovers.js';
import { botActor, loginIpLimiter, loginLimiter, tooMany } from '../middleware/botAuthMiddleware.js';

const refuse = (res, r) => res.status(r.status ?? 400).json({ message: r.errors.join(' '), errors: r.errors, ...(r.code ? { code: r.code } : {}) });

// The server made a handover itself (a route that needs one, a returning lead): written as the system's own action.
const auditHandoverCreated = (req, h) =>
  recordAudit({
    actorType: 'system',
    actorName: 'Router',
    action: 'handover.create',
    targetType: 'handover',
    targetId: String(h.id ?? ''),
    summary: `Handover ${h.reason} opened for lead ${h.leadId ?? ''} (made by the server, on the call of bot "${req.botClient.name}")`,
    ip: ipOf(req),
  });

// @route POST /api/bot/login — body { clientId, secret } -> { token, expiresInSeconds }. Limited per client id (and, more loosely, per address).
export const login = async (req, res) => {
  const clientId = String(req.body?.clientId ?? '').slice(0, 64);
  const ip = ipOf(req);
  const hit = loginLimiter.hit(clientId);
  const hitIp = loginIpLimiter.hit(ip);
  if (!hit.allowed || !hitIp.allowed) {
    await recordAudit({ actorType: 'bot', actorId: clientId, action: 'bot.login', summary: 'Refused: too many login tries', result: 'refused', ip });
    return tooMany(res, hit.allowed ? hitIp : hit);
  }
  const r = await loginBot(clientId, req.body?.secret);
  await recordAudit({
    actorType: 'bot',
    actorId: clientId,
    actorName: r.client?.name ?? '',
    action: 'bot.login',
    summary: r.ok ? 'Bot signed in' : 'Refused: wrong client or secret',
    result: r.ok ? 'ok' : 'refused',
    ip,
  });
  if (!r.ok) return res.status(401).json({ message: 'Invalid client or secret.' });
  return res.json({ token: r.token, expiresInSeconds: r.expiresInSeconds });
};

// @route POST /api/bot/leads/upsert — body { phone, name?, source, market?, location?, eventDate?, language?, remarks?, externalId?, pincode?, district?,
//   notBookedReason? } -> { lead, created, reopened, previousStatus, lostReason }. A Lost lead that writes again is reopened (Contacted), sales is told.
export const upsertLead = async (req, res) => {
  const r = await upsertBotLead(req.body ?? {}, `AI bot (${req.botClient.name})`, String(req.botClient._id));
  await recordAudit({
    ...botActor(req.botClient),
    action: 'bot.leads.upsert',
    targetType: 'lead',
    targetId: r.ok ? r.lead.id : '',
    summary: r.ok
      ? `${r.created ? 'Created' : r.changed.length ? `Updated (${r.changed.join(', ')})` : 'No change to'} lead ${r.lead.phone}${r.externalId ? ` [${r.externalId}]` : ''}`
      : `Refused: ${r.errors.join(' ')}`,
    result: r.ok ? 'ok' : 'refused',
    ip: ipOf(req),
    details: r.ok ? { created: r.created, changed: r.changed, market: r.market, externalId: r.externalId } : null,
  });
  if (r.ok && r.reopened) {
    await recordAudit({
      ...botActor(req.botClient),
      action: 'bot.leads.reopen',
      targetType: 'lead',
      targetId: r.lead.id,
      summary: `Reopened a Lost lead (${r.previousStatus} -> ${r.lead.status}) because the customer wrote again`,
      ip: ipOf(req),
    });
  }
  if (r.ok && r.handoverCreated && r.handover) await auditHandoverCreated(req, { id: r.handover.id, reason: 'returning_lead', leadId: r.lead.id });
  return r.ok ? res.json({ lead: r.lead, created: r.created, reopened: r.reopened, previousStatus: r.previousStatus, lostReason: r.lostReason }) : refuse(res, r);
};

// @route GET /api/bot/availability?date=YYYY-MM-DD&district=&market= -> { date, bookable, reason, freeCapacity, route }. Read-only.
export const getAvailability = async (req, res) => {
  const r = await checkBotAvailability(req.query);
  const a = r.availability;
  await recordAudit({
    ...botActor(req.botClient),
    action: 'bot.availability.read',
    targetType: 'date',
    targetId: String(req.query.date ?? ''),
    summary: r.ok
      ? `${a.date || 'no date'} (${r.market}${req.query.district ? `, ${String(req.query.district).slice(0, 60)}` : ''}): ${a.route}, ${a.bookable ? 'bookable' : `not bookable (${a.reason})`}`
      : `Refused: ${r.errors.join(' ')}`,
    result: r.ok ? 'ok' : 'refused',
    ip: ipOf(req),
  });
  return r.ok ? res.json(a) : refuse(res, r);
};

// @route POST /api/bot/alerts — body { kind, severity, title, detail, market?, leadId?, bookingId? } -> the alert. Works even while stopped.
export const postAlert = async (req, res) => {
  const r = await raiseAlert(req.body ?? {}, `AI bot (${req.botClient.name})`, req.botClient._id);
  await recordAudit({
    ...botActor(req.botClient),
    action: 'bot.alerts.raise',
    targetType: 'agent_alert',
    targetId: r.ok ? r.alert.id : '',
    summary: r.ok ? `Raised ${r.alert.severity} ${r.alert.kind} alert "${r.alert.title}"` : `Refused: ${r.errors.join(' ')}`,
    result: r.ok ? 'ok' : 'refused',
    ip: ipOf(req),
  });
  return r.ok ? res.status(201).json(r.alert) : refuse(res, r);
};

// @route POST /api/bot/route — the router decision (plans/router-spec-ads-number.md). Never sends, quotes or books. 423 while stopped.
export const decideRoute = async (req, res) => {
  const r = await routeLead(req.body ?? {}, req.botClient.name);
  if (!r.ok) {
    await recordAudit({
      ...botActor(req.botClient),
      action: 'bot.route.decide',
      targetType: 'lead',
      targetId: String(req.body?.leadId ?? ''),
      summary: `Refused: ${r.errors.join(' ')}`,
      result: 'refused',
      ip: ipOf(req),
    });
    return refuse(res, r);
  }
  const a = r.answer;
  await recordAudit({
    ...botActor(req.botClient),
    action: 'bot.route.decide',
    targetType: 'lead',
    targetId: r.audit.leadId,
    summary: `${a.market || 'no market'}: ${a.route} (${a.reason})${a.daysAhead != null ? `, ${a.daysAhead} days ahead` : ''}${a.windowDays != null ? `, window ${a.windowDays}` : ''}${r.audit.settingsFailed ? ' - the settings could not be read' : ''}`,
    result: r.audit.settingsFailed ? 'error' : 'ok',
    ip: ipOf(req),
    details: { route: a.route, reason: a.reason, market: a.market, windowDays: a.windowDays, daysAhead: a.daysAhead, handover: a.handover.reason, notes: a.notes, today: r.audit.today },
  });
  if (a.reopened) {
    await recordAudit({
      ...botActor(req.botClient),
      action: 'bot.leads.reopen',
      targetType: 'lead',
      targetId: r.audit.leadId,
      summary: `Reopened a Lost lead (${a.previousStatus} -> ${a.lead.status}) because the customer wrote again`,
      ip: ipOf(req),
    });
  }
  for (const h of r.audit.extraHandovers ?? []) await auditHandoverCreated(req, { ...h, leadId: r.audit.leadId });
  if (a.handover.created) await auditHandoverCreated(req, { id: a.handover.id, reason: a.handover.reason, leadId: r.audit.leadId });
  return res.json(a);
};

// @route GET /api/bot/leads/:id/history — the lead, its latest messages and handovers, for the chat agent. Read-only.
export const getLeadHistory = async (req, res) => {
  const r = await leadHistory(req.params.id);
  await recordAudit({
    ...botActor(req.botClient),
    action: 'bot.leads.history',
    targetType: 'lead',
    targetId: String(req.params.id ?? ''),
    summary: r.ok ? `Read the history (${r.history.messages.length} messages, ${r.history.handovers.length} handovers)` : `Refused: ${r.errors.join(' ')}`,
    result: r.ok ? 'ok' : 'refused',
    ip: ipOf(req),
  });
  return r.ok ? res.json(r.history) : refuse(res, r);
};

// @route POST /api/bot/handovers — body { leadId, reason, summary, market? } -> 201 { handover, created: true } or 200 { handover, created: false }.
// Works while stopped, like alerts.
export const postHandover = async (req, res) => {
  const check = validateBotHandover(req.body ?? {});
  let r;
  if (!check.ok) r = { ok: false, status: 400, errors: check.errors };
  else {
    const lead = await Lead.findById(check.value.leadId);
    r = lead
      ? await createHandover({ lead, reason: check.value.reason, summary: check.value.summary, market: check.value.market, by: `AI agent (${req.botClient.name})` })
      : { ok: false, status: 404, errors: ['Lead not found.'] };
  }
  await recordAudit({
    ...botActor(req.botClient),
    action: 'bot.handovers.create',
    targetType: 'handover',
    targetId: r.ok ? r.handover.id : '',
    summary: r.ok ? `${r.created ? 'Opened' : 'Updated the open'} ${r.handover.reason} handover` : `Refused: ${r.errors.join(' ')}`,
    result: r.ok ? 'ok' : 'refused',
    ip: ipOf(req),
  });
  return r.ok ? res.status(r.created ? 201 : 200).json({ handover: r.handover, created: r.created }) : refuse(res, r);
};

// @route POST /api/bot/messages — body { leadId, direction: 'inbound' | 'outbound_draft', text, language?, externalId? }.
// An inbound message is ALWAYS stored (even while stopped). A draft is refused (423 / 409) while stopped, in manual mode, or paused by a person.
// Nothing is ever sent to a customer. The audit summary never holds the message text.
// Phase B: direction 'outbound_sent' (+ providerMessageId, draftId?, sentAt?) RECORDS a message the agent service already sent; it is
// refused with 409 SEND_DISABLED unless the lead's market has sendEnabled on (services/agentSentMessages.js). The CRM still sends nothing.
export const postMessage = async (req, res) => {
  const r = await postBotMessage(req.body ?? {}, req.botClient);
  const direction = r.direction ?? req.body?.direction;
  const sent = direction === 'outbound_sent';
  await recordAudit({
    ...botActor(req.botClient),
    action: sent ? 'bot.messages.sent' : direction === 'outbound_draft' ? 'bot.messages.draft' : 'bot.messages.inbound',
    targetType: 'message',
    targetId: r.ok ? r.message.id : '',
    summary: r.ok
      ? `${sent ? 'Recorded a message the agent service sent' : `Stored ${direction === 'inbound' ? (r.message.voiceNote ? `an inbound voice note (${r.message.voiceNote.transcribed ? 'transcribed' : 'not transcribed'})` : 'an inbound message') : 'a draft'}`} for lead ${r.message.leadId}${r.created ? '' : ' (repeat, nothing new)'}${sent && r.details?.stopped ? ' - while the sales agent was stopped' : ''}`
      : `Refused: ${r.errors.join(' ')}`,
    result: r.ok ? 'ok' : 'refused',
    ip: ipOf(req),
    ...(sent && r.ok ? { details: { providerMessageId: r.message.providerMessageId, draftId: r.message.draftId, sentAt: r.message.sentAt, ...(r.details ?? {}) } } : {}),
  });
  return r.ok ? res.status(r.created ? 201 : 200).json({ message: r.message, created: r.created }) : refuse(res, r);
};
