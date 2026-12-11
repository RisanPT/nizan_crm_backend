// Interview rounds (2026-12-03). Models are stubbed — nothing touches a database.
import test from 'node:test';
import assert from 'node:assert/strict';
import Candidate from '../models/Candidate.js';
import JobPost from '../models/JobPost.js';
import { applyRoundDecision, cleanRounds, DEFAULT_INTERVIEW_ROUNDS } from '../utils/interviewRounds.js';
import { roundDecision } from '../controllers/recruitmentController.js';

const ROUNDS = ['HR screening', 'Practical', 'Final'];
const cand = (over = {}) => ({ _id: 'c1', stage: 'interview', interviewRound: 1, roundStatus: 'pending', roundHistory: [], rating: 0, ...over });

test('shortlist moves to the next round, the last round moves to Offer', () => {
  const c = cand();
  assert.equal(applyRoundDecision(c, ROUNDS, 'shortlist', { byName: 'Hana', notes: 'good', rating: 4 }).outcome, 'next_round');
  assert.equal(c.interviewRound, 2);
  assert.equal(c.roundHistory[0].roundName, 'HR screening');
  assert.equal(c.roundHistory[0].byName, 'Hana');
  assert.equal(c.rating, 4);
  applyRoundDecision(c, ROUNDS, 'shortlist');
  assert.equal(c.interviewRound, 3);
  assert.equal(applyRoundDecision(c, ROUNDS, 'shortlist').outcome, 'to_offer');
  assert.equal(c.stage, 'offer');
  assert.equal(c.roundHistory.length, 3);
});

test('hold keeps the round; reject ends it', () => {
  const c = cand({ interviewRound: 2 });
  assert.equal(applyRoundDecision(c, ROUNDS, 'hold').outcome, 'hold');
  assert.equal(c.interviewRound, 2);
  assert.equal(c.roundStatus, 'hold');
  applyRoundDecision(c, ROUNDS, 'shortlist');
  assert.equal(c.roundStatus, 'pending');
  assert.equal(c.interviewRound, 3);
  const d = cand();
  assert.equal(applyRoundDecision(d, ROUNDS, 'reject').outcome, 'rejected');
  assert.equal(d.stage, 'rejected');
});

test('only candidates in Interview; a round past the post\'s last round is treated as the last', () => {
  assert.equal(applyRoundDecision(cand({ stage: 'screening' }), ROUNDS, 'shortlist').ok, false);
  const c = cand({ interviewRound: 7 });
  assert.equal(applyRoundDecision(c, ROUNDS, 'shortlist').outcome, 'to_offer');
});

test('rounds are cleaned; empty or more than 10 refused', () => {
  assert.deepEqual(cleanRounds([' HR ', '', 'Final']), ['HR', 'Final']);
  assert.throws(() => cleanRounds([]), /at least one/);
  assert.throws(() => cleanRounds(Array.from({ length: 11 }, (_, i) => `R${i}`)), /at most 10/);
  assert.equal(DEFAULT_INTERVIEW_ROUNDS.length, 3);
});

test('endpoint: bulk shortlist uses each candidate\'s own job post rounds and skips others', async (t) => {
  const saved = [];
  const a = { ...cand({ _id: 'a'.repeat(24), jobPostId: 'p'.repeat(24), interviewRound: 1 }), save: async function () { saved.push(this); } };
  const b = { ...cand({ _id: 'b'.repeat(24), jobPostId: 'q'.repeat(24), interviewRound: 1 }), save: async function () { saved.push(this); } };
  const c = { ...cand({ _id: 'c'.repeat(24), stage: 'applied' }), save: async function () { saved.push(this); } };
  const orig = [Candidate.find, JobPost.find];
  t.after(() => { [Candidate.find, JobPost.find] = orig; });
  Candidate.find = async () => [a, b, c];
  JobPost.find = () => ({ select: () => ({ lean: async () => [
    { _id: 'p'.repeat(24), interviewRounds: ['Only round'] },
    { _id: 'q'.repeat(24), interviewRounds: ['R1', 'R2'] },
  ] }) });
  const res = { statusCode: 200, status(x) { this.statusCode = x; return this; }, json(x) { this.body = x; return this; } };
  await new Promise((resolve) => {
    Promise.resolve(roundDecision({ user: { _id: 'u', name: 'Hana', role: 'admin', permissions: [] },
      body: { ids: [a._id, b._id, c._id], decision: 'shortlist' } }, res, resolve)).then(() => resolve());
  });
  assert.equal(a.stage, 'offer'); // one-round post → straight to Offer
  assert.equal(b.interviewRound, 2);
  assert.equal(res.body.to_offer, 1);
  assert.equal(res.body.next_round, 1);
  assert.equal(res.body.skipped, 1);
  assert.equal(saved.length, 2);
  assert.match(res.body.message, /1 moved to the next round · 1 moved to Offer · 1 skipped/);
});
