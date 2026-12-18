// A SHOOT'S COST AND THE FINANCE HEAD'S APPROVAL (Portfolio Management → a shoot → Cost & Approval; Finance → Project budgets → Shoots).
//
// A shoot's cost = the amounts agreed with its vendors (the shoot's Vendors) + its other cost lines (studio, travel, food, a
// celebrity's fee…). The team sends it to the Finance Head, who approves it (as asked, or a lower amount) or sends it back with what
// to change. The rules, as projects have them (services/projectCostRequest.js):
//
//   - a shoot with a cost cannot go into production until its cost has been approved once; a shoot with no cost is never held;
//   - while it waits, a change to the cost updates what is asked (the Finance Head always sees the latest);
//   - once approved, a cost that grows past the approved amount needs a reason and goes back to the Finance Head — the approved
//     amount stays the limit meanwhile, so a shoot already approved is never stopped;
//   - nobody decides a cost they sent themselves (an administrator can).
//
// Pure: the controllers (controllers/shootCostController.js) load and save.

export const SHOOT_COST_CATEGORIES = ['studio', 'travel', 'food', 'props', 'wardrobe', 'talent', 'celebrity_fee', 'equipment', 'editing', 'other'];
export const SHOOT_COST_LABELS = {
  studio: 'Studio / location',
  travel: 'Travel',
  food: 'Food',
  props: 'Props & decor',
  wardrobe: 'Costume & jewellery',
  talent: 'Models & talent',
  celebrity_fee: 'Celebrity fee',
  equipment: 'Equipment hire',
  editing: 'Editing',
  other: 'Other',
};
export const COST_STATUSES = ['none', 'pending', 'approved', 'returned'];
export const MAX_COST_LINES = 30;
export const MAX_AMOUNT = 1e8; // ₹10 crore — a typo guard
/** Statuses a shoot may only reach once its cost (if it has one) has been approved. */
export const PRODUCTION_STATUSES = ['in_production', 'post_production', 'completed'];

const fail = (message, field, code) => ({ ok: false, message, ...(field ? { field } : {}), ...(code ? { code } : {}) });
const str = (v, max) => String(v ?? '').trim().slice(0, max);

/** '25,000' / '₹ 25000' / 25000 → 25000; '' → null; not a whole amount ≥ 0 → undefined. */
export const amountOf = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[,₹\s]/g, ''));
  if (!Number.isFinite(n) || n < 0 || n > MAX_AMOUNT) return undefined;
  return Math.round(n);
};

/** ₹1,25,000 */
export const money = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;

/**
 * The shoot's other cost lines as typed: [{ category, label, amount }]. A line needs an amount above 0; the label is optional (the
 * category names it). → { ok, value } | { ok: false, message, field }
 */
export const cleanCostLines = (list) => {
  if (!Array.isArray(list)) return fail('The cost lines must be a list.', 'costLines');
  if (list.length > MAX_COST_LINES) return fail(`A shoot keeps at most ${MAX_COST_LINES} cost lines.`, 'costLines');
  const out = [];
  for (const [i, raw] of list.entries()) {
    const n = i + 1;
    const category = str(raw?.category, 40) || 'other';
    if (!SHOOT_COST_CATEGORIES.includes(category)) return fail(`Cost line ${n}: choose what it is for.`, 'costLines');
    const amount = amountOf(raw?.amount);
    if (amount === undefined) return fail(`Cost line ${n}: the amount must be a number in rupees.`, 'costLines');
    if (!amount) return fail(`Cost line ${n}: type the amount.`, 'costLines');
    out.push({ category, label: str(raw?.label, 120), amount });
  }
  return { ok: true, value: out };
};

/** What the shoot costs now: its vendors' agreed amounts + its other lines. */
export const shootCostParts = (s) => {
  const vendors = (s?.vendors ?? []).reduce((t, v) => t + (Number(v?.amount) || 0), 0);
  const other = (s?.costLines ?? []).reduce((t, l) => t + (Number(l?.amount) || 0), 0);
  return { vendors, other, total: vendors + other };
};
export const shootCostTotal = (s) => shootCostParts(s).total;

