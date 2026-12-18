import asyncHandler from 'express-async-handler';
import { talentCostLines } from '../utils/talent.js';
import mongoose from 'mongoose';
import MarketingShoot from '../models/MarketingShoot.js';
import MarketingVendor from '../models/MarketingVendor.js';
import MarketingCelebrity from '../models/MarketingCelebrity.js';
import { notify, notifyRoles, NOTIFICATION_TYPES } from '../utils/notify.js';
import { isLeadership } from '../utils/leadership.js';
import { checkCostDecision, cleanCostLines, costLineView, costView, money, planCostRequest, shootCostParts, syncPendingAsk } from '../utils/shootCost.js';
import { VENDOR_TYPE_LABELS } from '../utils/marketingContacts.js';
import { canManageCreative } from './marketingEodController.js';
import { maySeeTalentPrivate } from '../services/talent.js';

// A SHOOT'S COST AND THE FINANCE HEAD'S APPROVAL. The rules are in utils/shootCost.js.
//
//   The team (Portfolio Management → a shoot → Cost & Approval), under /api/marketing/portfolio (its guard: Marketing / the CD):
//     PUT  /shoots/:id/cost           { costLines }   the shoot's other cost lines (the vendors' amounts are set in the plan)
//     POST /shoots/:id/cost/request   { reason? }     send the cost to the Finance Head (a change after approval needs a reason)
//
//   Finance (Finance → Project budgets → Marketing shoots), under /api/shoot-costs:
//     GET  /pending                                   the shoot costs waiting (Finance and leadership read; the Finance Head decides)
//     POST /:id/decision  { decision, amount?, note?, seen? }   approve (as asked or lower) or send back with what to change

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const role = (u) => String(u?.role ?? '').trim().toLowerCase();
const bad = (res, message, status = 400) => {
  res.status(status);
  throw new Error(message);
};

/** Who decides a shoot's cost: the Finance Head (an administrator can too). */
export const decidesShootCost = (u) => ['finance_head', 'admin'].includes(role(u));
/** Who sees the queue: Finance, and leadership to look. */
export const seesShootCosts = (u) => ['finance_head', 'accounts', 'admin'].includes(role(u)) || isLeadership(u);

const plannerLink = (s) => `/marketing/portfolio?tab=planner&shoot=${idOf(s)}`;

const loadShoot = async (res, id) => {
  if (!mongoose.isValidObjectId(id)) bad(res, 'That shoot was not found.', 404);
  const s = await MarketingShoot.findById(id);
  if (!s) bad(res, 'That shoot was not found.', 404);
  return s;
};

const pushHistory = (s, entry) => {
  s.costHistory.push({ at: new Date(), ...entry });
  if (s.costHistory.length > 50) s.costHistory = s.costHistory.slice(-50);
};

// ── the team ─────────────────────────────────────────────────────────────────

/** PUT /api/marketing/portfolio/shoots/:id/cost — the other cost lines. While the cost waits, what is asked follows it. */
export const saveShootCost = asyncHandler(async (req, res) => {
  const s = await loadShoot(res, req.params.id);
  if (s.status === 'cancelled') bad(res, 'The shoot is cancelled — bring it back before planning its cost.', 409);
  // the talent fees' lines are the Talent lines' (a line sent back with its talentKey is left out; the shoot's own stay)
  // — and one sent back without it (the app's cost screen keeps only category, label and amount; its amount may be the blank a
  // member was shown, audit TL-1) is known by its category and label
  const talentLine = new Set((s.costLines ?? []).filter((l) => l.talentKey).map((l) => `${l.category}|${String(l.label ?? '').trim()}`));
  const sent = Array.isArray(req.body?.costLines) ? req.body.costLines.filter((l) => !l?.talentKey && !l?.fromTalent && !talentLine.has(`${l?.category}|${String(l?.label ?? '').trim()}`)) : req.body?.costLines;
  const v = cleanCostLines(sent);
  if (!v.ok) bad(res, v.message);
  s.costLines = talentCostLines(v.value, (s.talent ?? []).map((l) => (l.toObject ? l.toObject() : l)));
  const synced = syncPendingAsk(s);
  if (synced === 'withdrawn') pushHistory(s, { byName: req.user?.name ?? '', action: 'withdrawn', amount: 0 });
  await s.save();
  res.json({ cost: costView(s.toObject(), { hideTalent: !maySeeTalentPrivate(req.user, canManageCreative) }) });
});

