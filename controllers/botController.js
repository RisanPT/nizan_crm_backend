import { loginBot } from '../services/agentBotClients.js';
import { raiseAlert } from '../services/agentAlerts.js';
import { recordAudit } from '../services/agentAudit.js';
import { upsertBotLead } from '../services/botLeads.js';
import { checkBotAvailability } from '../services/botAvailability.js';
import { ipOf } from '../utils/agentAudit.js';
import { botActor, loginIpLimiter, loginLimiter, tooMany } from '../middleware/botAuthMiddleware.js';

const refuse = (res, r) => res.status(r.status ?? 400).json({ message: r.errors.join(' '), errors: r.errors });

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

// @route POST /api/bot/leads/upsert — body { phone, name?, source, market?, location?, eventDate?, language?, remarks?, externalId? } -> { lead, created }
export const upsertLead = async (req, res) => {
  const r = await upsertBotLead(req.body ?? {}, `AI bot (${req.botClient.name})`);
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
  return r.ok ? res.json({ lead: r.lead, created: r.created }) : refuse(res, r);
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
