// The CEO's sales dashboard (GET /api/ceo/sales, /api/ceo/sales/reports) — the rules, pure (tests/ceoSales.test.js). The service
// (services/ceoSales.js) loads the leads and bookings; everything here only counts them, so the figures follow the rules the rest
// of the CRM already uses:
//  • a lead's day = leadDate, else createdAt (IST) — marketingLeadStages.leadDay, as the Lead Report and the Sales Dashboard;
//  • a sale = a booking not cancelled / rejected / lost / draft / pending, entered by someone whose bookings count (salesRules.js);
//  • a booking's event days = its selected dates (or its packages'), else its first day — crmCare.eventDaysOf;
//  • first reply = speed to lead (utils/leadResponse.js): working minutes, leads that came in on their own (forms, website).
import { SOURCE_GROUPS, isQualified, leadDay, leadSourceGroup, sourceKeyOf, sourceLabelOf } from './marketingLeadStages.js';
import { isDatedLead, istDay } from './bookingIntel.js';
import { eventDaysOf } from './crmCare.js';
import { addDays, istWeekStart } from './istDate.js';

const NOT_A_SALE = new Set(['cancelled', 'canceled', 'rejected', 'lost', 'draft', 'pending']);
const lc = (v) => String(v ?? '').trim().toLowerCase();
const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const DAY_MS = 86400000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A booking that is a sale ([counts] = salesRules.makeCountsTowardSales; absent = it counts). */
export const isSaleBooking = (b, counts) => !NOT_A_SALE.has(lc(b?.status)) && (counts ? counts(b) : true);

/** Days from IST day [a] to IST day [b] (b − a). */
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

/** 'YYYY-MM' of the month [n] months after the month of IST day [day]. */
export const monthAfter = (day, n) => {
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7)) - 1 + n;
  const yy = y + Math.floor(m / 12);
  const mm = ((m % 12) + 12) % 12;
  return `${yy}-${String(mm + 1).padStart(2, '0')}`;
};

