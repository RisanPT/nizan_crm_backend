import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  amountOf,
  checkCostDecision,
  cleanCostLines,
  costState,
  costView,
  inProductionUnapproved,
  mayProduce,
  planCostRequest,
  productionHold,
  shootCostParts,
  syncPendingAsk,
  MAX_COST_LINES,
} from '../utils/shootCost.js';

const shoot = (over = {}) => ({ status: 'planned', vendors: [], costLines: [], costStatus: 'none', approvedCost: 0, costRequested: 0, ...over });
const v = (amount) => ({ vendorId: 'x', service: '', amount });
const l = (amount, category = 'studio') => ({ category, label: '', amount });

test('amounts: commas, ₹ and spaces read; blank is none; nonsense or negative is refused', () => {
  assert.equal(amountOf('25,000'), 25000);
  assert.equal(amountOf('₹ 1,25,000'), 125000);
  assert.equal(amountOf(499.6), 500);
  assert.equal(amountOf(''), null);
  assert.equal(amountOf(undefined), null);
  assert.equal(amountOf('abc'), undefined);
  assert.equal(amountOf(-5), undefined);
  assert.equal(amountOf(2e8), undefined);
});

test('cost lines: each needs an amount above 0 and a known kind; the label is optional and trimmed', () => {
  const ok = cleanCostLines([{ category: 'travel', label: '  Cab to Munnar ', amount: '4,500' }, { amount: 800 }]);
  assert.deepEqual(ok, { ok: true, value: [{ category: 'travel', label: 'Cab to Munnar', amount: 4500 }, { category: 'other', label: '', amount: 800 }] });
  assert.match(cleanCostLines([{ category: 'travel', amount: '' }]).message, /Cost line 1: type the amount/);
  assert.match(cleanCostLines([l(10), { category: 'travel', amount: 0 }]).message, /Cost line 2: type the amount/);
  assert.match(cleanCostLines([{ category: 'travel', amount: 'lots' }]).message, /must be a number/);
  assert.match(cleanCostLines([{ category: 'yacht', amount: 10 }]).message, /choose what it is for/);
  assert.equal(cleanCostLines('x').ok, false);
  assert.match(cleanCostLines(Array.from({ length: MAX_COST_LINES + 1 }, () => l(1))).message, /at most 30/);
  assert.deepEqual(cleanCostLines([]), { ok: true, value: [] });
});

test('the cost is the vendors’ amounts plus the other lines', () => {
  assert.deepEqual(shootCostParts(shoot({ vendors: [v(20000), v(null), v(7000)], costLines: [l(3000), l(1500)] })), { vendors: 27000, other: 4500, total: 31500 });
});

test('where the cost stands: none → draft → pending → approved / returned; growing past the approved amount → over', () => {
  assert.equal(costState(shoot()).state, 'none');
  assert.equal(costState(shoot({ vendors: [v(1000)] })).state, 'draft');
  assert.equal(costState(shoot({ vendors: [v(1000)], costStatus: 'pending', costRequested: 1000 })).state, 'pending');
  assert.equal(costState(shoot({ vendors: [v(1000)], costStatus: 'returned' })).state, 'returned');
  assert.equal(costState(shoot({ vendors: [v(1000)], costStatus: 'approved', approvedCost: 1000 })).state, 'approved');
  assert.equal(costState(shoot({ vendors: [v(900)], costStatus: 'approved', approvedCost: 1000 })).state, 'approved');
  assert.equal(costState(shoot({ vendors: [v(1200)], costStatus: 'approved', approvedCost: 1000 })).state, 'over');
  assert.equal(costState(shoot({ costStatus: 'junk' })).state, 'none');
});

test('production waits for approval only when the shoot has a cost; once approved, a later rise never stops it', () => {
  assert.equal(mayProduce(shoot()), true);
  assert.equal(productionHold(shoot(), 'in_production'), null);
  const draft = shoot({ vendors: [v(5000)] });
  assert.equal(mayProduce(draft), false);
  const h = productionHold(draft, 'in_production');
  assert.equal(h.code, 'COST_NOT_APPROVED');
  assert.match(h.message, /₹5,000\) has not been sent to the Finance Head\. It can go into production once the cost is approved/);
  assert.match(productionHold({ ...draft, costStatus: 'pending' }, 'completed').message, /waiting for the Finance Head/);
  assert.match(productionHold({ ...draft, costStatus: 'returned', costDecision: { note: 'Too many vendors' } }, 'post_production').message, /sent the shoot's cost back — Too many vendors\. Change it/);
  // other moves are free: planning, pre-production, cancelling
  assert.equal(productionHold(draft, 'pre_production'), null);
  assert.equal(productionHold(draft, 'cancelled'), null);
  // already in production (by logged work): moving between production stages is not held again
  assert.equal(productionHold({ ...draft, status: 'in_production' }, 'post_production'), null);
  // approved once, then grew: the approved amount stays the limit and the shoot carries on
  assert.equal(productionHold(shoot({ vendors: [v(9000)], costStatus: 'approved', approvedCost: 5000 }), 'in_production'), null);
  // a change sent back keeps the earlier approval
  assert.equal(productionHold(shoot({ vendors: [v(9000)], costStatus: 'returned', approvedCost: 5000 }), 'in_production'), null);
});

test('in production without approval is flagged (work logged before the cost was approved)', () => {
  assert.equal(inProductionUnapproved(shoot({ status: 'in_production', vendors: [v(10)] })), true);
  assert.equal(inProductionUnapproved(shoot({ status: 'in_production' })), false);
  assert.equal(inProductionUnapproved(shoot({ status: 'planned', vendors: [v(10)] })), false);
});

