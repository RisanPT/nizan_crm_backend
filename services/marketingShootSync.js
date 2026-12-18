import MarketingShoot, { SHOOT_STATUSES } from '../models/MarketingShoot.js';
import MarketingActivity from '../models/MarketingActivity.js';
import { mayProduce, PRODUCTION_STATUSES } from '../utils/shootCost.js';

// Keeps a shoot's progress in step with the work members LOG against it (Log Activity → Shoot + stage): the document's "milestone
// progress moves when members log pre-production, production and post-production work". Rebuilt from the shoot's logs every time, so a
// log that is edited or deleted moves it back — nothing is typed twice and nothing can drift.
//
//  • a log of a stage that is Completed marks that stage's milestone done (the day of the latest such log);
//  • any log of a stage moves the shoot INTO that phase (never backwards on its own — a manager can set the status by hand);
//  • "brief" is done once the shoot exists; "distribution" is done when the shoot is Completed (status is set by hand or by the
//    controller when it is marked complete).

const STAGE_TO_MILESTONE = { pre_production: 'pre_production', production: 'production', post_production: 'post_production' };
const STAGE_TO_STATUS = { pre_production: 'pre_production', production: 'in_production', post_production: 'post_production' };
const rank = (status) => SHOOT_STATUSES.indexOf(status);

/** Pure: from a shoot and its stage logs → the milestones (with doneAt) and the status it should be at. */
export const shootFromLogs = (shoot, logs) => {
  const doneAt = new Map();
  let phase = null;
  for (const l of logs) {
    const m = STAGE_TO_MILESTONE[l.shootStage];
    if (!m) continue;
    const st = STAGE_TO_STATUS[l.shootStage];
    // after a manager set the status by hand, only work logged since moves it (audit CP-7); older logs still tick their milestones
    const loggedAt = new Date(l.loggedAt ?? l.createdAt ?? 0);
    const counts = !shoot.statusByHandAt || loggedAt > new Date(shoot.statusByHandAt);
    if (counts && (phase === null || rank(st) > rank(phase))) phase = st;
    if (l.status === 'completed') {
      const at = new Date(l.loggedAt ?? l.createdAt ?? Date.now());
      if (!doneAt.has(m) || at > doneAt.get(m)) doneAt.set(m, at);
    }
  }
  const existing = new Map((shoot.milestones ?? []).map((m) => [m.key, m]));
  const keys = ['brief', 'pre_production', 'production', 'post_production', 'distribution'];
  const milestones = keys.map((key) => {
    const old = existing.get(key) ?? { key, date: null, doneAt: null };
    let done = old.doneAt ?? null;
    if (key === 'brief') done = done ?? new Date(shoot.createdAt ?? Date.now());
    else if (key === 'distribution') done = shoot.status === 'completed' ? done ?? shoot.autoDone?.distribution ?? new Date() : null;
    // logs decide the three production milestones; what the automation saw (raw footage, every edit approved) counts when no log does
    else done = doneAt.get(key) ?? shoot.autoDone?.[key] ?? null;
    return { key, date: old.date ?? null, doneAt: done };
  });
  let status = shoot.status;
  // the Finance Head's gate holds for logged work too: while the cost is not approved, logs move it no further than Pre-production
  // (audit CP-6 — a "production" log had taken a shoot into production unapproved, and the automation then completed it)
  if (phase && PRODUCTION_STATUSES.includes(phase) && !mayProduce(shoot)) phase = rank('pre_production') > rank(status) ? 'pre_production' : null;
  if (!['cancelled', 'completed'].includes(status) && phase && rank(phase) > rank(status)) status = phase;
  return { milestones, status };
};

/** Rebuild one shoot from its logs and save it when something changed. */
export const syncShootFromLogs = async (shootId) => {
  if (!shootId) return null;
  const shoot = await MarketingShoot.findById(shootId);
  if (!shoot) return null;
  const logs = await MarketingActivity.find({ shootId: shoot._id, shootStage: { $ne: null } }).select('shootStage status loggedAt createdAt').lean();
  const next = shootFromLogs(shoot.toObject(), logs);
  const same = next.status === shoot.status && JSON.stringify(next.milestones.map((m) => [m.key, m.date, m.doneAt?.toISOString?.() ?? null])) === JSON.stringify(shoot.milestones.map((m) => [m.key, m.date, m.doneAt ? new Date(m.doneAt).toISOString() : null]));
  if (same) return shoot;
  shoot.milestones = next.milestones;
  shoot.status = next.status;
  await shoot.save();
  return shoot;
};

// ── facts the automation sees (2026-12-17, services/portfolioAutomation.js) ──────────────────────────────────────────────────────
//   • the shoot day has come (and its cost is approved, or it has none) → In Production
//   • raw footage arrived, or every storyboard frame is ticked "shot" → Production done
//   • the first edit started → Post-production; every edit approved → Post-production done
//   • every approved output posted (or marked "Not posting") → Distribution done → Completed (when the switch is on)
// Never backwards, never out of Cancelled or Completed; a manager still sets the status by hand.

/**
 * Pure: [shoot] + [facts] → { autoDone, status, events[] } — what the automation would set.
 * facts = { today, costOk, rawAt, framesShotAt, editsTotal, editsStarted, editsApproved, lastApprovedAt, outputsTotal, outputsPosted,
 *           lastPostedAt, postDone (post-production done by a log), autoStatus, autoComplete }
 */
export const progressFromFacts = (shoot, facts = {}) => {
  const auto = { production: shoot.autoDone?.production ?? null, post_production: shoot.autoDone?.post_production ?? null, distribution: shoot.autoDone?.distribution ?? null };
  const events = [];
  let status = shoot.status;
  if (['cancelled', 'completed'].includes(status)) return { autoDone: auto, status, events };
  const up = (to, why) => {
    if (rank(to) > rank(status)) {
      status = to;
      events.push(why);
    }
  };
  const productionAt = facts.rawAt ?? facts.framesShotAt ?? null;
  if (productionAt && !auto.production) auto.production = new Date(productionAt);
  if (facts.editsTotal > 0 && facts.editsApproved === facts.editsTotal) {
    if (!auto.post_production) auto.post_production = new Date(facts.lastApprovedAt ?? Date.now());
  } else auto.post_production = null; // an edit reopened: not done any more
  // the Finance Head's gate holds for the automation too: no production status while the cost waits (the facts are still kept)
  // a manager set the status by hand: it stays there until something newer happens (audit CP-7) — the facts are still kept
  const handAt = shoot.statusByHandAt ? new Date(shoot.statusByHandAt).getTime() : 0;
  const newer = !handAt || (facts.lastEventAt && new Date(facts.lastEventAt).getTime() > handAt);
  const mayMove = facts.costOk !== false && newer;
  if (facts.autoStatus !== false && mayMove) {
    if (facts.today && shoot.shootDate && facts.today >= shoot.shootDate) up('in_production', 'Moved to In Production — the shoot day');
    if (productionAt) up('in_production', 'Moved to In Production — raw footage arrived');
    if (facts.editsStarted > 0) up('post_production', 'Moved to Post-production — editing started');
  }
  const allPosted = facts.outputsTotal > 0 && facts.outputsPosted >= facts.outputsTotal;
  if (facts.autoComplete !== false && mayMove && allPosted && (auto.post_production || facts.postDone)) {
    auto.distribution = new Date(facts.lastPostedAt ?? Date.now());
    if (status !== 'completed') {
      status = 'completed';
      events.push('Completed — every output is posted');
    }
  }
  return { autoDone: auto, status, events };
};
