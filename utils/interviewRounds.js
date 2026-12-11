// Interview rounds (2026-12-03). Each job post has its own ordered rounds; a
// candidate in the Interview stage sits in one of them. HR shortlists to the
// next round (the last round's shortlist moves them to Offer), holds or rejects.

export const DEFAULT_INTERVIEW_ROUNDS = ['HR screening', 'Practical / Technical', 'Final with management'];
export const ROUND_DECISIONS = ['shortlist', 'hold', 'reject'];
export const MAX_ROUNDS = 10;

/// Cleans the rounds HR sends for a job post. Throws a message string.
export const cleanRounds = (rounds) => {
  const list = (Array.isArray(rounds) ? rounds : [])
    .map((r) => String(r ?? '').trim().slice(0, 80))
    .filter(Boolean);
  if (!list.length) throw 'Add at least one interview round';
  if (list.length > MAX_ROUNDS) throw `A job post can have at most ${MAX_ROUNDS} interview rounds`;
  return list;
};

export const roundsOf = (post) =>
  Array.isArray(post?.interviewRounds) && post.interviewRounds.length ? post.interviewRounds : DEFAULT_INTERVIEW_ROUNDS;

/// Applies one decision to a candidate (a Mongoose doc or plain object, mutated).
/// → { ok, outcome: 'next_round' | 'to_offer' | 'hold' | 'rejected', reason? }
export const applyRoundDecision = (cand, rounds, decision, { notes = '', rating = 0, byName = '' } = {}) => {
  if (cand.stage !== 'interview') return { ok: false, reason: 'not in the Interview stage' };
  if (!ROUND_DECISIONS.includes(decision)) return { ok: false, reason: 'unknown decision' };
  const total = rounds.length;
  const round = Math.min(Math.max(Number(cand.interviewRound) || 1, 1), total);
  const entry = {
    round,
    roundName: rounds[round - 1] || `Round ${round}`,
    decision,
    rating: Math.max(0, Math.min(5, Math.round(Number(rating) || 0))),
    notes: String(notes || '').trim().slice(0, 1000),
    byName: String(byName || ''),
    at: new Date(),
  };
  const history = Array.isArray(cand.roundHistory) ? cand.roundHistory : [];
  history.push(entry);
  cand.roundHistory = history;
  if (entry.rating > 0) cand.rating = entry.rating;

  if (decision === 'hold') {
    cand.interviewRound = round;
    cand.roundStatus = 'hold';
    return { ok: true, outcome: 'hold' };
  }
  if (decision === 'reject') {
    cand.stage = 'rejected';
    cand.roundStatus = 'pending';
    return { ok: true, outcome: 'rejected' };
  }
  // shortlist
  if (round < total) {
    cand.interviewRound = round + 1;
    cand.roundStatus = 'pending';
    return { ok: true, outcome: 'next_round' };
  }
  cand.stage = 'offer';
  cand.roundStatus = 'pending';
  return { ok: true, outcome: 'to_offer' };
};
