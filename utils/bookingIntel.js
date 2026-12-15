// BOOKING INTELLIGENCE — the pure rules (2026-12-02; plan: "ERP Restructure — Implementation Guide", part "Booking intelligence").
// A day's LEVEL per region from its planned and booked artist slots; the selling WINDOW a day is in; which free slots are DEAD
// (an empty team slot, a quiet day, a slot freed late); whether a lead has a real event date; a lead's chance of converting; and the
// order the "Leads for open dates" worklist is worked in. Every threshold comes from BookingIntelSettings (defaults: the plan's,
// for the owner to sign — decisions 17–30). No database here: services/bookingIntel.js and services/capacity.js feed it.

export const LEVELS = ['closed', 'quiet', 'open', 'filling', 'last_slots', 'full', 'overflow'];
export const DEAD_KINDS = ['team_slot', 'quiet_day', 'late_freed'];
export const DEAD_STATUSES = ['open', 'offered', 'filled', 'filler', 'expired', 'merged'];
export const OPEN_LEAD_STATUSES = ['New', 'Contacted', 'Qualified', 'Follow-up'];
export const PRIORITIES = ['Hot', 'Warm', 'Nurture', 'Cold'];

export const DEFAULT_INTEL_SETTINGS = Object.freeze({
  // selling windows, in days before the event
  watchDays: 60,
  actDays: 30,
  lastMinuteDays: 7,
  // an empty team slot is worked from this many days out
  teamSlotWithinDays: 30,
  // a quiet day: this share free within quietWithinDays, or lateQuietShare within lateQuietWithinDays
  quietShare: 0.6,
  quietWithinDays: 45,
  lateQuietShare: 0.5,
  lateQuietWithinDays: 14,
  // a slot freed late: freed this many days or fewer before the event ("hot" within lateFreedHotDays)
  lateFreedDays: 21,
  lateFreedHotDays: 7,
  // levels
  lastSlotsMax: 2,
  lastSlotsShare: 0.2,
  fillingShare: 0.5,
  // a lead's chance of converting, by priority, until enough history is learned
  rates: { Hot: 0.5, Warm: 0.25, Nurture: 0.1, Cold: 0 },
  learnRates: true,
  minLeadsToLearn: 30,
  // trials with artists take a slot
  countTrials: true,
  // notifications (off until the owner switches them on)
  alertsOn: false,
  // the same lead is not offered again within this many days
  offerCooldownDays: 3,
});

const num = (v, lo, hi, dflt) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};

/** The settings with every value present and inside its sane range. */
export const normalizeIntelSettings = (raw = {}) => {
  const d = DEFAULT_INTEL_SETTINGS;
  const r = raw ?? {};
  const rates = { ...d.rates };
  for (const p of PRIORITIES) rates[p] = num(r.rates?.[p], 0, 1, d.rates[p]);
  const out = {
    watchDays: Math.round(num(r.watchDays, 7, 180, d.watchDays)),
    actDays: Math.round(num(r.actDays, 2, 120, d.actDays)),
    lastMinuteDays: Math.round(num(r.lastMinuteDays, 0, 60, d.lastMinuteDays)),
    teamSlotWithinDays: Math.round(num(r.teamSlotWithinDays, 1, 120, d.teamSlotWithinDays)),
    quietShare: num(r.quietShare, 0.1, 1, d.quietShare),
    quietWithinDays: Math.round(num(r.quietWithinDays, 1, 180, d.quietWithinDays)),
    lateQuietShare: num(r.lateQuietShare, 0.1, 1, d.lateQuietShare),
    lateQuietWithinDays: Math.round(num(r.lateQuietWithinDays, 1, 60, d.lateQuietWithinDays)),
    lateFreedDays: Math.round(num(r.lateFreedDays, 1, 90, d.lateFreedDays)),
    lateFreedHotDays: Math.round(num(r.lateFreedHotDays, 0, 60, d.lateFreedHotDays)),
    lastSlotsMax: Math.round(num(r.lastSlotsMax, 0, 20, d.lastSlotsMax)),
    lastSlotsShare: num(r.lastSlotsShare, 0, 1, d.lastSlotsShare),
    fillingShare: num(r.fillingShare, 0, 1, d.fillingShare),
    rates,
    learnRates: r.learnRates == null ? d.learnRates : !!r.learnRates,
    minLeadsToLearn: Math.round(num(r.minLeadsToLearn, 5, 10000, d.minLeadsToLearn)),
    countTrials: r.countTrials == null ? d.countTrials : !!r.countTrials,
    alertsOn: r.alertsOn == null ? d.alertsOn : !!r.alertsOn,
    offerCooldownDays: Math.round(num(r.offerCooldownDays, 0, 60, d.offerCooldownDays)),
  };
  // the windows stay in order: last-minute ≤ act ≤ watch
  out.actDays = Math.max(out.actDays, out.lastMinuteDays + 1);
  out.watchDays = Math.max(out.watchDays, out.actDays + 1);
  out.lateFreedHotDays = Math.min(out.lateFreedHotDays, out.lateFreedDays);
  return out;
};