/** POST /api/marketing/portfolio/shoots/:id/cost/request — send the cost (or its change) to the Finance Head. */
export const requestShootCost = asyncHandler(async (req, res) => {
  const s = await loadShoot(res, req.params.id);
  if (s.status === 'cancelled') bad(res, 'The shoot is cancelled — nothing to send.', 409);
  const reason = String(req.body?.reason ?? '').trim().slice(0, 300);
  const plan = planCostRequest(s.toObject(), reason);
  if (!plan.ok) bad(res, plan.message, plan.code === 'NO_COST' || plan.code === 'CHANGE_NEEDS_REASON' ? 400 : 409);
  const now = new Date();
  s.costStatus = 'pending';
  s.costRequested = plan.total;
  s.costRequestedAt = now;
  s.costRequestedBy = req.user?._id ?? null;
  s.costRequestedByName = req.user?.name ?? '';
  s.costChangeReason = plan.change ? reason : '';
  pushHistory(s, { byName: req.user?.name ?? '', action: plan.change ? 'changed' : 'sent', amount: plan.total, note: plan.change ? reason : '' });
  await s.save();
  await notifyRoles({
    roles: ['finance_head'],
    type: NOTIFICATION_TYPES.SHOOT_COST_REQUEST,
    title: plan.change ? `Shoot cost change waiting: ${s.title}` : `Shoot cost waiting for approval: ${s.title}`,
    body: plan.change
      ? `Marketing asks for ${money(plan.total)} (approved so far: ${money(plan.approved)}) — ${reason}. Open Project budgets to decide.`
      : `Marketing asks for ${money(plan.total)} for the shoot on ${s.shootDate}. Open Project budgets to decide.`,
    link: '/project-budgets',
    createdBy: req.user?._id ?? null,
    excludeUserId: req.user?._id ?? null,
  });
  res.json({ cost: costView(s.toObject(), { hideTalent: !maySeeTalentPrivate(req.user, canManageCreative) }) });
});

// ── Finance ──────────────────────────────────────────────────────────────────

