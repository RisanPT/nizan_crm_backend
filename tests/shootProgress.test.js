import { test } from 'node:test';
import assert from 'node:assert/strict';
import { progressFromFacts } from '../services/marketingShootSync.js';

const shoot = (over = {}) => ({ status: 'planned', shootDate: '2026-12-20', autoDone: {}, ...over });
const base = { today: '2026-12-19', costOk: true, editsTotal: 0, editsStarted: 0, editsApproved: 0, outputsTotal: 0, outputsPosted: 0, autoStatus: true, autoComplete: true };

test('the shoot day moves it to In Production — not before, and not while its cost waits', () => {
  assert.equal(progressFromFacts(shoot(), base).status, 'planned');
  const r = progressFromFacts(shoot(), { ...base, today: '2026-12-20' });
  assert.equal(r.status, 'in_production');
  assert.deepEqual(r.events, ['Moved to In Production — the shoot day']);
  assert.equal(progressFromFacts(shoot(), { ...base, today: '2026-12-20', costOk: false }).status, 'planned');
});

test('raw footage marks production done; editing started → Post-production; all approved → its milestone done', () => {
  const raw = progressFromFacts(shoot({ status: 'pre_production' }), { ...base, rawAt: '2026-12-20T10:00:00Z' });
  assert.equal(raw.status, 'in_production');
  assert.ok(raw.autoDone.production instanceof Date);
  const held = progressFromFacts(shoot({ status: 'pre_production' }), { ...base, rawAt: '2026-12-20T10:00:00Z', costOk: false });
  assert.equal(held.status, 'pre_production', 'the cost gate holds');
  assert.ok(held.autoDone.production, 'the fact is kept');
  const editing = progressFromFacts(shoot({ status: 'in_production' }), { ...base, today: '2026-12-22', editsTotal: 3, editsStarted: 1 });
  assert.equal(editing.status, 'post_production');
  assert.equal(editing.autoDone.post_production, null);
  const done = progressFromFacts(shoot({ status: 'post_production' }), { ...base, today: '2026-12-24', editsTotal: 3, editsStarted: 3, editsApproved: 3, lastApprovedAt: '2026-12-24T08:00:00Z' });
  assert.equal(done.status, 'post_production');
  assert.ok(done.autoDone.post_production instanceof Date);
});

test('an edit reopened → post-production not done any more', () => {
  const r = progressFromFacts(shoot({ status: 'post_production', autoDone: { post_production: new Date() } }), { ...base, today: '2026-12-25', editsTotal: 3, editsStarted: 3, editsApproved: 2 });
  assert.equal(r.autoDone.post_production, null);
});

test('every output posted → Completed (only with the switch on, and only once edits are done)', () => {
  const facts = { ...base, today: '2026-12-28', editsTotal: 2, editsStarted: 2, editsApproved: 2, outputsTotal: 2, outputsPosted: 2, lastPostedAt: '2026-12-27T10:00:00Z' };
  const r = progressFromFacts(shoot({ status: 'post_production' }), facts);
  assert.equal(r.status, 'completed');
  assert.ok(r.autoDone.distribution instanceof Date);
  assert.ok(r.events.includes('Completed — every output is posted'));
  assert.equal(progressFromFacts(shoot({ status: 'post_production' }), { ...facts, autoComplete: false }).status, 'post_production');
  assert.equal(progressFromFacts(shoot({ status: 'post_production' }), { ...facts, outputsPosted: 1 }).status, 'post_production');
  // post-production marked done by a log counts too
  assert.equal(progressFromFacts(shoot({ status: 'post_production' }), { ...facts, editsTotal: 0, editsApproved: 0, postDone: true }).status, 'completed');
});

test('never backwards, never out of Cancelled / Completed, and the status switch off keeps the status', () => {
  assert.equal(progressFromFacts(shoot({ status: 'post_production' }), { ...base, today: '2026-12-20' }).status, 'post_production');
  for (const st of ['cancelled', 'completed']) assert.equal(progressFromFacts(shoot({ status: st }), { ...base, today: '2026-12-25', rawAt: new Date() }).status, st);
  const off = progressFromFacts(shoot(), { ...base, today: '2026-12-21', rawAt: '2026-12-20T10:00:00Z', autoStatus: false });
  assert.equal(off.status, 'planned');
  assert.ok(off.autoDone.production, 'the fact is still kept for the milestone');
});

// ── audit fixes 2026-12-17 (CP-6 / CP-7) ────────────────────────────────────────────────────────────────────────────────────
import { shootFromLogs } from '../services/marketingShootSync.js';

test('a manager\'s hand-set status stays until something newer happens (CP-7)', () => {
  const hand = new Date('2026-12-20T10:00:00Z');
  const s = shoot({ status: 'pre_production', statusByHandAt: hand });
  // the shoot day came, but nothing happened since the manager set it
  const kept = progressFromFacts(s, { ...base, today: '2026-12-20', lastEventAt: new Date('2026-12-19T10:00:00Z') });
  assert.equal(kept.status, 'pre_production');
  // raw footage arrived after it → the automation moves it again
  const moved = progressFromFacts(s, { ...base, today: '2026-12-20', rawAt: new Date('2026-12-20T12:00:00Z'), lastEventAt: new Date('2026-12-20T12:00:00Z') });
  assert.notEqual(moved.status, 'pre_production');
});

test('logged work moves a shoot no further than Pre-production while its cost is not approved (CP-6)', () => {
  const logs = [{ shootStage: 'production', status: 'completed', loggedAt: new Date('2026-12-20T08:00:00Z') }];
  const unapproved = { status: 'planned', costLines: [{ category: 'studio', label: 'Studio', amount: 5000 }], approvedCost: 0, milestones: [] };
  assert.equal(shootFromLogs(unapproved, logs).status, 'pre_production');
  assert.equal(shootFromLogs({ ...unapproved, approvedCost: 5000 }, logs).status, 'in_production');
  assert.equal(shootFromLogs({ status: 'planned', costLines: [], milestones: [] }, logs).status, 'in_production', 'no cost: no gate');
  // a hand-set status: logs from before it do not move it
  const hand = { status: 'planned', costLines: [], milestones: [], statusByHandAt: new Date('2026-12-21T00:00:00Z') };
  assert.equal(shootFromLogs(hand, logs).status, 'planned');
});