// ── days ────────────────────────────────────────────────────────────────────

const IST_MS = 330 * 60 * 1000;
/** 'YYYY-MM-DD' of [d] in India. '' when it isn't a date. */
export const istDay = (d) => {
  if (d == null || d === '') return '';
  if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  const t = new Date(d).getTime();
  return Number.isFinite(t) ? new Date(t + IST_MS).toISOString().slice(0, 10) : '';
};
/** Whole days from [today] to [day] (both 'YYYY-MM-DD'); negative = past. */
export const daysBetween = (today, day) => Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);

/** The selling window [daysOut] falls in: 'past' | 'last_minute' | 'act' | 'watch' | 'later'. */
export const windowOf = (daysOut, s = DEFAULT_INTEL_SETTINGS) => {
  if (daysOut < 0) return 'past';
  if (daysOut <= s.lastMinuteDays) return 'last_minute';
  if (daysOut <= s.actDays) return 'act';
  if (daysOut <= s.watchDays) return 'watch';
  return 'later';
};

// ── levels ──────────────────────────────────────────────────────────────────

/**
 * A day's level from its { planned, booked, expected } slots:
 *   closed (nothing planned, nothing booked) · overflow (booked above planned, or full and expected demand above planned) · full ·
 *   last_slots (≤ lastSlotsMax free, or under lastSlotsShare) · quiet (≥ quietShare free) · open (≥ fillingShare free) · filling.
 */
export const levelOf = ({ planned = 0, booked = 0, expected = null } = {}, s = DEFAULT_INTEL_SETTINGS) => {
  const p = Math.max(0, Number(planned) || 0);
  const b = Math.max(0, Number(booked) || 0);
  if (p === 0) return b > 0 ? 'overflow' : 'closed';
  if (b > p) return 'overflow';
  const free = p - b;
  if (free === 0) return expected != null && expected > p ? 'overflow' : 'full';
  const share = free / p;
  if (free <= s.lastSlotsMax && share < s.quietShare) return 'last_slots';
  if (share < s.lastSlotsShare) return 'last_slots';
  if (share >= s.quietShare) return 'quiet';
  if (share >= s.fillingShare) return 'open';
  return 'filling';
};

/** A quiet day [daysOut] ahead: ≥ quietShare free within quietWithinDays, or ≥ lateQuietShare within lateQuietWithinDays. */
export const isQuietDay = ({ planned = 0, booked = 0 } = {}, daysOut, s = DEFAULT_INTEL_SETTINGS) => {
  if (planned <= 0 || daysOut < 0) return false;
  const free = Math.max(0, planned - booked);
  if (free === 0) return false;
  const share = free / planned;
  return (share >= s.quietShare && daysOut <= s.quietWithinDays) || (share >= s.lateQuietShare && daysOut <= s.lateQuietWithinDays);
};

/** The expected slots of a day: booked + each open dated lead × its chance. */
export const expectedOf = (booked, weightedLeads) => Math.round((Number(booked || 0) + Number(weightedLeads || 0)) * 10) / 10;

// ── leads ───────────────────────────────────────────────────────────────────

/**
 * Does [lead] have a real event date? Its enquiry date must exist, must not be marked unknown, and must not be the same Indian day it
 * came in (a lead with no date takes "today" by default — Lead.enquiryDate — so the day it came in reads as no date, as the lead
 * demand view does).
 */
export const isDatedLead = (lead) => {
  if (!lead?.enquiryDate) return false;
  if (lead.enquiryDateKnown === false) return false;
  const e = istDay(lead.enquiryDate);
  const came = istDay(lead.leadDate ?? lead.createdAt);
  return !!e && e !== came;
};

/** A lead's chance of converting: [rates] by its priority (no priority = Warm). */
export const chanceOf = (lead, rates = DEFAULT_INTEL_SETTINGS.rates) => {
  const p = PRIORITIES.includes(lead?.priority) ? lead.priority : 'Warm';
  return Number(rates[p] ?? 0);
};

