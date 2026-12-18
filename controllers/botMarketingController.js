// The marketing bot's routes (mounted in routes/botRoutes.js under /marketing): read briefs, claim one, post its ad drafts, or give it back.
// OFF by default: 423 AGENT_STOPPED while the marketing agent is stopped, then 409 MARKETING_OFF unless marketingMode is 'drafts'
// (giving a brief back as failed always works). Every call is audited, refusals too. Nothing goes to Meta; nothing is published.
import { botListBriefs, claimBrief, failBrief, postDrafts } from '../services/agentMarketing.js';
import { loadAgentSettings } from '../services/agentSettings.js';
import { recordAudit } from '../services/agentAudit.js';
import { ipOf } from '../utils/agentAudit.js';
import { botActor } from '../middleware/botAuthMiddleware.js';

const refuse = (res, r) => res.status(r.status ?? 400).json({ message: r.errors.join(' '), errors: r.errors, ...(r.code ? { code: r.code } : {}) });

const audit = (req, action, r, okSummary, targetId = req.params?.id) =>
  recordAudit({
    ...botActor(req.botClient),
    action,
    targetType: 'ad_brief',
    targetId: String(targetId ?? ''),
    summary: r.ok ? okSummary : `Refused: ${r.errors.join(' ')}`,
    result: r.ok ? 'ok' : 'refused',
    ip: ipOf(req),
    ...(r.ok || !r.code ? {} : { details: { code: r.code } }),
  });

/** Refuses (409 MARKETING_OFF) unless the marketing mode is 'drafts'. `action` names the audit entry of the refusal. */
export const marketingDraftsOn = (action) => async (req, res, next) => {
  const { settings } = await loadAgentSettings();
  if (settings.marketingMode === 'drafts') return next();
  const message = 'The marketing console is off (marketingMode). Nothing was done.';
  await recordAudit({ ...botActor(req.botClient), action, summary: message, result: 'refused', ip: ipOf(req), details: { code: 'MARKETING_OFF' } });
  return res.status(409).json({ message, code: 'MARKETING_OFF' });
};

// @route GET /api/bot/marketing/briefs?status=new — { items: [brief] } oldest first (at most 20); each brief carries reviewNotes.
export const listBriefsForBot = async (req, res) => {
  const r = await botListBriefs(req.query.status);
  await audit(req, 'bot.marketing.briefs.list', r, r.ok ? `Read ${r.items.length} ${req.query.status || 'new'} briefs` : '', '');
  return r.ok ? res.json({ items: r.items }) : refuse(res, r);
};

// @route POST /api/bot/marketing/briefs/:id/claim — new -> drafting (atomic) -> { brief }; 409 BRIEF_NOT_NEW; 404
export const claim = async (req, res) => {
  const r = await claimBrief(req.params.id, req.botClient);
  await audit(req, 'bot.marketing.briefs.claim', r, r.ok ? `Claimed the ${r.brief.market} brief (round ${r.brief.round})` : '');
  return r.ok ? res.json({ brief: r.brief }) : refuse(res, r);
};

// @route POST /api/bot/marketing/briefs/:id/drafts — { drafts: [{ language, headline, primaryText, callToAction, audienceSuggestion? }] }
//   -> 201 { brief, drafts } (each pending_review with its ref code; the brief drafted). 409 BRIEF_NOT_DRAFTING; 400; 404
export const draftsCreate = async (req, res) => {
  const r = await postDrafts(req.params.id, req.body ?? {}, req.botClient);
  await audit(req, 'bot.marketing.drafts.create', r, r.ok ? `Posted ${r.drafts.length} drafts for review (${r.drafts.map((d) => d.refCode).join(', ')})` : '');
  return r.ok ? res.status(201).json({ brief: r.brief, drafts: r.drafts }) : refuse(res, r);
};

// @route POST /api/bot/marketing/briefs/:id/fail — { reason } -> { brief } (drafting -> failed). Works while marketing is off or stopped.
export const fail = async (req, res) => {
  const r = await failBrief(req.params.id, req.body ?? {}, req.botClient);
  await audit(req, 'bot.marketing.briefs.fail', r, r.ok ? `Gave the brief back as failed: ${r.brief.failureReason}` : '');
  return r.ok ? res.json({ brief: r.brief }) : refuse(res, r);
};
