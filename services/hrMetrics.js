// HR recruitment & retention metrics (Nizan_HRMS_Metrics_Formula_Guide v1.0, Phase 1).
// Pure calculation: give it plain records, get the numbers back. Nothing here reads or writes a database,
// so it is unit-testable offline (tests/hrMetrics.test.js). The controller fetches the records read-only.

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

const ts = (d) => {
  if (!d) return null;
  const t = new Date(d).getTime();
  return Number.isFinite(t) ? t : null;
};
const inRange = (d, from, to) => {
  const t = ts(d);
  return t !== null && t >= from && t <= to;
};
const round1 = (n) => Math.round(n * 10) / 10;
const sum = (a) => a.reduce((x, y) => x + y, 0);
const MAX_RECORDS = 50;

// Guide targets. `better`: 'lower' = value must be <= target, 'higher' = value must be >= target.
export const TARGETS = {
  fill_rate: { target: 85, better: 'higher' },
  review_shortlisted: { target: 2, better: 'lower' },
  review_hired: { target: 7, better: 'lower' },
  walk_in: { target: 3, better: 'lower' },
  ad_to_erp: { target: 24, better: 'lower' },
  request_analysis: { target: 3, better: 'lower' },
  accept_time: { target: 2, better: 'lower' },
  reject_time: { target: 2, better: 'lower' },
  onboarding: { target: 7, better: 'lower' },
  joining: { target: 15, better: 'lower' },
  attrition_mtd: { target: 5, better: 'lower' }, // strictly below 5%
  retention_ytd: { target: 85, better: 'higher' }, // strictly above 85%
};

const statusOf = (key, value) => {
  const t = TARGETS[key];
  if (value === null || !t) return value === null ? 'nodata' : 'info';
  if (t.better === 'lower') return key === 'attrition_mtd' ? (value < t.target ? 'met' : 'missed') : (value <= t.target ? 'met' : 'missed');
  return key === 'retention_ytd' ? (value > t.target ? 'met' : 'missed') : (value >= t.target ? 'met' : 'missed');
};

// values: numbers (or null when there is nothing to measure). `records` are the rows behind the number.
const build = (key, label, unit, { value, sample, records = [], note = '', extra = {} }) => ({
  key,
  label,
  unit,
  value: value === null || value === undefined ? null : round1(value),
  target: TARGETS[key]?.target ?? null,
  better: TARGETS[key]?.better ?? null,
  status: statusOf(key, value === null || value === undefined ? null : round1(value)),
  sample,
  note,
  records: records.slice(0, MAX_RECORDS),
  ...extra,
});

const averageOf = (rows) => (rows.length ? sum(rows.map((r) => r.n)) / rows.length : null);
const asRecords = (rows, unitLabel) => rows.map((r) => ({ name: r.name, detail: r.detail || '', value: `${round1(r.n)} ${unitLabel}` }));

// Headcount maths for one window [from, to] (guide 3.9).
export const headcountWindow = (employees, from, to) => {
  const joined = (e) => ts(e.dateOfJoining);
  const exited = (e) => ts(e.exitDate);
  const openingEmps = employees.filter((e) => joined(e) !== null && joined(e) < from && (exited(e) === null || exited(e) >= from));
  const closingEmps = employees.filter((e) => joined(e) !== null && joined(e) <= to && (exited(e) === null || exited(e) > to));
  const seps = employees.filter((e) => exited(e) !== null && exited(e) >= from && exited(e) <= to && joined(e) !== null && joined(e) <= to);
  const openingSeps = seps.filter((e) => joined(e) < from);
  const opening = openingEmps.length;
  const closing = closingEmps.length;
  const avg = (opening + closing) / 2;
  return {
    opening,
    closing,
    avg,
    separations: seps.length,
    openingSeparations: openingSeps.length,
    attrition: avg > 0 ? (seps.length / avg) * 100 : null,
    retention: opening > 0 ? ((opening - openingSeps.length) / opening) * 100 : null,
    exits: seps,
  };
};