/**
 * The chance per priority learned from past leads ([rows]: { priority, converted, n } per priority over the last 12 months of dated
 * leads whose date has passed). A priority with fewer than [min] leads keeps its default. → { rates, learned: { Hot: n, … } }
 */
export const learnRates = (rows, s = DEFAULT_INTEL_SETTINGS) => {
  const rates = { ...s.rates };
  const learned = {};
  if (!s.learnRates) return { rates, learned };
  for (const r of rows ?? []) {
    if (!PRIORITIES.includes(r?.priority)) continue;
    const n = Number(r.n) || 0;
    if (n < s.minLeadsToLearn) continue;
    rates[r.priority] = Math.round((Number(r.converted) / n) * 1000) / 1000;
    learned[r.priority] = n;
  }
  return { rates, learned };
};

// ── dead slots ──────────────────────────────────────────────────────────────

/**
 * The dead slots of one grid day ([day]: { day, regions: [{ regionId, regionName, morning, evening, total }], teams: [{ id, name,
 * regionId, morning: { of, used, free }, evening, leave }] }) seen [daysOut] ahead:
 *   team_slot — a team's free morning / evening slot, teamSlotWithinDays out or less;
 *   quiet_day — a region that is quiet (isQuietDay).
 * Slots freed late come from freed-slot records (lateFreedCandidates). → [{ key, kind, day, half, regionId, regionName, teamId,
 * teamName, free, planned, window }]
 */
export const deadSlotCandidates = (day, daysOut, s = DEFAULT_INTEL_SETTINGS) => {
  const out = [];
  if (!day || daysOut < 0 || day.blocked) return out;
  const window = windowOf(daysOut, s);
  // a region's quiet day is ONE thing to work: its teams' empty slots fold into it (teamSlotsInQuietRegions) instead of each
  // showing again — team slots are the gaps on otherwise busy days
  const quiet = quietRegionsOf(day, daysOut, s);
  if (daysOut <= s.teamSlotWithinDays) {
    for (const t of day.teams ?? []) {
      if (quiet.has(t.regionId ?? '')) continue;
      for (const half of ['morning', 'evening']) {
        const h = t[half];
        if (!h || h.free <= 0) continue;
        out.push({ key: `${day.day}|team|${t.id}|${half}`, kind: 'team_slot', day: day.day, half, regionId: t.regionId ?? '', regionName: t.regionName ?? '', teamId: t.id, teamName: t.name ?? '', free: h.free, planned: h.of, window });
      }
    }
  }
  for (const r of day.regions ?? []) {
    if (!isQuietDay(r.total, daysOut, s)) continue;
    out.push({ key: `${day.day}|quiet|${r.regionId || 'none'}`, kind: 'quiet_day', day: day.day, half: '', regionId: r.regionId ?? '', regionName: r.regionName ?? '', teamId: '', teamName: '', free: r.total.free, planned: r.total.planned, window });
  }
  return out;
};

/** The regions of [day] that are quiet [daysOut] ahead ('' = region not known). */
export const quietRegionsOf = (day, daysOut, s = DEFAULT_INTEL_SETTINGS) =>
  new Set((day?.regions ?? []).filter((r) => isQuietDay(r.total, daysOut, s)).map((r) => r.regionId ?? ''));

/** The team-slot keys of [day] folded into a quiet day of their region (the sweep closes such an open slot as 'merged'). */
export const teamSlotsInQuietRegions = (day, daysOut, s = DEFAULT_INTEL_SETTINGS) => {
  if (!day || daysOut < 0 || day.blocked || daysOut > s.teamSlotWithinDays) return new Set();
  const quiet = quietRegionsOf(day, daysOut, s);
  const keys = new Set();
  for (const t of day.teams ?? []) {
    if (!quiet.has(t.regionId ?? '')) continue;
    for (const half of ['morning', 'evening']) if (t[half]?.free > 0) keys.add(`${day.day}|team|${t.id}|${half}`);
  }
  return keys;
};

/**
 * Slots freed late that are still free: [freed] = freed-slot records ({ _id, day, half, regionId, leadDays, freedAt }), [gridDays] =
 * Map(day → grid day). A record counts when it was freed lateFreedDays or fewer before its day, the day is not past, and its region
 * still has that half free.
 */
