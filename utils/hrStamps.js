// Server-side date stamps the HR metrics rely on (guide: dates come from the system, never typed in).
// Pure helpers over a mongoose-like document so they can be tested without a database.

// Candidate: push the stage on create and whenever it changes.
export const stampStage = (doc, now = new Date()) => {
  if (!Array.isArray(doc.stageHistory)) doc.stageHistory = [];
  const last = doc.stageHistory[doc.stageHistory.length - 1];
  if (doc.isNew) {
    if (!last) doc.stageHistory.push({ stage: doc.stage || 'applied', at: doc.appliedOn || now });
    return;
  }
  if (doc.isModified('stage') && (!last || last.stage !== doc.stage)) {
    doc.stageHistory.push({ stage: doc.stage, at: now });
  }
};

// Offer: stamp sentAt the first time it is sent. A later status change does not move it.
export const stampOfferSent = (doc, now = new Date()) => {
  if (doc.sentAt) return;
  if (doc.status === 'sent' && (doc.isNew || doc.isModified('status'))) doc.sentAt = now;
};

// Walk-in interview tracking (HR metrics Phase 3). HR schedules a walk-in date; the first time that happens the
// server stamps the call date (walk-in time is measured from it). Attended / did not attend are marked afterwards.
export const WALK_IN_ACTIONS = ['schedule', 'attended', 'no_show', 'clear'];

export const applyWalkIn = (cand, action, { date } = {}, now = new Date()) => {
  if (!WALK_IN_ACTIONS.includes(action)) return { ok: false, error: 'Unknown walk-in action' };
  if (action === 'clear') {
    cand.walkInCalledAt = null;
    cand.walkInDate = null;
    cand.walkInStatus = '';
    return { ok: true };
  }
  if (action === 'schedule') {
    const when = date ? new Date(date) : null;
    if (!when || Number.isNaN(when.getTime())) return { ok: false, error: 'Choose the walk-in date' };
    if (!cand.walkInCalledAt) cand.walkInCalledAt = now;
    cand.walkInDate = when;
    cand.walkInStatus = 'scheduled';
    return { ok: true };
  }
  if (!cand.walkInDate || !cand.walkInStatus) return { ok: false, error: 'Schedule a walk-in date first' };
  cand.walkInStatus = action; // attended | no_show
  return { ok: true };
};
