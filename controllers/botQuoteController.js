// Phase B bot routes (mounted in routes/botRoutes.js): quotes and the agent config. Every call is written to the audit log, refusals too.
import { createBotQuote, getQuote } from '../services/agentQuotes.js';
import { loadAgentSettings } from '../services/agentSettings.js';
import { recordAudit } from '../services/agentAudit.js';
import { ipOf } from '../utils/agentAudit.js';
import { botConfigOf, validateConfigQuery } from '../utils/agentBotConfig.js';
import { botActor } from '../middleware/botAuthMiddleware.js';

const refuse = (res, r) => res.status(r.status ?? 400).json({ message: r.errors.join(' '), errors: r.errors, ...(r.code ? { code: r.code } : {}) });

// @route POST /api/bot/quotes (scope quotes:write; 423 while the sales agent is stopped)
//   body { leadId, packageId | packageName, eventDate: 'YYYY-MM-DD', venue: { pincode, city? }, market?, customPackage?, note? }
//   201 { issued: true, quote, superseded: [ids] }                       a draft quote at the CRM's price (nothing is sent, no date is held)
//   200 { issued: false, reason, handover: { id, reason, created }, quote: null }   outside_area | custom_package | short_notice | no_price
//   409 QUOTES_DISABLED (quotesEnabled off for the market, the default) | AGENT_MODE_MANUAL | BOT_PAUSED; 400; 404
export const postQuote = async (req, res) => {
  const r = await createBotQuote(req.body ?? {}, req.botClient);
  const q = r.quote;
  await recordAudit({
    ...botActor(req.botClient),
    action: 'bot.quotes.create',
    targetType: r.ok && r.issued ? 'quote' : 'lead',
    targetId: r.ok && r.issued ? q.id : String(req.body?.leadId ?? ''),
    summary: !r.ok
      ? `Refused: ${r.errors.join(' ')}`
      : r.issued
        ? `Quote ${q.packageName} for ${q.eventDate} (${q.market}, ${q.venue.zone}): ${q.currency} ${q.total}, advance ${q.advance}, valid until ${q.validUntil}${r.superseded.length ? `; superseded ${r.superseded.length}` : ''}`
        : `No quote (${r.reason}): ${r.handover.created ? 'opened' : 'updated'} the ${r.handover.reason} handover`,
    result: r.ok ? 'ok' : 'refused',
    ip: ipOf(req),
    details: r.ok
      ? r.issued
        ? { leadId: q.leadId, packageId: q.packageId, total: q.total, advance: q.advance, priceSource: q.priceSource, windowAtQuote: q.windowAtQuote, windowDays: q.windowDays, superseded: r.superseded }
        : { reason: r.reason, handoverId: r.handover.id, market: r.market }
      : r.code ? { code: r.code } : null,
  });
  if (!r.ok) return refuse(res, r);
  if (r.issued) return res.status(201).json({ issued: true, quote: q, superseded: r.superseded });
  return res.json({ issued: false, reason: r.reason, handover: r.handover, quote: null });
};

// @route GET /api/bot/quotes/:id (scope quotes:write) — the quote with its effective status, `bookable` and `routeQuote`.
export const getBotQuote = async (req, res) => {
  const r = await getQuote(req.params.id);
  await recordAudit({
    ...botActor(req.botClient),
    action: 'bot.quotes.read',
    targetType: 'quote',
    targetId: String(req.params.id ?? ''),
    summary: r.ok ? `Read the quote (${r.quote.status})` : `Refused: ${r.errors.join(' ')}`,
    result: r.ok ? 'ok' : 'refused',
    ip: ipOf(req),
  });
  return r.ok ? res.json(r.quote) : refuse(res, r);
};

// @route GET /api/bot/agent-config?market= (scope settings:read) — { market, model, effort, enabledLanguages, mode, quotesEnabled, sendEnabled, stopped }.
// Answers while stopped too (mode manual, both switches false), so the service knows to stand still.
export const getAgentConfig = async (req, res) => {
  const check = validateConfigQuery(req.query);
  const r = check.ok ? { ok: true, config: botConfigOf((await loadAgentSettings()).settings, check.market) } : { ok: false, status: 400, errors: check.errors };
  await recordAudit({
    ...botActor(req.botClient),
    action: 'bot.agent_config.read',
    targetType: 'agent_settings',
    targetId: 'main',
    summary: r.ok ? `Read the ${r.config.market} config (mode ${r.config.mode}, quotes ${r.config.quotesEnabled ? 'on' : 'off'}, send ${r.config.sendEnabled ? 'on' : 'off'})` : `Refused: ${r.errors.join(' ')}`,
    result: r.ok ? 'ok' : 'refused',
    ip: ipOf(req),
  });
  return r.ok ? res.json(r.config) : refuse(res, r);
};