// data: { plans, posts, candidates, offers, onboardings, employees } — plain objects.
// range: { from, to } in ms. `asOf` (ms) anchors MTD / YTD (defaults to range.to).
export const computeMetrics = (data, range, asOf = range.to) => {
  const { from, to } = range;
  const plans = data.plans || [];
  const posts = data.posts || [];
  const candidates = data.candidates || [];
  const offers = data.offers || [];
  const onboardings = data.onboardings || [];
  const employees = data.employees || [];

  const candById = new Map(candidates.map((c) => [String(c._id), c]));
  const empById = new Map(employees.map((e) => [String(e._id), e]));
  const acceptedOffers = offers.filter((o) => o.status === 'accepted' && ts(o.decidedAt) !== null);

  const out = [];

  // 3.1 Fill Rate — approved openings in the period vs offers accepted in the period.
  {
    const approved = plans.filter((p) => p.status === 'approved' && inRange(p.approvedAt, from, to));
    const requested = sum(approved.map((p) => Math.max(Number(p.openings) || 0, 0)));
    const filled = acceptedOffers.filter((o) => inRange(o.decidedAt, from, to));
    out.push(build('fill_rate', 'Fill Rate', '%', {
      value: requested > 0 ? (filled.length / requested) * 100 : null,
      sample: requested,
      note: `${filled.length} accepted offer(s) vs ${requested} approved opening(s) in the period. A position counts as filled when its offer is accepted.`,
      records: [
        ...approved.map((p) => ({ name: p.designation || 'Plan', detail: `${p.department || ''} · ${p.openings || 1} opening(s) approved`, value: 'requested' })),
        ...filled.map((o) => ({ name: o.candidateName || 'Candidate', detail: `${o.designation || ''} · ${o.department || ''}`, value: 'filled' })),
      ],
    }));
  }

  // 3.2 Average Review Time — shortlisted (first shortlist decision) and hired (offer accepted).
  {
    const rows = [];
    for (const c of candidates) {
      const hit = (c.roundHistory || [])
        .filter((h) => h.decision === 'shortlist' && ts(h.at) !== null)
        .sort((a, b) => ts(a.at) - ts(b.at))[0];
      const applied = ts(c.appliedOn);
      if (hit && applied !== null && inRange(hit.at, from, to)) {
        rows.push({ name: c.name, detail: c.jobTitle || '', n: Math.max((ts(hit.at) - applied) / DAY, 0) });
      }
    }
    out.push(build('review_shortlisted', 'Review Time – Shortlisted', 'days', {
      value: averageOf(rows), sample: rows.length, records: asRecords(rows, 'd'),
      note: 'Application received → first shortlist decision.',
    }));
  }
  {
    const rows = [];
    for (const o of acceptedOffers) {
      const c = candById.get(String(o.candidateId));
      const applied = ts(c?.appliedOn);
      if (applied !== null && inRange(o.decidedAt, from, to)) {
        rows.push({ name: o.candidateName || c?.name || 'Candidate', detail: o.designation || '', n: Math.max((ts(o.decidedAt) - applied) / DAY, 0) });
      }
    }
    out.push(build('review_hired', 'Review Time – Hired', 'days', {
      value: averageOf(rows), sample: rows.length, records: asRecords(rows, 'd'),
      note: 'Application received → offer accepted.',
    }));
  }

  // 3.3 Average Walk-in Time — first call (walk-in scheduled) → the walk-in day, for candidates who attended.
  // Show-up rate — attended ÷ (attended + did not attend), for walk-ins whose day fell in the period.
  {
    const rows = [];
    let attended = 0;
    let missed = 0;
    for (const c of candidates) {
      if (!['attended', 'no_show'].includes(c.walkInStatus) || !inRange(c.walkInDate, from, to)) continue;
      if (c.walkInStatus === 'no_show') { missed++; continue; }
      attended++;
      const called = ts(c.walkInCalledAt);
      if (called === null) continue;
      rows.push({ name: c.name, detail: c.jobTitle || '', n: Math.max((ts(c.walkInDate) - called) / DAY, 0) });
    }
    out.push(build('walk_in', 'Walk-in Time', 'days', {
      value: averageOf(rows), sample: rows.length, records: asRecords(rows, 'd'),
      note: 'Walk-in scheduled (call date) → walk-in day, for candidates who attended.',
    }));
    out.push(build('walk_in_showup', 'Walk-in Show-up Rate', '%', {
      value: attended + missed ? (attended / (attended + missed)) * 100 : null,
      sample: attended + missed,
      note: `${attended} attended, ${missed} did not attend.`,
    }));
  }

  // 3.4 Ad Run Time — job post live → first applicant logged against it.
  {
    const rows = [];
    let noApplicants = 0;
    for (const p of posts) {
      if (!inRange(p.postedOn, from, to)) continue;
      const times = candidates.filter((c) => String(c.jobPostId) === String(p._id)).map((c) => ts(c.createdAt)).filter((t) => t !== null);
      if (!times.length) { noApplicants++; continue; }
      const gap = Math.min(...times) - ts(p.postedOn);
      if (gap < 0) continue; // applicants imported before the ad went live — not an ad response
      rows.push({ name: p.title, detail: p.department || '', n: gap / HOUR });
    }
    out.push(build('ad_to_erp', 'Ad Run Time – Redirect to ERP', 'hours', {
      value: averageOf(rows), sample: rows.length, records: asRecords(rows, 'h'),
      note: `Job post live → first applicant logged.${noApplicants ? ` ${noApplicants} ad(s) with no applicants yet are left out.` : ''}`,
    }));
  }

  // 3.5 Dept-head job-role request → HR analysis (hiring plan raised → decided).
  {
    const rows = [];
    for (const p of plans) {
      if (!['approved', 'rejected'].includes(p.status)) continue;
      const raised = ts(p.raisedAt);
      const decided = ts(p.decidedAt) ?? (p.status === 'approved' ? ts(p.approvedAt) : null);
      if (raised !== null && decided !== null && decided >= from && decided <= to) {
        rows.push({ name: p.designation || 'Plan', detail: `${p.department || ''} · ${p.status}`, n: Math.max((decided - raised) / DAY, 0) });
      }
    }
    out.push(build('request_analysis', 'Job-Role Request & Analysis Time', 'days', {
      value: averageOf(rows), sample: rows.length, records: asRecords(rows, 'd'),
      note: 'Hiring plan raised → approved or rejected (calendar days). Plans rejected before 2026-12-18 have no decision date and are left out.',
    }));
  }

  // 3.6 Accept / Reject time. Interview dates are not stored, so "decision time" is measured from the last
  // recorded step (final-round shortlist, or the previous stage change) to the decision being communicated.
  {
    const rows = [];
    for (const o of offers) {
      const sent = ts(o.sentAt);
      if (sent === null || !inRange(o.sentAt, from, to) || o.status === 'draft') continue;
      const c = candById.get(String(o.candidateId));
      const lastRound = (c?.roundHistory || []).filter((h) => h.decision === 'shortlist' && ts(h.at) !== null && ts(h.at) <= sent).map((h) => ts(h.at));
      if (!lastRound.length) continue;
      rows.push({ name: o.candidateName || c?.name || 'Candidate', detail: o.designation || '', n: Math.max((sent - Math.max(...lastRound)) / DAY, 0) });
    }
    out.push(build('accept_time', 'Accept Time', 'days', {
      value: averageOf(rows), sample: rows.length, records: asRecords(rows, 'd'),
      note: 'Final-round shortlist → offer sent. Only offers sent since this tracking began are counted.',
    }));
  }
  {
    const rows = [];
    const lostOffer = new Set(offers.filter((o) => ['declined', 'withdrawn'].includes(o.status)).map((o) => String(o.candidateId)));
    for (const c of candidates) {
      if (c.stage !== 'rejected' || lostOffer.has(String(c._id))) continue;
      const hist = c.stageHistory || [];
      const rej = [...hist].reverse().find((h) => h.stage === 'rejected' && ts(h.at) !== null);
      if (!rej || !inRange(rej.at, from, to)) continue;
      const rejAt = ts(rej.at);
      const earlier = [
        ...hist.filter((h) => h.stage !== 'rejected').map((h) => ts(h.at)),
        ...(c.roundHistory || []).filter((h) => h.decision !== 'reject').map((h) => ts(h.at)),
      ].filter((t) => t !== null && t <= rejAt);
      if (!earlier.length) continue;
      rows.push({ name: c.name, detail: c.jobTitle || '', n: Math.max((rejAt - Math.max(...earlier)) / DAY, 0) });
    }
    out.push(build('reject_time', 'Reject Time', 'days', {
      value: averageOf(rows), sample: rows.length, records: asRecords(rows, 'd'),
      note: 'Last recorded step → rejection. Candidates who declined an offer are not counted.',
    }));
  }
  {
    const rows = [];
    for (const o of offers) {
      if (!['accepted', 'declined'].includes(o.status) || ts(o.sentAt) === null || !inRange(o.decidedAt, from, to)) continue;
      rows.push({ name: o.candidateName || 'Candidate', detail: `${o.designation || ''} · ${o.status}`, n: Math.max((ts(o.decidedAt) - ts(o.sentAt)) / DAY, 0) });
    }
    out.push(build('offer_response', 'Offer Response Time', 'days', {
      value: averageOf(rows), sample: rows.length, records: asRecords(rows, 'd'),
      note: 'Offer sent → candidate\'s answer (accepted or declined).',
    }));
  }

  // 3.7 Onboarding Time — joining date → onboarding completed.
  {
    const rows = [];
    for (const o of onboardings) {
      const joined = ts(o.joiningDate);
      if (o.status === 'completed' && joined !== null && inRange(o.completedOn, from, to)) {
        rows.push({ name: o.employeeName || 'Employee', detail: o.department || '', n: Math.max((ts(o.completedOn) - joined) / DAY, 0) });
      }
    }
    out.push(build('onboarding', 'Onboarding Time', 'days', {
      value: averageOf(rows), sample: rows.length, records: asRecords(rows, 'd'),
      note: 'Date of joining → onboarding checklist completed.',
    }));
  }

  // 3.8 Average Joining Time — offer accepted → date of joining.
  {
    const rows = [];
    for (const o of acceptedOffers) {
      const joinDate = ts(empById.get(String(o.employeeId))?.dateOfJoining) ?? ts(o.joiningDate);
      if (joinDate !== null && inRange(joinDate, from, to)) {
        rows.push({ name: o.candidateName || 'Candidate', detail: o.designation || '', n: Math.max((joinDate - ts(o.decidedAt)) / DAY, 0) });
      }
    }
    out.push(build('joining', 'Average Joining Time', 'days', {
      value: averageOf(rows), sample: rows.length, records: asRecords(rows, 'd'),
      note: 'Offer accepted → date of joining.',
    }));
  }

  // 3.8 Offer Drop-off Rate — accepted but never joined (HR marks "Did not join" on the offer).
  {
    const accepted = acceptedOffers.filter((o) => inRange(o.decidedAt, from, to));
    const dropped = accepted.filter((o) => ts(o.noShowAt) !== null);
    out.push(build('offer_dropoff', 'Offer Drop-off Rate', '%', {
      value: accepted.length ? (dropped.length / accepted.length) * 100 : null,
      sample: accepted.length,
      note: `${dropped.length} of ${accepted.length} accepted offer(s) were marked "did not join".`,
      records: dropped.map((o) => ({ name: o.candidateName || 'Candidate', detail: o.designation || '', value: 'did not join' })),
    }));
  }

  // 3.9 Attrition & Retention — MTD and YTD, anchored on `asOf`.
  {
    const a = new Date(asOf);
    const mtdFrom = new Date(a.getFullYear(), a.getMonth(), 1).getTime();
    const ytdFrom = new Date(a.getFullYear(), 0, 1).getTime();
    const mtd = headcountWindow(employees, mtdFrom, asOf);
    const ytd = headcountWindow(employees, ytdFrom, asOf);
    const detail = (w) => `Opening ${w.opening}, closing ${w.closing}, average ${round1(w.avg)}, separations ${w.separations}`;
    const exitRecords = (w) => w.exits.map((e) => ({ name: e.name || 'Employee', detail: e.department || '', value: new Date(e.exitDate).toISOString().slice(0, 10) }));
    out.push(build('attrition_mtd', 'Attrition Rate (MTD)', '%', { value: mtd.attrition, sample: mtd.separations, note: detail(mtd), records: exitRecords(mtd) }));
    out.push(build('retention_mtd', 'Retention Rate (MTD)', '%', { value: mtd.retention, sample: mtd.opening, note: detail(mtd), records: [] }));
    out.push(build('attrition_ytd', 'Attrition Rate (YTD)', '%', { value: ytd.attrition, sample: ytd.separations, note: detail(ytd), records: exitRecords(ytd) }));
    out.push(build('retention_ytd', 'Retention Rate (YTD)', '%', { value: ytd.retention, sample: ytd.opening, note: detail(ytd), records: [] }));
  }

  return out;
};