export const lateFreedCandidates = (freed, gridDays, today, s = DEFAULT_INTEL_SETTINGS) => {
  const out = [];
  for (const f of freed ?? []) {
    const daysOut = daysBetween(today, f.day);
    if (daysOut < 0 || f.leadDays == null || f.leadDays > s.lateFreedDays) continue;
    const g = gridDays.get(f.day);
    if (!g || g.blocked) continue;
    const region = (g.regions ?? []).find((r) => (r.regionId ?? '') === (f.regionId ?? ''));
    const cell = region?.[f.half] ?? g.all?.[f.half];
    if (!cell || cell.free <= 0) continue;
    out.push({
      key: `${f.day}|late|${f._id}`, kind: 'late_freed', day: f.day, half: f.half, regionId: f.regionId ?? '', regionName: region?.regionName ?? '', teamId: '', teamName: '',
      free: cell.free, planned: cell.planned, window: windowOf(daysOut, s), hot: daysOut <= s.lateFreedHotDays, freedSlotId: String(f._id), bookingId: f.bookingId ? String(f.bookingId) : '',
    });
  }
  return out;
};

// ── the "Leads for open dates" order ─────────────────────────────────────────

const URGENCY = { late_freed: 0, last_minute: 1, act: 2, watch: 3, later: 4, past: 9 };
const LEVEL_PULL = { quiet: 0, open: 1, filling: 2, last_slots: 3, full: 8, overflow: 9, closed: 9 };
const PRIORITY_RANK = { Hot: 0, Warm: 1, Nurture: 2, Cold: 3 };

/**
 * The sort key of an open lead on a date with free slots ([row]: { daysOut, level, lateFreed, priority, lastTouchAt }). Smaller first —
 * the Sales guide's daily routine: (1) a slot freed late on her date, (2) a Hot lead on a last-slots date (close with the advance today),
 * (3) the rest: the nearest selling window, then the emptier date, then hotter leads, then the one not contacted longest.
 */
export const leadRankKey = (row, s = DEFAULT_INTEL_SETTINGS) => [
  row.lateFreed ? 0 : row.priority === 'Hot' && row.level === 'last_slots' ? 1 : 2,
  row.lateFreed ? URGENCY.late_freed : URGENCY[windowOf(row.daysOut, s)] ?? 9,
  LEVEL_PULL[row.level] ?? 9,
  PRIORITY_RANK[row.priority] ?? 1,
  row.lastTouchAt ? new Date(row.lastTouchAt).getTime() : 0,
];
export const compareKeys = (a, b) => {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0);
  }
  return 0;
};

/** Can [lead] be offered again (not offered within offerCooldownDays)? */
export const offerable = (lead, now = new Date(), s = DEFAULT_INTEL_SETTINGS) => {
  const at = lead?.intelLastOfferedAt ? new Date(lead.intelLastOfferedAt).getTime() : 0;
  return !at || now.getTime() - at >= s.offerCooldownDays * 86_400_000;
};

// ── the calendar's works list (GET /api/booking-intel/works) ─────────────────