/**
 * Where the shoot's cost stands, read from what is saved and what it costs now:
 *   none      — no cost and never sent
 *   draft     — it has a cost, not sent yet
 *   pending   — with the Finance Head
 *   returned  — sent back: change it and send it again
 *   approved  — approved, and the cost is within the approved amount
 *   over      — approved, but the cost has grown past it: send the change (with a reason)
 */
export const costState = (s) => {
  const { vendors, other, total } = shootCostParts(s);
  const status = COST_STATUSES.includes(s?.costStatus) ? s.costStatus : 'none';
  const approved = Number(s?.approvedCost) || 0;
  let state;
  if (status === 'pending') state = 'pending';
  else if (status === 'returned') state = 'returned';
  else if (status === 'approved') state = total > approved ? 'over' : 'approved';
  else state = total > 0 ? 'draft' : 'none';
  return { state, total, vendors, other, approved, asked: Number(s?.costRequested) || 0 };
};

export const COST_STATE_LABELS = {
  none: 'No cost',
  draft: 'Not sent',
  pending: 'Waiting for the Finance Head',
  returned: 'Sent back',
  approved: 'Approved',
  over: 'Over the approved amount',
};

/** May the shoot go into production? A shoot with no cost, or one whose cost was approved once (its approved amount is the limit). */
export const mayProduce = (s) => shootCostTotal(s) === 0 || (Number(s?.approvedCost) || 0) > 0;

/** Why a status change is refused (or null): production needs the cost approved first. */
export const productionHold = (s, nextStatus) => {
  if (!PRODUCTION_STATUSES.includes(nextStatus) || PRODUCTION_STATUSES.includes(s?.status) || mayProduce(s)) return null;
  const { state, total } = costState(s);
  const why =
    state === 'pending'
      ? `The shoot's cost (${money(total)}) is waiting for the Finance Head.`
      : state === 'returned'
        ? `The Finance Head sent the shoot's cost back${s?.costDecision?.note ? ` — ${s.costDecision.note}` : ''}. Change it and send it again.`
        : `The shoot's cost (${money(total)}) has not been sent to the Finance Head.`;
  return { message: `${why} It can go into production once the cost is approved.`, code: 'COST_NOT_APPROVED' };
};

/**
 * Sending the cost to the Finance Head — what it would do, or why not. → { ok, change: boolean, total, approved } | fail
 * change = a cost already approved that grew (it needs a reason; the approved amount stays the limit).
 */
export const planCostRequest = (s, reason = '') => {
  const { state, total, approved } = costState(s);
  if (total <= 0) return fail('Add the shoot’s costs first (vendor amounts or other cost lines).', null, 'NO_COST');
  if (state === 'pending') return fail('The cost is already with the Finance Head. A change you save goes to them as it is.', null, 'ALREADY_PENDING');
  if (state === 'approved') return fail(`The cost is within the ${money(approved)} approved — nothing to send.`, null, 'WITHIN_APPROVED');
  const change = state === 'over';
  if (change && str(reason, 300).length < 3) return fail('Say why the cost went up.', 'reason', 'CHANGE_NEEDS_REASON');
  return { ok: true, change, total, approved };
};

/**
 * The Finance Head's decision: { decision: 'approve' | 'return', amount?, note? }. Approve takes the amount asked unless a lower one is
 * given; sending back needs a note saying what to change. → { ok, approve, amount, note } | fail
 */
