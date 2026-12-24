// The marketing console for staff (mounted at /api/agent-marketing): briefs, the review of ad drafts, and the demand map (counts only).
// Every action is audited. Approving a draft changes its status only: nothing goes to Meta and nothing spends.
import { briefDrafts, closeBrief, createBrief, decideDraft, getBrief, listBriefs, redraftBrief } from '../services/agentMarketing.js';
import { demandMap, leadTimeMap, sourcesMap } from '../services/agentDemandMap.js';
import { auditStaff, refuse } from './agentStaffHelpers.js';

const refuseCode = (res, r) => res.status(r.status ?? 400).json({ message: r.errors.join(' '), errors: r.errors, ...(r.code ? { code: r.code } : {}) });

// @route GET /api/agent-marketing/briefs?status=&market=&limit=&before= — { items, counts }
export const getBriefs = async (req, res) => {
  res.json(await listBriefs(req.query));
};

// @route POST /api/agent-marketing/briefs — 201 the brief
export const postBrief = async (req, res) => {
  const r = await createBrief(req.body ?? {}, req.user);
  await auditStaff(req, {
    action: 'marketing.brief.create',
    targetType: 'ad_brief',
    targetId: r.ok ? r.brief.id : '',
    r,
    okSummary: r.ok ? `Created a ${r.brief.market} brief (${r.brief.goal}; ${r.brief.languages.join(', ')}; cap INR ${r.brief.dailyBudgetCap}/day, informational)` : '',
  });
  return r.ok ? res.status(201).json(r.brief) : refuse(res, r);
};

// @route GET /api/agent-marketing/briefs/:id
export const getOneBrief = async (req, res) => {
  const r = await getBrief(req.params.id);
  return r.ok ? res.json(r.brief) : refuse(res, r);
};

// @route GET /api/agent-marketing/briefs/:id/drafts — { brief, items }
export const getBriefDrafts = async (req, res) => {
  const r = await briefDrafts(req.params.id);
  return r.ok ? res.json({ brief: r.brief, items: r.items }) : refuse(res, r);
};

// @route POST /api/agent-marketing/briefs/:id/redraft — { note? } -> the brief (back to new for the bot)
export const redraft = async (req, res) => {
  const r = await redraftBrief(req.params.id, req.user, req.body?.note);
  await auditStaff(req, { action: 'marketing.brief.redraft', targetType: 'ad_brief', targetId: req.params.id, r, okSummary: r.ok ? `Sent the brief back to the bot (round ${r.brief.round}, ${r.brief.reviewNotes.length} review notes)` : '' });
  return r.ok ? res.json(r.brief) : refuseCode(res, r);
};

// @route POST /api/agent-marketing/briefs/:id/close — { reason? } -> the brief
export const close = async (req, res) => {
  const r = await closeBrief(req.params.id, req.user, req.body?.reason);
  await auditStaff(req, { action: 'marketing.brief.close', targetType: 'ad_brief', targetId: req.params.id, r, okSummary: r.ok ? `Closed the ${r.brief.market} brief` : '' });
  return r.ok ? res.json(r.brief) : refuseCode(res, r);
};

const ACTION_OF = { approve: 'marketing.draft.approve', reject: 'marketing.draft.reject', 'request-changes': 'marketing.draft.request_changes' };

// @route POST /api/agent-marketing/drafts/:id/approve | reject | request-changes — { comment } (required for reject and request-changes)
export const decide = (decision) => async (req, res) => {
  const r = await decideDraft(req.params.id, decision, req.body ?? {}, req.user);
  await auditStaff(req, {
    action: ACTION_OF[decision],
    targetType: 'ad_draft',
    targetId: req.params.id,
    r,
    okSummary: r.ok ? `Draft ${r.draft.refCode}: ${r.draft.status} (status only; nothing goes to Meta)` : '',
  });
  return r.ok ? res.json(r.draft) : refuseCode(res, r);
};

const demandRoute = (fn, what) => async (req, res) => {
  const r = await fn(req.query);
  await auditStaff(req, { action: 'marketing.demand.read', targetType: 'demand_map', targetId: what, r, okSummary: r.ok ? `Read the ${what} (${r.map.market})` : '' });
  return r.ok ? res.json(r.map) : refuse(res, r);
};

// @route GET /api/agent-marketing/demand-map?market=&months=12 | /lead-times?market= | /sources?market=&from=&to= — counts only
export const getDemandMap = demandRoute(demandMap, 'demand map');
export const getLeadTimes = demandRoute(leadTimeMap, 'lead times');
export const getSources = demandRoute(sourcesMap, 'sources');