/** A name typed all in small letters, written with capitals ("kannur" → "Kannur"); any other spelling is kept as typed. */
export const niceName = (raw) => {
  const t = String(raw ?? '').trim();
  return t && t === t.toLowerCase() ? t.replace(/(^|[\s(/-])(\p{L})/gu, (_, sep, ch) => sep + ch.toUpperCase()) : t;
};

/** Where a lead is: its district, else its city, region, or the place typed in — '' when none. */
export const placeOfLead = (l) => [l?.district, l?.city, l?.region, l?.location].map((v) => String(v ?? '').trim()).find(Boolean) ?? '';

/** Where a booking is: its region, else its district. */
export const placeOfBooking = (b) => [b?.region, b?.district].map((v) => String(v ?? '').trim()).find(Boolean) ?? '';

/**
 * Count [items] by [keyOf] (case and spacing ignored; the first spelling seen names it) → [{ name, count }], the most first; past
 * [top] the rest are one "Others" row; an empty key is "Not set" (always last).
 */
export const countBy = (items, keyOf, { top = 6, value } = {}) => {
  const m = new Map();
  for (const it of items) {
    const raw = String(keyOf(it) ?? '').trim();
    const k = raw ? raw.toLowerCase().replace(/\s+/g, ' ') : '';
    const row = m.get(k) ?? { name: raw || 'Not set', count: 0, ...(value ? { value: 0 } : {}) };
    // a spelling with capitals wins over one typed all in small letters ("Kannur" over "kannur")
    if (raw && row.name === row.name.toLowerCase() && raw !== raw.toLowerCase()) row.name = raw;
    row.count += 1;
    if (value) row.value = round2(row.value + (Number(value(it)) || 0));
    m.set(k, row);
  }
  const notSet = m.get('');
  m.delete('');
  for (const row of m.values()) row.name = niceName(row.name);
  const rows = [...m.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const out = rows.slice(0, top);
  const rest = rows.slice(top);
  if (rest.length) out.push({ name: 'Others', count: rest.reduce((s, r) => s + r.count, 0), ...(value ? { value: round2(rest.reduce((s, r) => s + r.value, 0)) } : {}) });
  if (notSet) out.push(notSet);
  return out;
};

/** Is the lead booked: Converted, or a booking was made from it. */
export const isBookedLead = (l) => l?.status === 'Converted' || !!l?.bookingId;

/** Leads → the funnel: Leads ⊇ Contacted ⊇ Qualified ⊇ Booked (a later stage has passed the earlier ones), and Lost beside it. */
export const funnelOf = (leads) => {
  const booked = (l) => isBookedLead(l);
  const qualified = (l) => booked(l) || isQualified(l?.status);
  const contacted = (l) => qualified(l) || (l?.status && l.status !== 'New') || !!l?.firstContactAt;
  return {
    stages: [
      { key: 'leads', label: 'Leads', count: leads.length },
      { key: 'contacted', label: 'Contacted', count: leads.filter(contacted).length },
      { key: 'qualified', label: 'Qualified', count: leads.filter(qualified).length },
      { key: 'booked', label: 'Booked', count: leads.filter(booked).length },
    ],
    lost: leads.filter((l) => ['Lost', 'Pending Lost Approval'].includes(l?.status)).length,
  };
};

/** The lead's event day: the booked event (eventDate), else the date the client asked about (when one was given) — or null. */
export const eventDayOfLead = (l) => {
  if (l?.eventDate) return istDay(l.eventDate);
  if (isDatedLead(l)) return istDay(l.enquiryDate);
  return null;
};

export const LEAD_TIME_BUCKETS = [
  { label: 'Under 30 days', min: 0, max: 29 },
  { label: '30 to 59', min: 30, max: 59 },
  { label: '60 to 89', min: 60, max: 89 },
  { label: '90 to 119', min: 90, max: 119 },
  { label: '120 or more', min: 120, max: Infinity },
];

/** How far ahead clients come: days from the lead to its event, in buckets; leads with no event date (or one before the lead) apart. */
export const leadTimeOf = (leads) => {
  const buckets = LEAD_TIME_BUCKETS.map((b) => ({ label: b.label, count: 0 }));
  let undated = 0;
  for (const l of leads) {
    const ev = eventDayOfLead(l);
    const came = leadDay(l);
    const d = ev && came ? daysBetween(came, ev) : null;
    if (d == null || d < 0) {
      undated += 1;
      continue;
    }
    buckets[LEAD_TIME_BUCKETS.findIndex((b) => d >= b.min && d <= b.max)].count += 1;
  }
  return { buckets, dated: leads.length - undated, undated };
};

/** Leads by where they came from (the Lead Report's sources). */
export const bySourceOf = (leads) => countBy(leads, (l) => sourceLabelOf(sourceKeyOf(l?.source)), { top: 6 });

/**
 * Event days booked per month: the sales among [bookings], each of their event days in [months] ('YYYY-MM', in order) counted once.
 * → [{ month, label: 'Dec', year, count }]
 */
export const eventDaysByMonth = (bookings, months, counts) => {
  const tally = new Map(months.map((m) => [m, 0]));
  for (const b of bookings) {
    if (!isSaleBooking(b, counts)) continue;
    for (const day of eventDaysOf(b)) {
      const m = day.slice(0, 7);
      if (tally.has(m)) tally.set(m, tally.get(m) + 1);
    }
  }
  return months.map((m) => ({ month: m, label: MONTHS[Number(m.slice(5, 7)) - 1], year: Number(m.slice(0, 4)), count: tally.get(m) }));
};

/** The sales among [bookings]: how many, their order value (package + add-ons) and the advance taken. */
export const salesTotals = (bookings, counts) => {
  const s = bookings.filter((b) => isSaleBooking(b, counts));
  return {
    bookings: s.length,
    value: round2(s.reduce((t, b) => t + Math.max(0, Number(b.totalPrice) || 0), 0)),
    advance: round2(s.reduce((t, b) => t + (Number(b.advanceAmount) || 0), 0)),
  };
};

/** Sales by region (the booking's region, else its district): how many and their order value. */
export const byRegionOf = (bookings, counts) =>
  countBy(bookings.filter((b) => isSaleBooking(b, counts)), placeOfBooking, { top: 6, value: (b) => Math.max(0, Number(b.totalPrice) || 0) });

/**
 * The open alerts: follow-ups past their time, and leads someone wants to mark Lost (waiting for a manager). [now] = an instant.
 */
export const alertsOf = (openLeads, now) => {
  const t = new Date(now).getTime();
  const overdueFollowUps = openLeads.filter((l) => l?.status === 'Follow-up' && l.followUpDate && new Date(l.followUpDate).getTime() < t).length;
  const lostApprovals = openLeads.filter((l) => l?.status === 'Pending Lost Approval').length;
  return { total: overdueFollowUps + lostApprovals, overdueFollowUps, lostApprovals };
};

/**
 * Who needs a person now: leads still waiting for their first contact ([rows] = { lead, response } with utils/leadResponse.responseOf),
 * the longest wait first — where, the event (in how many days), how hot, from where, who has it. No names or numbers: the CEO
 * sees the queue, not the clients.
 */
export const waitingQueue = (rows, { today, targetMinutes, names = new Map(), limit = 6 } = {}) =>
  rows
    .filter((r) => r.response?.state === 'waiting')
    .sort((a, b) => b.response.waitingMinutes - a.response.waitingMinutes)
    .slice(0, limit)
    .map(({ lead, response }) => {
      const ev = eventDayOfLead(lead);
      return {
        id: idOf(lead._id),
        place: placeOfLead(lead),
        eventType: String(lead.eventType ?? '').trim(),
        eventInDays: ev && today ? daysBetween(today, ev) : null,
        priority: lead.priority ?? '',
        source: sourceLabelOf(sourceKeyOf(lead.source)),
        assignee: names.get(idOf(lead.assignedTo)) ?? '',
        waitingMinutes: response.waitingMinutes,
        late: targetMinutes != null && response.waitingMinutes > targetMinutes,
      };
    });

/**
 * The sales team over the leads: per person they are assigned to (none = "Unassigned") — leads, contacted, qualified, booked, the
 * share booked, and the median first reply on their leads that came in on their own ([responses] = Map(leadId → responseOf)).
 */
export const teamOf = (leads, { responses = new Map(), names = new Map() } = {}) => {
  const groups = new Map();
  for (const l of leads) {
    const k = idOf(l.assignedTo);
    groups.set(k, [...(groups.get(k) ?? []), l]);
  }
  const median = (xs) => {
    const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
    if (!s.length) return null;
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
  };
  return [...groups.entries()]
    .map(([k, list]) => {
      const f = funnelOf(list).stages;
      const booked = f[3].count;
      const replies = list.map((l) => responses.get(idOf(l._id))).filter((r) => r?.state === 'contacted').map((r) => r.minutes);
      return {
        id: k,
        name: k ? names.get(k) || 'Former staff' : 'Unassigned',
        leads: list.length,
        contacted: f[1].count,
        qualified: f[2].count,
        booked,
        conversionPct: list.length ? Math.round((booked / list.length) * 1000) / 10 : 0,
        medianReplyMinutes: median(replies),
      };
    })
    .sort((a, b) => b.leads - a.leads || b.booked - a.booked || a.name.localeCompare(b.name));
};

/** The reports' window: [from, to] as asked (IST days, from ≤ to, at most 400 days), else the last six months to today. */
export const reportWindow = (q, today) => {
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  const from = DAY.test(String(q?.from ?? '')) ? q.from : `${monthAfter(today, -5)}-01`;
  const to = DAY.test(String(q?.to ?? '')) ? q.to : today;
  if (from > to) return { ok: false, message: 'The start date is after the end date.' };
  if (daysBetween(from, to) > 400) return { ok: false, message: 'Pick at most 400 days.' };
  return { ok: true, from, to };
};

// ── Filters (the CEO's "Advanced filters", 2026-12-04) ──────────────────────────────────────────────────────────────────────────

/** A filter value meaning "not set" (no place, nobody assigned, …). */
export const NONE = '__none__';
export const LEAD_PRIORITY_NAMES = ['Hot', 'Warm', 'Nurture', 'Cold'];
const keyOf = (v) => lc(v).replace(/\s+/g, ' ');
// a repeated parameter (place[]=a&place[]=b — what the app sends) keeps a value with a comma in it whole; a plain one is a comma list
const listOf = (v) =>
  (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : String(v ?? '').split(','))
    .map((x) => String(x).trim())
    .filter(Boolean)
    .slice(0, 50);

/**
 * The filters a request asks for (each a comma list; NONE = "not set") → { places, sources, salespeople, eventTypes, priorities },
 * each a Set (lower case; salespeople = user ids). An empty Set = not filtered.
 */
export const parseSalesFilter = (q = {}) => ({
  places: new Set(listOf(q.place).map(keyOf)),
  sources: new Set(listOf(q.source).map(keyOf)),
  salespeople: new Set(listOf(q.salesperson)),
  eventTypes: new Set(listOf(q.eventType).map(keyOf)),
  priorities: new Set(listOf(q.priority).map(keyOf)),
});

export const isFiltered = (f) => !!f && Object.values(f).some((set) => set.size > 0);

const hit = (set, value) => set.size === 0 || set.has(value || NONE);
const sourceKey = (l) => keyOf(sourceLabelOf(sourceKeyOf(l?.source)));

/** Does a lead pass the filters: its place, source (as the Lead Report names it), who has it, event type and priority. */
export const leadMatches = (f, l) =>
  !isFiltered(f) ||
  (hit(f.places, keyOf(placeOfLead(l))) &&
    hit(f.sources, sourceKey(l)) &&
    hit(f.salespeople, idOf(l?.assignedTo)) &&
    hit(f.eventTypes, keyOf(l?.eventType)) &&
    hit(f.priorities, keyOf(l?.priority)));

/**
 * Does a booking pass the filters. Place: its region, its district or its lead's place. Salesperson: the one credited
 * (salesPersonId), else its lead's owner — as the sales-by-salesperson report. Source, event type and priority are the lead's: a
 * booking made without a lead ([lead] null) has none, so it passes none of those three.
 */
export const bookingMatches = (f, b, lead) => {
  if (!isFiltered(f)) return true;
  if (f.places.size) {
    const places = [b?.region, b?.district, lead ? placeOfLead(lead) : ''].map(keyOf).filter(Boolean);
    if (!(places.length ? places.some((p) => f.places.has(p)) : f.places.has(NONE))) return false;
  }
  if (f.salespeople.size && !f.salespeople.has(idOf(b?.salesPersonId) || idOf(lead?.assignedTo) || NONE)) return false;
  for (const [set, value] of [
    [f.sources, lead ? sourceKey(lead) : null],
    [f.eventTypes, lead ? keyOf(lead.eventType) : null],
    [f.priorities, lead ? keyOf(lead.priority) : null],
  ]) {
    if (set.size && (value == null || !set.has(value || NONE))) return false;
  }
  return true;
};

/** Do any of the filters only a lead can answer (source, event type, priority) apply. */
export const usesLeadOnlyFilters = (f) => !!f && (f.sources.size > 0 || f.eventTypes.size > 0 || f.priorities.size > 0);

const lastDayOfMonth = (ym) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();

/**
 * The Overview's period ([q.period]: today | week (default) | month | last_month | 7d | 30d | custom with [q.from]..[q.to]) and the one it is
 * compared with → { ok, key, from, to, prevFrom, prevTo, label, prevLabel } (IST days), or { ok: false, message }.
 */
export const overviewPeriod = (q = {}, today) => {
  const key = String(q.period ?? 'week').trim() || 'week';
  const span = (from, to, label, prevLabel) => {
    const n = daysBetween(from, to) + 1;
    return { ok: true, key, from, to, prevFrom: addDays(from, -n), prevTo: addDays(from, -1), label, prevLabel };
  };
  switch (key) {
    case 'today':
      return span(today, today, 'Today', 'yesterday');
    case 'week': {
      const from = istWeekStart(today);
      return { ok: true, key, from, to: today, prevFrom: addDays(from, -7), prevTo: addDays(today, -7), label: 'This week', prevLabel: 'the same days last week' };
    }
    case 'month': {
      const from = `${today.slice(0, 7)}-01`;
      const prevMonth = monthAfter(today, -1);
      const day = Math.min(Number(today.slice(8, 10)), lastDayOfMonth(prevMonth));
      return { ok: true, key, from, to: today, prevFrom: `${prevMonth}-01`, prevTo: `${prevMonth}-${String(day).padStart(2, '0')}`, label: 'This month', prevLabel: 'the same days last month' };
    }
    case 'last_month': {
      const ym = monthAfter(today, -1);
      const pm = monthAfter(today, -2);
      return {
        ok: true,
        key,
        from: `${ym}-01`,
        to: `${ym}-${String(lastDayOfMonth(ym)).padStart(2, '0')}`,
        prevFrom: `${pm}-01`,
        prevTo: `${pm}-${String(lastDayOfMonth(pm)).padStart(2, '0')}`,
        label: 'Last month',
        prevLabel: 'the month before',
      };
    }
    case '7d':
      return span(addDays(today, -6), today, 'Last 7 days', 'the 7 days before');
    case '30d':
      return span(addDays(today, -29), today, 'Last 30 days', 'the 30 days before');
    case 'custom': {
      const DAY = /^\d{4}-\d{2}-\d{2}$/;
      const from = String(q.from ?? '');
      const to = String(q.to ?? '');
      if (!DAY.test(from) || !DAY.test(to)) return { ok: false, message: 'Pick a start and an end date.' };
      if (from > to) return { ok: false, message: 'The start date is after the end date.' };
      if (to > today) return { ok: false, message: 'The end date is after today.' };
      if (daysBetween(from, to) > 400) return { ok: false, message: 'Pick at most 400 days.' };
      return span(from, to, 'Your dates', 'the same number of days before');
    }
    default:
      return { ok: false, message: 'Unknown period.' };
  }
};

/**
 * What the filters can offer, from [leads] (the last year's): places and event types the leads carry (the most used first), the
 * sources, the people leads are assigned to ([names] = Map(userId → name); anyone not found = "Former staff", nobody =
 * "Unassigned"), and the priorities.
 */
export const filterOptionsOf = (leads, names = new Map()) => {
  const named = (rows) => rows.filter((r) => r.name !== 'Others' && r.name !== 'Not set').map((r) => r.name);
  const people = new Map();
  let unassigned = false;
  for (const l of leads) {
    const id = idOf(l?.assignedTo);
    if (!id) unassigned = true;
    else if (!people.has(id)) people.set(id, names.get(id) || 'Former staff');
  }
  return {
    places: named(countBy(leads, placeOfLead, { top: 80 })),
    sources: SOURCE_GROUPS.map((g) => g.label), // the four lead sources, always all four (2026-12-08)
    salespeople: [
      ...[...people.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
      ...(unassigned ? [{ id: NONE, name: 'Unassigned' }] : []),
    ],
    eventTypes: named(countBy(leads, (l) => l?.eventType, { top: 30 })),
    priorities: LEAD_PRIORITY_NAMES,
  };
};

// ── The Overview after the user's mockup (2026-12-08): leads, conversions and revenue, week by week ──────────────────────────────
//  • a conversion = a lead that came in the period (or week) and has been booked (isBookedLead) — the funnel's "Booked" and the
//    sales team's "Conversion", so a recent week still has time to convert;
//  • revenue = sales made in the period: the package + add-ons value of bookings on the day they were made (salesTotals);
//  • sources = the four lead sources (utils/marketingLeadStages.js SOURCE_GROUPS), every older spelling counted in its group.

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const dayNum = (day) => Number(day.slice(8, 10));
const monOf = (day) => MONTHS[Number(day.slice(5, 7)) - 1];
const weekdayOf = (day) => WEEKDAYS[new Date(`${day}T12:00:00Z`).getUTCDay()];
const ymLastDay = (ym) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();
const minDay = (a, b) => (a < b ? a : b);

/** "9–15 Nov", "29 Nov – 5 Dec", "8 Dec" — a bucket's days. */
export const spanLabel = (from, to) => {
  if (from === to) return `${dayNum(from)} ${monOf(from)}`;
  if (from.slice(0, 7) === to.slice(0, 7)) return `${dayNum(from)}–${dayNum(to)} ${monOf(to)}`;
  return `${dayNum(from)} ${monOf(from)} – ${dayNum(to)} ${monOf(to)}`;
};

/**
 * The chart's columns for the period [p] (overviewPeriod) on IST day [today] → [{ key, label, from, to, future }]:
 *  today / this week → the 7 days of this week (Mon–Sun) · this month / last month → its weeks (1–7, 8–14, 15–21, 22–28, 29–end, "Week 1"…)
 *  · last 7 days → each day · last 30 days → 7-day spans back from its last day · your dates → days (≤ 14), 7-day spans (≤ 92), else months.
 * A column after today is `future` (the app leaves it empty).
 */
export const chartBuckets = (p, today) => {
  const days = (from, to) => {
    const out = [];
    for (let d = from; d <= to; d = addDays(d, 1)) out.push({ key: d, label: `${weekdayOf(d)} ${dayNum(d)}`, from: d, to: d });
    return out;
  };
  // n-day spans counted back from the last day, so the latest span is whole and only the first may be short
  const spans = (from, to, n) => {
    const out = [];
    for (let end = to; end >= from; end = addDays(end, -n)) {
      const start = [addDays(end, -(n - 1)), from].sort().pop();
      out.unshift({ key: start, label: spanLabel(start, end), from: start, to: end });
    }
    return out;
  };
  let cols;
  switch (p.key) {
    case 'today':
    case 'week': {
      const from = istWeekStart(today);
      cols = days(from, addDays(from, 6));
      break;
    }
    case 'month':
    case 'last_month': {
      const ym = p.from.slice(0, 7);
      const last = ymLastDay(ym);
      cols = [];
      for (let i = 0, start = 1; start <= last; i += 1, start += 7) {
        const end = Math.min(start + 6, last);
        cols.push({ key: `w${i + 1}`, label: `Week ${i + 1}`, from: `${ym}-${String(start).padStart(2, '0')}`, to: `${ym}-${String(end).padStart(2, '0')}` });
      }
      break;
    }
    case '7d':
      cols = days(p.from, p.to);
      break;
    case '30d':
      cols = spans(p.from, p.to, 7);
      break;
    default: {
      const n = daysBetween(p.from, p.to) + 1;
      if (n <= 14) cols = days(p.from, p.to);
      else if (n <= 92) cols = spans(p.from, p.to, 7);
      else {
        cols = [];
        for (let ym = p.from.slice(0, 7); ym <= p.to.slice(0, 7); ym = monthAfter(`${ym}-01`, 1)) {
          const from = ym === p.from.slice(0, 7) ? p.from : `${ym}-01`;
          const to = ym === p.to.slice(0, 7) ? p.to : `${ym}-${String(ymLastDay(ym)).padStart(2, '0')}`;
          cols.push({ key: ym, label: `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(2, 4)}`, from, to });
        }
      }
    }
  }
  return cols.map((c) => ({ ...c, future: c.from > today }));
};

/** A change in per cent, one decimal (null when there was nothing before). */
export const pctChange = (now, before) => (before > 0 ? Math.round(((now - before) / before) * 1000) / 10 : null);
/** [part] of [whole] in per cent, one decimal (0 when the whole is 0). */
export const pctOf = (part, whole) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);

/** The four lead sources of [leads], all four even at 0, in the user's order → [{ key, label, count, pct }]. */
export const sourceShares = (leads) => {
  const counts = new Map(SOURCE_GROUPS.map((g) => [g.key, 0]));
  for (const l of leads) {
    const k = leadSourceGroup(l?.source).key;
    counts.set(k, counts.get(k) + 1);
  }
  return SOURCE_GROUPS.map((g) => ({ key: g.key, label: g.label, count: counts.get(g.key), pct: pctOf(counts.get(g.key), leads.length) }));
};

/**
 * What the figures say, in plain sentences (at most four) → [{ tone: good | bad | info, text }]: the leads against the period before,
 * the conversion rate, the revenue against the month's target (else against the period before), and the biggest source.
 */
export const insightsOf = ({ kpis, prevLabel, periodPhrase: phrase, target, sources }) => {
  const out = [];
  const change = (now, before) => pctChange(now, before);
  const lc = pctChange(kpis.leads, kpis.leadsPrev);
  if (kpis.leads === 0 && kpis.leadsPrev === 0) out.push({ tone: 'info', text: `No leads came in ${phrase}.` });
  else if (lc == null) out.push({ tone: 'info', text: `${kpis.leads} lead${kpis.leads === 1 ? '' : 's'} came in ${phrase}.` });
  else if (lc === 0) out.push({ tone: 'info', text: `Leads are level with ${prevLabel}.` });
  else out.push({ tone: lc > 0 ? 'good' : 'bad', text: `Leads are ${lc > 0 ? 'up' : 'down'} by ${Math.abs(lc)}% compared to ${prevLabel}.` });
  if (kpis.leads > 0) {
    const before = kpis.leadsPrev > 0 ? kpis.conversionPctPrev : null;
    const tone = before == null || kpis.conversionPct === before ? 'info' : kpis.conversionPct > before ? 'good' : 'bad';
    out.push({ tone, text: `Conversion rate is ${kpis.conversionPct}% ${phrase}${before == null ? '' : ` (${before}% ${prevLabel})`}.` });
  }
  if (target?.amount > 0) {
    const tone = target.achievedPct >= target.expectedPct ? 'good' : 'bad';
    out.push({ tone, text: `Revenue achieved ${target.achievedPct}% of the ${target.monthLabel} target.` });
  } else {
    const rc = change(kpis.revenue, kpis.revenuePrev);
    if (rc != null && rc !== 0) out.push({ tone: rc > 0 ? 'good' : 'bad', text: `Revenue is ${rc > 0 ? 'up' : 'down'} by ${Math.abs(rc)}% compared to ${prevLabel}.` });
  }
  const top = [...sources].sort((a, b) => b.count - a.count)[0];
  if (top?.count > 0) out.push({ tone: 'info', text: `${top.label} brought the most leads (${top.pct}%).` });
  return out.slice(0, 4);
};

/**
 * The Overview (the mockup): [leads] (any days; cut here by leadDay), [bookings] (bookings made, any days; sales only counted), the
 * period [p], its chart columns [buckets], IST day [today], [counts] (salesRules), the month's [target] (₹, or 0) →
 * { kpis, buckets, revenue: { today, yesterday, week, weekBefore, month, monthBefore }, sources, target }.
 */
export const salesSummaryOf = ({ leads, bookings, p, buckets, today, counts = null, target = 0 }) => {
  const leadsIn = (a, b) => leads.filter((l) => {
    const d = leadDay(l);
    return d >= a && d <= b;
  });
  const sales = bookings.filter((b) => isSaleBooking(b, counts)).map((b) => ({ day: istDay(b.createdAt), value: Math.max(0, Number(b.totalPrice) || 0) }));
  const revenueIn = (a, b) => round2(sales.filter((x) => x.day >= a && x.day <= b).reduce((t, x) => t + x.value, 0));
  const booked = (list) => list.filter(isBookedLead).length;

  const now = leadsIn(p.from, p.to);
  const before = leadsIn(p.prevFrom, p.prevTo);
  const yesterday = addDays(today, -1);
  const kpis = {
    leadsToday: leadsIn(today, today).length,
    leadsYesterday: leadsIn(yesterday, yesterday).length,
    leads: now.length,
    leadsPrev: before.length,
    conversions: booked(now),
    conversionsPrev: booked(before),
    conversionPct: pctOf(booked(now), now.length),
    conversionPctPrev: pctOf(booked(before), before.length),
    revenue: revenueIn(p.from, p.to),
    revenuePrev: revenueIn(p.prevFrom, p.prevTo),
  };

  const cols = buckets.map((c) => {
    if (c.future) return { ...c, leads: 0, conversions: 0, conversionPct: 0, revenue: 0 };
    const list = leadsIn(c.from, minDay(c.to, today));
    return { ...c, leads: list.length, conversions: booked(list), conversionPct: pctOf(booked(list), list.length), revenue: revenueIn(c.from, minDay(c.to, today)) };
  });

  // Today · this week (Mon → today, against the same days last week) · this month (1st → today, against the same days last month)
  const weekFrom = istWeekStart(today);
  const monthFrom = `${today.slice(0, 7)}-01`;
  const prevYm = monthAfter(today, -1);
  const prevMonthTo = `${prevYm}-${String(Math.min(dayNum(today), ymLastDay(prevYm))).padStart(2, '0')}`;
  const revenue = {
    today: revenueIn(today, today),
    yesterday: revenueIn(yesterday, yesterday),
    week: revenueIn(weekFrom, today),
    weekBefore: revenueIn(addDays(weekFrom, -7), addDays(today, -7)),
    month: revenueIn(monthFrom, today),
    monthBefore: revenueIn(`${prevYm}-01`, prevMonthTo),
  };

  // the month's target, against the month's sales so far (this month or last month only); expectedPct = how far through the month
  let goal = null;
  if (target > 0 && (p.key === 'month' || p.key === 'last_month')) {
    const ym = p.from.slice(0, 7);
    const sold = revenueIn(`${ym}-01`, `${ym}-${String(ymLastDay(ym)).padStart(2, '0')}`);
    const through = p.key === 'month' ? Math.round((dayNum(today) / ymLastDay(ym)) * 1000) / 10 : 100;
    goal = { amount: round2(target), sold, achievedPct: pctOf(sold, target), expectedPct: through, month: ym, monthLabel: `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}` };
  }

  return { kpis, buckets: cols, revenue, sources: sourceShares(now), target: goal };
};

/** The period in a sentence: "this month", "in the last 7 days", "in these dates". */
export const periodPhraseOf = (key) =>
  ({ today: 'today', week: 'this week', month: 'this month', last_month: 'last month', '7d': 'in the last 7 days', '30d': 'in the last 30 days' })[key] ??
  'in these dates';