export const checkCostDecision = (body, asked) => {
  const decision = str(body?.decision, 20);
  if (!['approve', 'return'].includes(decision)) return fail('Approve the cost or send it back.', 'decision');
  const note = str(body?.note, 300);
  if (decision === 'return') {
    if (note.length < 3) return fail('Say what to change before sending it back.', 'note');
    return { ok: true, approve: false, amount: 0, note };
  }
  const given = amountOf(body?.amount);
  if (given === undefined) return fail('The approved amount must be a number in rupees.', 'amount');
  const amount = given ?? asked;
  if (!amount || amount <= 0) return fail('The approved amount must be more than ₹0.', 'amount');
  if (amount > asked) return fail(`You can approve at most the ${money(asked)} asked.`, 'amount');
  return { ok: true, approve: true, amount, note };
};

/** A cost line as the app reads it. */
// a talent fee's line (talentKey) is kept by the shoot's Talent lines (services/talent.js) — shown, changed only there
// a talent fee's amount is private (audit TL-1): someone who may not see fees reads the line with its amount left out (null)
export const costLineView = (l, { hideTalent = false } = {}) => ({ category: l.category, categoryLabel: SHOOT_COST_LABELS[l.category] ?? 'Other', label: l.label ?? '', amount: l.talentKey && hideTalent ? null : l.amount ?? 0, ...(l.talentKey ? { talentKey: l.talentKey, fromTalent: true } : {}) });

/** In production (by hand earlier, or moved there by logged work) while its cost was never approved — shown, never hidden. */
export const inProductionUnapproved = (s) => PRODUCTION_STATUSES.includes(s?.status) && !mayProduce(s);

/**
 * After the cost changed (lines or vendors): while it waits, what is asked follows it, so the Finance Head always sees the latest; a
 * cost brought down to nothing withdraws the request (back to its approved amount, if it had one). Changes `s` in place (the caller
 * saves it). → 'synced' | 'withdrawn' | null (nothing to do)
 */
export const syncPendingAsk = (s) => {
  if (s?.costStatus !== 'pending') return null;
  const total = shootCostTotal(s);
  if (total > 0) {
    if (Number(s.costRequested) === total) return null;
    s.costRequested = total;
    return 'synced';
  }
  s.costStatus = (Number(s.approvedCost) || 0) > 0 ? 'approved' : 'none';
  s.costRequested = 0;
  return 'withdrawn';
};

const HISTORY_LABELS = { sent: 'Sent to the Finance Head', changed: 'Change sent to the Finance Head', approved: 'Approved', returned: 'Sent back', withdrawn: 'Request withdrawn (no cost left)' };

/** The shoot's Cost & Approval as the app reads it. [hideTalent]: the talent fees' amounts left out (not a private-fields reader). */
export const costView = (s, { hideTalent = false } = {}) => {
  const c = costState(s);
  const d = s?.costDecision ?? {};
  return {
    state: c.state,
    label: COST_STATE_LABELS[c.state],
    total: c.total,
    vendors: c.vendors,
    other: c.other,
    approved: c.approved,
    asked: c.asked,
    lines: (s?.costLines ?? []).map((l) => costLineView(l, { hideTalent })),
    ...(hideTalent ? { talentHidden: (s?.costLines ?? []).some((l) => l.talentKey) } : {}),
    requestedAt: s?.costRequestedAt ?? null,
    requestedByName: s?.costRequestedByName ?? '',
    changeReason: s?.costChangeReason ?? '',
    // the last decision — approve stores the amount approved, sending back stores 0
    decision: d.at ? { at: d.at, byName: d.byName ?? '', note: d.note ?? '', amount: d.amount ?? 0, approved: (d.amount ?? 0) > 0 } : null,
    history: (s?.costHistory ?? [])
      .slice(-12)
      .reverse()
      .map((h) => ({ at: h.at ?? null, byName: h.byName ?? '', action: h.action, label: HISTORY_LABELS[h.action] ?? h.action, amount: h.amount ?? 0, note: h.note ?? '' })),
    mayProduce: mayProduce(s),
    unapprovedProduction: inProductionUnapproved(s),
    canSend: ['draft', 'returned', 'over'].includes(c.state) && c.total > 0,
    needsReason: c.state === 'over',
  };
};