test('sending: needs a cost; not twice; not when within the approved amount; a rise after approval needs a reason', () => {
  assert.equal(planCostRequest(shoot()).code, 'NO_COST');
  assert.deepEqual(planCostRequest(shoot({ costLines: [l(4000)] })), { ok: true, change: false, total: 4000, approved: 0 });
  assert.equal(planCostRequest(shoot({ costLines: [l(4000)], costStatus: 'pending' })).code, 'ALREADY_PENDING');
  assert.equal(planCostRequest(shoot({ costLines: [l(4000)], costStatus: 'approved', approvedCost: 4000 })).code, 'WITHIN_APPROVED');
  const over = shoot({ costLines: [l(6000)], costStatus: 'approved', approvedCost: 4000 });
  assert.equal(planCostRequest(over).code, 'CHANGE_NEEDS_REASON');
  assert.equal(planCostRequest(over, ' ok ').code, 'CHANGE_NEEDS_REASON'); // 2 characters
  assert.deepEqual(planCostRequest(over, 'Second photographer'), { ok: true, change: true, total: 6000, approved: 4000 });
  // sent back: send it again (no reason needed when nothing was approved)
  assert.equal(planCostRequest(shoot({ costLines: [l(3000)], costStatus: 'returned' })).ok, true);
});

test('the decision: approve as asked or lower (never more); sending back needs what to change', () => {
  assert.deepEqual(checkCostDecision({ decision: 'approve' }, 8000), { ok: true, approve: true, amount: 8000, note: '' });
  assert.deepEqual(checkCostDecision({ decision: 'approve', amount: '6,500', note: 'Skip the drone' }, 8000), { ok: true, approve: true, amount: 6500, note: 'Skip the drone' });
  assert.match(checkCostDecision({ decision: 'approve', amount: 9000 }, 8000).message, /at most the ₹8,000 asked/);
  assert.match(checkCostDecision({ decision: 'approve', amount: 0 }, 8000).message, /more than ₹0/);
  assert.match(checkCostDecision({ decision: 'approve', amount: 'x' }, 8000).message, /must be a number/);
  assert.match(checkCostDecision({ decision: 'return', note: 'no' }, 8000).message, /Say what to change/);
  assert.deepEqual(checkCostDecision({ decision: 'return', note: 'Drop the second videographer' }, 8000), { ok: true, approve: false, amount: 0, note: 'Drop the second videographer' });
  assert.match(checkCostDecision({ decision: 'maybe' }, 8000).message, /Approve the cost or send it back/);
});

test('while it waits, what is asked follows the cost; brought to nothing, the request is withdrawn', () => {
  const s = shoot({ costLines: [l(5000)], costStatus: 'pending', costRequested: 4000 });
  assert.equal(syncPendingAsk(s), 'synced');
  assert.equal(s.costRequested, 5000);
  assert.equal(syncPendingAsk(s), null);
  s.costLines = [];
  assert.equal(syncPendingAsk(s), 'withdrawn');
  assert.equal(s.costStatus, 'none');
  assert.equal(s.costRequested, 0);
  // a change withdrawn goes back to the amount approved before
  const c = shoot({ costStatus: 'pending', approvedCost: 3000, costRequested: 5000 });
  assert.equal(syncPendingAsk(c), 'withdrawn');
  assert.equal(c.costStatus, 'approved');
  // not waiting: nothing to do
  assert.equal(syncPendingAsk(shoot({ costLines: [l(1)], costStatus: 'approved', approvedCost: 1 })), null);
});

test('the view: state, parts, lines, last decision, newest history first, what can be done', () => {
  const s = shoot({
    vendors: [v(20000)],
    costLines: [l(3000, 'celebrity_fee')],
    costStatus: 'approved',
    approvedCost: 20000,
    costRequested: 23000,
    costDecision: { at: new Date('2026-12-05'), byName: 'Fathima', note: 'Fee not agreed yet', amount: 20000 },
    costHistory: [
      { at: new Date('2026-12-04'), byName: 'Ashique', action: 'sent', amount: 23000, note: '' },
      { at: new Date('2026-12-05'), byName: 'Fathima', action: 'approved', amount: 20000, note: 'Fee not agreed yet' },
    ],
  });
  const view = costView(s);
  assert.equal(view.state, 'over');
  assert.equal(view.label, 'Over the approved amount');
  assert.deepEqual([view.total, view.vendors, view.other, view.approved, view.asked], [23000, 20000, 3000, 20000, 23000]);
  assert.deepEqual(view.lines, [{ category: 'celebrity_fee', categoryLabel: 'Celebrity fee', label: '', amount: 3000 }]);
  assert.equal(view.decision.approved, true);
  assert.equal(view.decision.amount, 20000);
  assert.deepEqual(view.history.map((h) => h.action), ['approved', 'sent']);
  assert.equal(view.history[0].label, 'Approved');
  assert.equal(view.canSend, true);
  assert.equal(view.needsReason, true);
  assert.equal(view.mayProduce, true);
  const returned = costView(shoot({ costLines: [l(100)], costStatus: 'returned', costDecision: { at: new Date(), byName: 'F', note: 'Too high', amount: 0 } }));
  assert.equal(returned.decision.approved, false);
  assert.equal(returned.canSend, true);
  assert.equal(returned.needsReason, false);
  assert.equal(costView(shoot()).canSend, false);
  assert.equal(costView(shoot()).decision, null);
});