/** GET /api/shoot-costs/pending — the shoot costs waiting for the Finance Head, oldest first. */
export const listPendingShootCosts = asyncHandler(async (req, res) => {
  if (!seesShootCosts(req.user)) bad(res, 'Only Finance can see the shoot costs waiting for approval.', 403);
  const shoots = await MarketingShoot.find({ costStatus: 'pending', status: { $ne: 'cancelled' } }).sort({ costRequestedAt: 1 }).limit(200).lean();
  const vendorIds = [...new Set(shoots.flatMap((s) => (s.vendors ?? []).map((v) => idOf(v.vendorId))))];
  const celebIds = [...new Set(shoots.flatMap((s) => (s.celebrityIds ?? []).map(idOf)))];
  const [vendors, celebs] = await Promise.all([
    vendorIds.length ? MarketingVendor.find({ _id: { $in: vendorIds } }).select('name type').lean() : [],
    celebIds.length ? MarketingCelebrity.find({ _id: { $in: celebIds } }).select('name').lean() : [],
  ]);
  const vendorBy = new Map(vendors.map((v) => [idOf(v), v]));
  const celebBy = new Map(celebs.map((c) => [idOf(c), c.name]));
  const decides = decidesShootCost(req.user);
  const me = idOf(req.user?._id);
  res.json({
    items: shoots.map((s) => {
      const parts = shootCostParts(s);
      const own = !!me && idOf(s.costRequestedBy) === me;
      return {
        id: idOf(s),
        title: s.title,
        brand: s.brand ?? 'main',
        category: s.category ?? '',
        shootDate: s.shootDate,
        status: s.status,
        location: s.location ?? '',
        celebrities: (s.celebrityIds ?? []).map((id) => celebBy.get(idOf(id))).filter(Boolean),
        asked: s.costRequested ?? parts.total,
        approved: s.approvedCost ?? 0,
        isChange: (s.approvedCost ?? 0) > 0,
        changeReason: s.costChangeReason ?? '',
        requestedByName: s.costRequestedByName ?? '',
        requestedAt: s.costRequestedAt ?? null,
        vendorsTotal: parts.vendors,
        otherTotal: parts.other,
        vendors: (s.vendors ?? []).map((v) => {
          const vendor = vendorBy.get(idOf(v.vendorId));
          return { name: vendor?.name ?? 'A vendor', type: VENDOR_TYPE_LABELS[vendor?.type] ?? '', service: v.service ?? '', amount: v.amount ?? 0 };
        }),
        lines: (s.costLines ?? []).map(costLineView),
        // moved into production by logged work before the cost was approved — the Finance Head should know
        inProduction: ['in_production', 'post_production', 'completed'].includes(s.status),
        // nobody decides a cost they sent themselves (an administrator can)
        canDecide: decides && (!own || role(req.user) === 'admin'),
      };
    }),
  });
});

/** POST /api/shoot-costs/:id/decision — approve (as asked or a lower amount) or send back with what to change. */
export const decideShootCost = asyncHandler(async (req, res) => {
  if (!decidesShootCost(req.user)) bad(res, 'Only the Finance Head decides a shoot’s cost.', 403);
  const s = await loadShoot(res, req.params.id);
  if (s.costStatus !== 'pending' || s.status === 'cancelled') bad(res, 'This shoot’s cost is not waiting for a decision any more.', 409);
  if (idOf(s.costRequestedBy) === idOf(req.user?._id) && role(req.user) !== 'admin') bad(res, 'You sent this cost yourself — another approver decides it.', 403);
  const asked = Number(s.costRequested) || 0;
  // the team may change the cost while it waits: decide what is asked NOW, not what was on the screen
  if (req.body?.seen != null && Number(req.body.seen) !== asked) bad(res, `The cost changed while you were looking — it is now ${money(asked)}. Check it again.`, 409);
  const v = checkCostDecision(req.body, asked);
  if (!v.ok) bad(res, v.message);
  const now = new Date();
  if (v.approve) {
    s.approvedCost = v.amount;
    s.costStatus = 'approved';
  } else {
    s.costStatus = 'returned'; // an amount approved earlier stays the limit
  }
  s.costDecision = { at: now, byUser: req.user?._id ?? null, byName: req.user?.name ?? '', note: v.note, amount: v.approve ? v.amount : 0 };
  pushHistory(s, { byName: req.user?.name ?? '', action: v.approve ? 'approved' : 'returned', amount: v.approve ? v.amount : asked, note: v.note });
  await s.save();
  await notify({
    recipients: [s.costRequestedBy, s.createdBy].filter(Boolean),
    type: NOTIFICATION_TYPES.SHOOT_COST_DECISION,
    title: v.approve ? `Shoot cost approved: ${s.title}` : `Shoot cost sent back: ${s.title}`,
    body: v.approve
      ? `${money(v.amount)} approved${v.amount < asked ? ` of the ${money(asked)} asked` : ''}${v.note ? ` — ${v.note}` : ''}. The shoot can go into production.`
      : `${/[.!?]$/.test(v.note) ? v.note : `${v.note}.`} Change the cost and send it again.`,
    link: plannerLink(s),
    createdBy: req.user?._id ?? null,
    excludeUserId: req.user?._id ?? null,
  });
  res.json({ id: idOf(s), cost: costView(s.toObject()) });
});