/** A phone's last 10 digits ('' when it has fewer than 10) — how one client is known across bookings. */
export const phoneKey = (p) => {
  const d = String(p ?? '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : '';
};

/** The ways a 10-digit phone is commonly typed, to find a client's other bookings with one indexed `$in`. */
export const phoneVariants = (key) => (key ? [key, `+91${key}`, `91${key}`, `0${key}`, `+91 ${key}`, `+91-${key}`] : []);

/** An influencer work: ticked, or (works from before the tick) "influencer" in the client name, the service, the remarks or a package. */
export const isInfluencerBooking = (b) => {
  if (b?.influencerWork === true) return true;
  const says = (s) => String(s ?? '').toLowerCase().includes('influencer');
  return says(b?.customerName) || says(b?.service) || says(b?.internalRemarks) || (b?.bookingItems ?? []).some((i) => says(i?.service) || says(i?.internalRemarks));
};

/** A package's status (its own, else the booking's), lower-case; nothing set = pending. */
export const workStatusOf = (booking, itemIndex = -1) => {
  const own = itemIndex >= 0 ? String(booking?.bookingItems?.[itemIndex]?.status ?? '').trim() : '';
  return (own || String(booking?.status ?? '').trim() || 'pending').toLowerCase();
};

/** "Ayesha Rahman" → "A. R." — what a login that may only look (not act) sees instead of a client's name. */
export const initialsOf = (name) =>
  String(name ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((w) => `${w[0].toUpperCase()}.`)
    .join(' ') || 'Client';

/**
 * Is each booking a REPEAT client's — the same phone booked earlier? [earliestByPhone]: phoneKey → the first time that phone booked
 * (ms). A client's first booking is not a repeat.
 */
export const isRepeatBooking = (b, earliestByPhone) => {
  const k = phoneKey(b?.phone);
  if (!k || !earliestByPhone.has(k)) return false;
  const at = new Date(b?.createdAt ?? 0).getTime();
  return earliestByPhone.get(k) < at;
};

// ── money at risk, matching leads, results (the Today board, the dead-slot table, Results) ──

/** How many works (a package on a date) a booking has: each package's dates, or the booking's own dates; at least one. */
export const workCountOf = (b) => {
  const items = Array.isArray(b?.bookingItems) ? b.bookingItems : [];
  if (items.length) return items.reduce((n, i) => n + Math.max(1, Array.isArray(i?.selectedDates) ? i.selectedDates.length : 0), 0);
  return Math.max(1, Array.isArray(b?.selectedDates) ? b.selectedDates.length : 0);
};

/**
 * What one artist slot is worth: the average value of one work (the booking's amount after discount ÷ its works) over [bookings].
 * Fewer than [min] bookings → [fallback] (an owner-set figure), so a new studio is not judged on three bookings. Rounded to ₹100.
 */
export const averageWorkValue = (bookings, { fallback = 15000, min = 20 } = {}) => {
  let sum = 0;
  let works = 0;
  let n = 0;
  for (const b of bookings ?? []) {
    const net = Math.max(0, (Number(b?.totalPrice) || 0) - (Number(b?.discountAmount) || 0));
    if (net <= 0) continue;
    sum += net;
    works += workCountOf(b);
    n += 1;
  }
  if (n < min || works === 0) return { value: fallback, from: n, learned: false };
  return { value: Math.round(sum / works / 100) * 100, from: n, learned: true };
};

/** The money a dead slot stands for: its free slots × what one slot is worth. */
export const atRiskOf = (slot, slotValue) => Math.max(0, Number(slot?.free) || 0) * Math.max(0, Number(slotValue) || 0);

const PRIORITY_PULL = { Hot: 0, Warm: 1, Nurture: 2, Cold: 3 };

/**
 * The leads who could fill a dead slot: their event date within [near] days of the slot's day, in its region (a lead or a slot whose
 * region is not known matches any region). The slot's own day first, then the nearer dates, hotter leads, those not offered lately.
 * [leads]: [{ id, day, regionId, priority, offerable }] → [{ ...lead, daysAway }] (daysAway: the lead's day − the slot's day).
 */
export const matchLeadsToSlot = (slot, leads, { near = 3 } = {}) => {
  const out = [];
  for (const l of leads ?? []) {
    const away = daysBetween(slot.day, l.day);
    if (Math.abs(away) > near) continue;
    if (slot.regionId && l.regionId && l.regionId !== slot.regionId) continue;
    out.push({ ...l, daysAway: away });
  }
  return out.sort(
    (a, b) =>
      Math.abs(a.daysAway) - Math.abs(b.daysAway) ||
      (PRIORITY_PULL[a.priority] ?? 1) - (PRIORITY_PULL[b.priority] ?? 1) ||
      Number(b.offerable !== false) - Number(a.offerable !== false) ||
      String(a.id).localeCompare(String(b.id)),
  );
};

/** The Monday of [day]'s week ('YYYY-MM-DD'). */
export const weekStartOf = (day) => {
  const t = Date.parse(`${day}T00:00:00Z`);
  const dow = (new Date(t).getUTCDay() + 6) % 7; // Monday = 0
  return new Date(t - dow * 86_400_000).toISOString().slice(0, 10);
};

/**
 * Dead slots week by week, by what became of them: filled (booked), filler (a trial / shoot / training put in), expired (the day
 * passed unsold), still open (open or offered). Slots folded into a quiet day (merged) are not counted twice. Fill rate = (filled +
 * filler) ÷ the ones that are settled (filled + filler + expired); null while none is settled.
 */
export const resultsByWeek = (slots, today) => {
  const weeks = new Map();
  for (const s of slots ?? []) {
    if (s.status === 'merged') continue;
    const w = weekStartOf(s.day);
    const row = weeks.get(w) ?? { week: w, found: 0, filled: 0, filler: 0, expired: 0, open: 0, freeSlots: 0 };
    row.found += 1;
    row.freeSlots += Math.max(0, Number(s.free) || 0);
    if (s.status === 'filled') row.filled += 1;
    else if (s.status === 'filler') row.filler += 1;
    else if (s.status === 'expired' || (s.day < today && ['open', 'offered'].includes(s.status))) row.expired += 1;
    else row.open += 1;
    weeks.set(w, row);
  }
  return [...weeks.values()]
    .sort((a, b) => a.week.localeCompare(b.week))
    .map((r) => {
      const settled = r.filled + r.filler + r.expired;
      return { ...r, fillRate: settled ? Math.round(((r.filled + r.filler) / settled) * 100) / 100 : null };
    });
};
