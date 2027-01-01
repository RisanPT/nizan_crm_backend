// THE CRM WEEKLY & MONTHLY REPORT's figures — worked out from the register rows (utils/crmRegisters.js). Pure — tests/crmRegisters.test.js.
//
// PERIODS. A week runs Monday to Sunday. A month is its calendar dates (1st to the last day) taken from the register rows, so a week that
// crosses two months splits correctly. A custom from/to (up to a year) is offered too.
//
// THE WEEKLY FORM. Each count is the registers' count — the ERP's rows and the rows the CRM added by hand ("Add missing row"), never a
// number typed over it (2026-12-21: a typed total had nothing behind it, and the dashboard never showed it). Numbers typed before that
// (overrides) are kept as history only (legacyTyped). The "Auto" figures are worked out from the counts (a total is its parts; pending =
// sent − filled). Reasons and remarks are typed. What is still empty is listed as a reminder (stillToFill).
//
// THE MONTHLY FORM (2027-01-01) is the same form over the month's days: nothing is typed twice.
//
// No form is handed in, approved or locked (the user, 2027-01-01): what is added is saved and counts at once.

import { addDays, isRealDay, istDayKey, istWeekStart } from './istDate.js';
import { REGISTERS, inRange, typedClientKey } from './crmRegisters.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const FULL_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const str = (v) => String(v ?? '').trim();
const short = (day) => `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1]}`;
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const MAX_CUSTOM_DAYS = 366;

