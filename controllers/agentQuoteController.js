import { expireQuote, listQuotablePackages, listQuotes } from '../services/agentQuotes.js';
import { auditStaff, refuse } from './agentStaffHelpers.js';

// @route GET /api/agent-quotes?status=&market=&leadId=&limit=&before= — { items, counts: { draft, sent, expired, superseded, accepted } }
export const getQuotes = async (req, res) => {
  res.json(await listQuotes(req.query));
};

// @route GET /api/agent-quotes/packages — { items: [{ id, name, advanceAmount, districtPriceCount, regionPriceCount, allowed }] }
export const getQuotablePackages = async (req, res) => {
  res.json(await listQuotablePackages());
};

// @route POST /api/agent-quotes/:id/expire — body { reason? }: ends a live quote now. It never sends anything.
export const expire = async (req, res) => {
  const r = await expireQuote(req.params.id, req.user, req.body?.reason);
  const why = String(req.body?.reason ?? '').trim();
  await auditStaff(req, {
    action: 'quote.expire',
    targetType: 'quote',
    targetId: req.params.id,
    r,
    okSummary: r.ok ? `Expired the quote ${r.quote.packageName} for ${r.quote.eventDate} (lead ${r.quote.leadId})${why ? ` (reason: ${why.slice(0, 200)})` : ''}` : '',
  });
  return r.ok ? res.json(r.quote) : refuse(res, r);
};