/// The ISO week of [day] ('YYYY-MM-DD'): { year, week } — weeks start on Monday, week 1 holds the year's first Thursday.
export const isoWeekOf = (day) => {
  const d = new Date(`${day}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dow + 3); // that week's Thursday
  const year = d.getUTCFullYear();
  const firstThursday = new Date(Date.UTC(year, 0, 4));
  firstThursday.setUTCDate(firstThursday.getUTCDate() - ((firstThursday.getUTCDay() + 6) % 7) + 3);
  return { year, week: 1 + Math.round((d - firstThursday) / (7 * 86400000)) };
};

export const weekPeriod = (day) => {
  const from = istWeekStart(day);
  const to = addDays(from, 6);
  const { year, week } = isoWeekOf(from);
  return { kind: 'week', from, to, week, year, label: `Week ${week} · ${short(from)} – ${short(to)} ${to.slice(0, 4)}`, fileTag: `Week${week}_${year}` };
};

export const monthPeriod = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  const from = `${ym}-01`;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const to = `${ym}-${String(last).padStart(2, '0')}`;
  return { kind: 'month', from, to, month: ym, label: `${FULL_MONTHS[m - 1]} ${y}`, fileTag: `${MONTHS[m - 1]}_${y}` };
};

/**
 * The period asked for: ?period=week&week=<any day of it> | ?period=month&month=YYYY-MM | ?period=custom&from=&to=. Defaults: this month;
 * a week with no day given is the current week. → period | { error }
 */
export const resolvePeriod = (q = {}, today) => {
  const kind = str(q.period || 'month').toLowerCase();
  if (kind === 'week') {
    const d = str(q.week) || today;
    return isRealDay(d) ? weekPeriod(d) : { error: 'week must be a day (YYYY-MM-DD).' };
  }
  if (kind === 'month') {
    const ym = str(q.month) || today.slice(0, 7);
    return /^\d{4}-(0[1-9]|1[0-2])$/.test(ym) ? monthPeriod(ym) : { error: 'month must be YYYY-MM.' };
  }
  if (kind === 'custom') {
    const from = str(q.from);
    const to = str(q.to);
    if (!isRealDay(from) || !isRealDay(to)) return { error: 'Choose a from and a to date.' };
    if (to < from) return { error: 'The to date is before the from date.' };
    if (daysBetween(from, to) > MAX_CUSTOM_DAYS) return { error: 'Choose at most a year.' };
    return { kind: 'custom', from, to, label: `${short(from)} ${from.slice(0, 4)} – ${short(to)} ${to.slice(0, 4)}`, fileTag: `${from}_to_${to}` };
  }
  return { error: 'period must be week, month or custom.' };
};

/// The weeks that touch [from, to], each cut to the period: [{ from, to, week, label: 'Wk 45' }].
export const weeksIn = (from, to) => {
  const out = [];
  for (let start = istWeekStart(from); start <= to; start = addDays(start, 7)) {
    const end = addDays(start, 6);
    const { week } = isoWeekOf(start);
    out.push({ from: start < from ? from : start, to: end > to ? to : end, week, label: `Wk ${week}` });
  }
  return out;
};

// ── the figures ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const by = (rows, col) => (r) => str(r.cells?.[col]).slice(0, 10);
const count = (rows, pred) => rows.filter(pred).length;
const isNizan = (r) => r.cells.owner === 'Nizan';
const split = (rows) => ({ nizan: count(rows, isNizan), team: count(rows, (r) => !isNizan(r)), total: rows.length });
const hasComplaint = (r) => {
  const c = str(r.cells.complaint).toLowerCase();
  return c !== '' && c !== 'none' && c !== '-' && c !== 'no';
};
const clientKeyOf = (r) => r.clientKey || typedClientKey(r.cells.client);
const TYPE_RANK = { 'New enquiry': 3, 'Support / issue': 2, 'Follow-up': 1 };

/// Clients counted once: each with the weightiest type it had in [rows].
const clientsOf = (rows) => {
  const m = new Map();
  for (const r of rows) {
    const k = clientKeyOf(r);
    if (!k) continue;
    const t = r.cells.type;
    if (!m.has(k) || (TYPE_RANK[t] ?? 0) > (TYPE_RANK[m.get(k)] ?? 0)) m.set(k, t);
  }
  return m;
};

/// The works given out, from the outsource rows: one row per artist, but two outside artists on one bride are one work. A work is whole when
/// any of its rows says so. → [{ whole, partial }]
const outsourceWorks = (rows) => {
  const clientDay = (r) => `${str(r.cells.client).toLowerCase().replace(/\s+/g, ' ')}|${str(r.cells.workDate).slice(0, 10)}`;
  const bookingOf = new Map();
  for (const r of rows) if (r.link?.bookingId && !bookingOf.has(clientDay(r))) bookingOf.set(clientDay(r), String(r.link.bookingId));
  const works = new Map();
  for (const r of rows) {
    const k = r.link?.bookingId ? String(r.link.bookingId) : (bookingOf.get(clientDay(r)) ?? clientDay(r));
    const w = works.get(k) ?? { whole: false, partial: false };
    if (r.cells.scope === 'Whole') w.whole = true;
    else if (r.cells.scope === 'Partial') w.partial = true;
    works.set(k, w);
  }
  return [...works.values()].map((w) => ({ whole: w.whole, partial: w.partial && !w.whole }));
};

const tally = (list) => {
  const m = new Map();
  for (const v of list) m.set(v, (m.get(v) ?? 0) + 1);
  return [...m.entries()].map(([label, n]) => ({ label, count: n })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
};

/**
 * The latest day up to which every work has staff on it. [works]: [{ day, staffed }] for the days from [today]. The first day with a work
 * nobody is on stops it (the day before it is the answer); with no gap it is the last day that has works (today with none).
 * → { upTo, daysAhead, gapDay, gapWorks }
 */
export const allocatedUpTo = (works, today) => {
  const days = new Map();
  for (const w of works) {
    if (!w?.day || w.day < today) continue;
    const d = days.get(w.day) ?? { works: 0, gaps: 0 };
    d.works += 1;
    if (!w.staffed) d.gaps += 1;
    days.set(w.day, d);
  }
  const sorted = [...days.keys()].sort();
  for (const day of sorted) {
    const d = days.get(day);
    if (d.gaps > 0) {
      const upTo = addDays(day, -1) < today ? today : addDays(day, -1);
      return { upTo, daysAhead: daysBetween(today, upTo), gapDay: day, gapWorks: d.gaps };
    }
  }
  const upTo = sorted.length ? sorted[sorted.length - 1] : today;
  return { upTo, daysAhead: daysBetween(today, upTo), gapDay: '', gapWorks: 0 };
};

/**
 * Everything the dashboard shows for [period], from the register rows ([rows] = { registerKey: mergedRows }, loaded wide enough to hold
 * the period). [today] = the report date; [allocation] = allocatedUpTo(); [remarks] = the week's or month's remarks.
 *
 * Every number is a count of rows — the ERP's and the ones the CRM added by hand (the user, 2026-12-21: "how to properly control the
 * dashboard with manual data and ERP data"). [sources] splits each count: { key: { erp, hand } } (the weekly form's keys and their
 * totals); [byHand] lists the rows added by hand in the period, per register, with who added them. A hand row the ERP also has
 * (dupOf) is not counted.
 */
export const reportFigures = ({ rows, period, today, allocation = null, remarks = [] }) => {
  const counted = {};
  for (const [k, list] of Object.entries(rows ?? {})) counted[k] = (list ?? []).filter((r) => !r.dupOf);
  const f = figuresOf({ rows: counted, period, today, allocation, remarks });
  const erpOnly = {};
  for (const [k, list] of Object.entries(counted)) erpOnly[k] = list.filter((r) => r.auto !== false);
  f.sources = splitSources(effectiveCounts(weekCounts(f)), effectiveCounts(weekCounts(figuresOf({ rows: erpOnly, period, today, allocation }))));
  f.byHand = handRowsOf(counted, period);
  return f;
};

/// Each count's { erp, hand }: hand = what the rows added by hand put on top of the ERP's rows (never below 0; erp + hand = the count).
const splitSources = (all, erp) => {
  const out = {};
  for (const k of Object.keys(all)) {
    const hand = Math.max(0, (all[k] ?? 0) - (erp[k] ?? 0));
    out[k] = { erp: (all[k] ?? 0) - hand, hand };
  }
  return out;
};

/// The rows added by hand in [period] (by their own day), per register: { total, people, registers: [{ key, title, count, people }] }.
const handRowsOf = (rows, period) => {
  const registers = [];
  const people = new Set();
  for (const [key, list] of Object.entries(rows)) {
    if (key === 'staff') continue; // a staff request is always typed — it is not a count the ERP could have
    const hand = inRange(list, period.from, period.to).filter((r) => r.auto === false);
    if (!hand.length) continue;
    const who = [...new Set(hand.map((r) => str(r.addedBy || r.by)).filter(Boolean))];
    who.forEach((w) => people.add(w));
    registers.push({ key, title: REGISTERS[key]?.title ?? key, count: hand.length, people: who });
  }
  registers.sort((a, b) => b.count - a.count || a.title.localeCompare(b.title));
  return { total: registers.reduce((s, r) => s + r.count, 0), people: [...people].sort(), registers };
};

const figuresOf = ({ rows, period, today, allocation = null, remarks = [] }) => {
  const p = period;
  const R = (k, col) => inRange(rows[k] ?? [], p.from, p.to, col ? by(rows[k], col) : undefined);

  // 1 clients handled
  const support = R('support');
  const clients = clientsOf(support);
  const typeCounts = { new: 0, followUp: 0, support: 0 };
  for (const t of clients.values()) {
    if (t === 'New enquiry') typeCounts.new += 1;
    else if (t === 'Support / issue') typeCounts.support += 1;
    else typeCounts.followUp += 1;
  }
  const weekly = weeksIn(p.from, p.to).map((w) => ({ ...w, count: clientsOf(inRange(support, w.from, w.to)).size }));

  // 2 trials
  const trialsAll = rows.trials ?? [];
  const booked = inRange(trialsAll, p.from, p.to, by(trialsAll, 'bookedOn'));
  const held = inRange(trialsAll, p.from, p.to, by(trialsAll, 'trialDate'));
  const ahead = today >= p.to ? [] : held.filter((r) => r.cells.status === 'Scheduled' && r.cells.trialDate >= today);
  const complaints = held.filter(hasComplaint);
  const trials = {
    booked: booked.length,
    completed: count(held, (r) => r.cells.status === 'Completed'),
    upcoming: ahead.length,
    postponed: count(held, (r) => r.cells.status === 'Postponed'),
    cancelled: count(held, (r) => r.cells.status === 'Cancelled'),
    complaints: complaints.length,
    complaintsResolved: count(complaints, (r) => r.cells.resolved === true),
    complaintList: complaints.map((r) => ({ bride: r.cells.bride, complaint: str(r.cells.complaint), action: str(r.cells.action), resolved: r.cells.resolved === true })),
  };

  // 3 Nizan vs Team
  const bk = rows.bookings ?? [];
  const works = {
    completed: split(inRange(bk, p.from, p.to, by(bk, 'workDate')).filter((r) => r.cells.workStatus === 'Completed')),
    booked: split(inRange(bk, p.from, p.to, by(bk, 'bookedOn'))),
    startingMessages: split(inRange(bk, p.from, p.to, by(bk, 'startMsgOn'))),
  };

  // 4 verification forms (the forms sent in the period: how many are filled)
  const sent = R('verification');
  const filled = count(sent, (r) => r.cells.filled === true);
  const verification = {
    sent: sent.length,
    filled,
    pending: sent.length - filled,
    pct: sent.length ? Math.round((filled / sent.length) * 100) : null,
    latestSentOn: sent.map((r) => r.cells.sentOn).sort().pop() ?? '',
  };

  // 5 reviews
  const rv = R('reviews').filter((r) => Number(r.cells.stars) >= 1);
  const stars = rv.reduce((s, r) => s + Number(r.cells.stars), 0);
  const negatives = rv.filter((r) => r.cells.negative === true);
  const members = new Map();
  for (const r of negatives) {
    const name = str(r.cells.member) || 'Not named';
    const m = members.get(name) ?? { member: name, count: 0, comments: [] };
    m.count += 1;
    if (str(r.cells.comment)) m.comments.push(str(r.cells.comment));
    members.set(name, m);
  }
  const reviews = {
    count: rv.length,
    average: rv.length ? Math.round((stars / rv.length) * 10) / 10 : null,
    distribution: [5, 4, 3, 2, 1].map((s) => ({ stars: s, count: count(rv, (r) => Number(r.cells.stars) === s) })),
    negative: negatives.length,
    byMember: [...members.values()].sort((a, b) => b.count - a.count || a.member.localeCompare(b.member)),
  };

  // 6 bride photos
  const due = R('photos');
  const pendingPhotos = due.filter((r) => r.cells.received !== true);
  const photos = {
    due: due.length,
    received: due.length - pendingPhotos.length,
    pending: pendingPhotos.length,
    reasons: tally(pendingPhotos.map((r) => str(r.cells.pendingReason) || 'No reason yet')),
  };

  // 7 outsource
  const os = R('outsource');
  const given = outsourceWorks(os);
  const outsource = {
    total: given.length,
    whole: count(given, (w) => w.whole),
    partial: count(given, (w) => w.partial),
    byArtist: tally(os.map((r) => str(r.cells.artist) || 'Not named')),
  };

  // 8 shoots conducted (held: the day has come, not cancelled)
  const sh = R('shoots').filter((r) => r.cells.status !== 'Cancelled' && r.cells.date <= today);
  const shoots = { count: sh.length, list: [...sh].sort((a, b) => a.cells.date.localeCompare(b.cells.date)).map((r) => ({ date: r.cells.date, type: r.cells.type, client: r.cells.client })) };

  // 9 leave
  const lv = R('leave');
  const leave = {
    applied: lv.length,
    sanctioned: count(lv, (r) => r.cells.decision === 'Sanctioned'),
    rejected: count(lv, (r) => r.cells.decision === 'Rejected'),
    pending: count(lv, (r) => r.cells.decision === 'Pending'),
    cancelled: count(lv, (r) => r.cells.decision === 'Cancelled'), // taken back by the person who applied
    list: [...lv].sort((a, b) => a.cells.from.localeCompare(b.cells.from)).map((r) => ({ name: r.cells.appliedBy, from: r.cells.from, to: r.cells.to, decision: r.cells.decision })),
  };

  // 10 & 11 cancelled / postponed
  const ch = R('changes');
  const changes = {
    cancelled: count(ch, (r) => r.cells.type === 'Cancelled'),
    postponed: count(ch, (r) => r.cells.type === 'Postponed'),
    reasons: tally(ch.map((r) => str(r.cells.reason)).filter(Boolean)),
  };

  // 12 & 13 staff
  const open = (rows.staff ?? []).filter((r) => str(r.cells.raisedOn) <= p.to && (str(r.cells.decision) || 'Pending') === 'Pending');
  const staff = {
    allocatedUpTo: allocation?.upTo ?? '',
    daysAhead: allocation?.daysAhead ?? null,
    gapDay: allocation?.gapDay ?? '',
    gapWorks: allocation?.gapWorks ?? 0,
    reportDate: today,
    moreNeeded: open.reduce((s, r) => s + (Number(r.cells.count) || 0), 0),
    requests: open.map((r) => ({ id: r.id, role: r.cells.role, count: Number(r.cells.count) || 0, reason: r.cells.reason, neededBy: r.cells.neededBy ?? '' })),
  };

  return {
    period: p,
    asOf: today,
    kpis: {
      clients: clients.size,
      worksCompleted: works.completed,
      worksBooked: works.booked,
      startingMessages: works.startingMessages,
      trialsCompleted: trials.completed,
      trialsBooked: trials.booked,
      trialComplaints: trials.complaints,
      rating: reviews.average,
      reviews: reviews.count,
    },
    clients: { total: clients.size, ...typeCounts, weekly },
    works,
    trials,
    verification,
    reviews,
    photos,
    outsource,
    shoots,
    leave,
    changes,
    staff,
    remarks,
  };
};

// ── the weekly form ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/// The form's counts (key → label), in the form's order. Before 2026-12-21 a person could type a number over each (overrides).
export const OVERRIDE_FIELDS = {
  newClients: 'New clients',
  followUpClients: 'Follow-up clients',
  supportClients: 'Support / issue clients',
  trialsBooked: 'Trials booked',
  trialsCompleted: 'Trials completed',
  trialsPostponed: 'Trials postponed',
  trialsCancelled: 'Trials cancelled',
  trialComplaints: 'Trial complaints',
  formsSent: 'Forms sent',
  formsFilled: 'Forms filled',
  reviewsReceived: 'Reviews received',
  negativeComments: 'Negative comments',
  completedNizan: 'Completed: Nizan',
  completedTeam: 'Completed: Team',
  bookedNizan: 'Booked: Nizan',
  bookedTeam: 'Booked: Team',
  sentNizan: 'Sent: Nizan',
  sentTeam: 'Sent: Team',
  photosDue: 'Brides due to send photos',
  photosSent: 'Brides who already sent',
  outsourceWhole: 'Whole works assigned',
  outsourcePartial: 'Partial works assigned',
  shoots: 'Number of shoots',
  cancelled: 'Cancelled works',
  postponed: 'Postponed works',
};

export const NOTE_FIELDS = {
  complaintDetails: 2000,
  formsPendingReason: 2000,
  negativeAction: 2000,
  photosPendingDetails: 2000,
  leaveComment: 2000,
  changesReasons: 2000,
  staffWhy: 2000,
  remarks: 4000,
};

/// The form's boxes that are typed, by name.
export const BOX_LABELS = {
  complaintDetails: 'Complaint details and action taken',
  formsPendingReason: 'Reason for pending forms',
  negativeAction: 'Negative comment text and action taken',
  photosPendingDetails: 'Reason for each pending bride',
  leaveComment: 'Leave reason / HR comment',
  changesReasons: 'Reasons for cancelled and postponed works',
  staffWhy: 'Why more staff are needed',
  remarks: 'Remarks',
  mainPendingReason: 'Main pending reason',
  staffAllocatedUpTo: 'Staff allocated up to',
};

/// What is typed in a form as one flat list of boxes: { <note>: text, mainPendingReason, staffAllocatedUpTo } (only the ones given).
export const boxesOf = (typed) => {
  const out = {};
  for (const [k, v] of Object.entries(typed?.notes ?? {})) if (k in NOTE_FIELDS) out[k] = str(v);
  for (const k of ['mainPendingReason', 'staffAllocatedUpTo']) if (typed?.[k] !== undefined) out[k] = str(typed[k]);
  return out;
};

/**
 * Two people can have the same form open: which boxes of [next] change the [saved] form, and which of them somebody else changed since it
 * was opened — [base]: what the form showed when the typing began (an older app sends none: nothing is checked). All are [boxesOf].
 * → { changed: { box: text }, conflicts: [{ key, label, saved }] }
 */
export const typedChanges = (saved, next, base = null) => {
  const changed = {};
  const conflicts = [];
  for (const [k, v] of Object.entries(next)) {
    const now = str(saved[k]);
    if (v === now) continue;
    changed[k] = v;
    if (base && k in base && base[k] !== now) conflicts.push({ key: k, label: BOX_LABELS[k] ?? k, saved: now });
  }
  return { changed, conflicts };
};

const JOIN_MS = 10 * 60 * 1000;
/// The line a save leaves in a form's history: who, when, which boxes. The form saves by itself while somebody types (2027-01-01), so a save
/// within ten minutes of the same person's last line goes into that line, and the lines kept still reach back weeks.
/// → { line, place, was }: [place] the line it goes into, still dated [was] (null: a new line)
export const savedLine = (history, { by, byName, boxes, now }) => {
  const place = history.length - 1;
  const last = history[place];
  const labels = boxes.map((k) => BOX_LABELS[k] ?? k);
  const line = { action: 'saved', at: now, by, byName, note: labels.join(' · ') };
  const since = now - new Date(last?.at ?? NaN);
  const joins = last?.action === 'saved' && String(last.by ?? '') === String(by) && since >= 0 && since < JOIN_MS;
  if (!joins) return { line, place: null, was: null };
  return { line: { ...line, note: [...new Set([...String(last.note ?? '').split(' · ').filter(Boolean), ...labels])].join(' · ') }, place, was: last.at };
};

/// The form's counts as the registers give them.
export const weekCounts = (f) => ({
  newClients: f.clients.new,
  followUpClients: f.clients.followUp,
  supportClients: f.clients.support,
  trialsBooked: f.trials.booked,
  trialsCompleted: f.trials.completed,
  trialsPostponed: f.trials.postponed,
  trialsCancelled: f.trials.cancelled,
  trialComplaints: f.trials.complaints,
  formsSent: f.verification.sent,
  formsFilled: f.verification.filled,
  reviewsReceived: f.reviews.count,
  negativeComments: f.reviews.negative,
  completedNizan: f.works.completed.nizan,
  completedTeam: f.works.completed.team,
  bookedNizan: f.works.booked.nizan,
  bookedTeam: f.works.booked.team,
  sentNizan: f.works.startingMessages.nizan,
  sentTeam: f.works.startingMessages.team,
  photosDue: f.photos.due,
  photosSent: f.photos.received,
  outsourceWhole: f.outsource.whole,
  outsourcePartial: f.outsource.partial,
  shoots: f.shoots.count,
  cancelled: f.changes.cancelled,
  postponed: f.changes.postponed,
});

/// The form's numbers: the registers' counts, and the Auto ones worked out from them.
export const effectiveCounts = (records) => {
  const e = { ...records };
  return {
    ...e,
    clientsTotal: e.newClients + e.followUpClients + e.supportClients,
    formsPending: Math.max(0, e.formsSent - e.formsFilled),
    completedTotal: e.completedNizan + e.completedTeam,
    bookedTotal: e.bookedNizan + e.bookedTeam,
    sentTotal: e.sentNizan + e.sentTeam,
    photosPending: Math.max(0, e.photosDue - e.photosSent),
    outsourceTotal: e.outsourceWhole + e.outsourcePartial,
  };
};

/// What a person typed into the form, cleaned. → { typed } | { error }. Keys left out are not changed (the caller merges). Counts are not
/// typed any more: [overrides] from an older app is ignored (the count comes from the rows).
export const cleanWeekInput = (body = {}) => {
  const typed = {};
  if (body.notes !== undefined) {
    if (body.notes === null || typeof body.notes !== 'object') return { error: 'notes must be an object.' };
    typed.notes = {};
    for (const [k, v] of Object.entries(body.notes)) {
      if (!(k in NOTE_FIELDS)) return { error: `Unknown note: ${k}.` };
      const s = str(v);
      if (s.length > NOTE_FIELDS[k]) return { error: `That note is too long (at most ${NOTE_FIELDS[k]} characters).` };
      typed.notes[k] = s;
    }
  }
  if (body.mainPendingReason !== undefined) typed.mainPendingReason = str(body.mainPendingReason).slice(0, 80);
  if (body.staffAllocatedUpTo !== undefined) {
    const d = str(body.staffAllocatedUpTo);
    if (d && !isRealDay(d)) return { error: 'Staff allocated up to must be a date.' };
    typed.staffAllocatedUpTo = d;
  }
  if (body.preparedByName !== undefined) typed.preparedByName = str(body.preparedByName).slice(0, 80);
  return { typed };
};

/// The numbers typed over the counts before 2026-12-21, beside the registers' counts: [{ key, label, typed, records }] — shown as
/// history, never counted.
export const legacyTyped = (overrides = {}, records = {}) =>
  Object.keys(OVERRIDE_FIELDS)
    .filter((k) => overrides?.[k] != null)
    .map((k) => ({ key: k, label: OVERRIDE_FIELDS[k], typed: Number(overrides[k]), records: records?.[k] ?? 0 }));

/// A part bigger than its whole (filled > sent, sent photos > due). → message | ''
export const countProblems = (e) => {
  if (e.formsFilled > e.formsSent) return 'Forms filled is more than forms sent.';
  if (e.photosSent > e.photosDue) return 'Brides who already sent is more than brides due.';
  return '';
};

/**
 * What is still to be filled in on a period's form — reminders, nothing waits for them ([rows] merged, any range; [typed]: the form). A row
 * the ERP also has is not asked about twice. → [message] (empty = all filled in)
 */
export const stillToFill = ({ rows, period, typed = {}, effective }) => {
  const out = [];
  const R = (k) => inRange(rows[k] ?? [], period.from, period.to).filter((r) => !r.dupOf);
  const notes = typed.notes ?? {};
  const names = (list, col) => list.map((r) => str(r.cells[col]) || 'a row').slice(0, 4).join(', ') + (list.length > 4 ? ` and ${list.length - 4} more` : '');

  const unfilled = R('verification').filter((r) => r.cells.filled !== true && !str(r.cells.pendingReason));
  if (unfilled.length && !str(notes.formsPendingReason)) out.push(`Pending reason needed for unfilled forms (${names(unfilled, 'client')}).`);

  const noPhotos = R('photos').filter((r) => r.cells.received !== true && !str(r.cells.pendingReason));
  if (noPhotos.length && !str(notes.photosPendingDetails)) out.push(`Pending reason needed for brides who have not sent photos (${names(noPhotos, 'bride')}).`);

  const badReviews = R('reviews').filter((r) => r.cells.negative === true && (!str(r.cells.member) || !str(r.cells.action)));
  if (badReviews.length) out.push(`A 1 or 2 star review needs a team member and action (${names(badReviews, 'client')}).`);

  const postponed = R('changes').filter((r) => r.cells.type === 'Postponed' && !r.cells.newDate && r.cells.dateNotFixed !== true);
  if (postponed.length) out.push(`Postponed work needs a new date or "date not fixed" (${names(postponed, 'client')}).`);

  const partial = R('outsource').filter((r) => r.cells.scope === 'Partial' && !str(r.cells.part));
  if (partial.length) out.push(`Partial outsource work needs the part given (${names(partial, 'client')}).`);

  const p = effective ? countProblems(effective) : '';
  if (p) out.push(p);
  return out;
};

/// Is a month's week ([weeksIn], with its [monday]) all in the month, Monday to Sunday?
export const isFullWeek = (w) => w.from === w.monday && w.to === addDays(w.monday, 6);

/// "Week 50 (7 Dec – 13 Dec)" — a week of the monthly form, by its whole dates.
export const weekName = (w) => `Week ${w.week} (${short(w.monday)} – ${short(addDays(w.monday, 6))})`;

export { REGISTERS };
