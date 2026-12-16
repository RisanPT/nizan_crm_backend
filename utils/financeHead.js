// The Finance Head dashboard's rules (pure — tests/financeHead.test.js). The figures are loaded in services/financeHead.js.
//
// One month is chosen; its "anchor" is today while it runs, else its last day. The cards compare that month with the one before;
// Sales Overview and Receivables compare like for like (the same days of the week / month / financial year before), so a month
// that has only run a week is not set against a whole month. Financial year = April–March (the user's choice, 2026-12-07).
import { addDays, istWeekStart } from './istDate.js';
import { fiscalYearOf, fyMonths, fyRange } from './ceoBooks.js';

export const FH_FY_START = 4;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const pad = (n) => String(n).padStart(2, '0');
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export const DEAD_BOOKING = ['cancelled', 'canceled', 'rejected', 'lost', 'draft', 'pending'];
/** A booking that counts as sold and as owing: not cancelled / rejected / lost, and not a draft or still pending. */
export const isLiveBooking = (b) => !DEAD_BOOKING.includes(String(b?.status ?? '').toLowerCase());

/** The last day ('YYYY-MM-DD') of month 'YYYY-MM'. */
export const lastDayKey = (month) => {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  return `${month}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
};

/** The month before 'YYYY-MM'. */
export const prevMonthKey = (month) => {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`;
};

/** The same day a year earlier (29 Feb → 28 Feb). */
const yearBefore = (day) => {
  const y = Number(day.slice(0, 4)) - 1;
  const md = day.slice(5);
  if (md === '02-29') return `${y}-02-28`;
  return `${y}-${md}`;
};

/**
 * The month asked ('YYYY-MM'; anything else = this month) as the dashboard reads it: its days, its anchor (today while it runs,
 * else its last day) and whether it is this month. A month still to come → { error: 'future' }.
 */
export const resolveMonth = (month, todayKey) => {
  const current = todayKey.slice(0, 7);
  const m = MONTH_RE.test(String(month ?? '')) ? String(month) : current;
  if (m > current) return { error: 'future' };
  const to = lastDayKey(m);
  return { month: m, from: `${m}-01`, to, anchor: m === current ? todayKey : to, current: m === current };
};

/**
 * Sales Overview / Receivables: the chart's buckets, the window the figures add up (from the first bucket to the anchor) and the
 * window they are compared with (the same days before).
 *  • daily   — Mon–Sun of the anchor's week, "vs last week"
 *  • weekly  — the month in 1–7, 8–14, 15–21, 22–28, 29–end, "vs last month"
 *  • monthly — the financial year's months Apr–Mar, "vs last year"
 * A bucket after the anchor is `future` (nothing to draw); the anchor's own bucket ends on the anchor.
 */
export const activityWindow = (view, anchor) => {
  const bucket = (key, label, from, to) => ({ key, label, from, to: to > anchor ? anchor : to, future: from > anchor });
  if (view === 'weekly') {
    const month = anchor.slice(0, 7);
    const last = Number(lastDayKey(month).slice(8));
    const mon = MONTHS[Number(month.slice(5, 7)) - 1];
    const buckets = [];
    for (let d = 1; d <= last; d += 7) {
      const end = Math.min(d + 6, last);
      buckets.push(bucket(`${month}-${pad(d)}`, `${d}–${end} ${mon}`, `${month}-${pad(d)}`, `${month}-${pad(end)}`));
    }
    const prev = prevMonthKey(month);
    const prevLast = Number(lastDayKey(prev).slice(8));
    const day = Math.min(Number(anchor.slice(8)), prevLast);
    return { view: 'weekly', compare: 'last month', buckets, window: { from: `${month}-01`, to: anchor }, previous: { from: `${prev}-01`, to: `${prev}-${pad(day)}` } };
  }
  if (view === 'monthly') {
    const fy = fiscalYearOf(anchor, FH_FY_START);
    const buckets = fyMonths(fy).map((k) => bucket(k, MONTHS[Number(k.slice(5, 7)) - 1], `${k}-01`, lastDayKey(k)));
    const before = fyRange(fy.fy - 1, FH_FY_START);
    return { view: 'monthly', compare: 'last year', fy: fy.label, buckets, window: { from: fy.from, to: anchor }, previous: { from: before.from, to: yearBefore(anchor) } };
  }
  const start = istWeekStart(anchor);
  const buckets = DOW.map((label, i) => {
    const day = addDays(start, i);
    return bucket(day, label, day, day);
  });
  return { view: 'daily', compare: 'last week', buckets, window: { from: start, to: anchor }, previous: { from: addDays(start, -7), to: addDays(anchor, -7) } };
};

// ── A range of days of the user's own (2026-12-15) ────────────────────────────────────────────────────────────────────────────
const DAY_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const dayNum = (day) => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))) / 86400000;
const dayOf = (n) => new Date(n * 86400000).toISOString().slice(0, 10);
const shiftMonth = (month, n) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 7);
const monthsSpanned = (from, to) =>
  Number(to.slice(0, 4)) * 12 + Number(to.slice(5, 7)) - (Number(from.slice(0, 4)) * 12 + Number(from.slice(5, 7))) + 1;
/** A range may be a year at most (as Department-wise Expenses): its last day at most 366 days after its first. */
export const FH_MAX_RANGE_SPAN = 366;

/**
 * The days a range is set against, like for like:
 *  • one that starts on the 1st — the same days as many months before (1–15 Dec → 1–15 Nov; Oct–Dec → Jul–Sep; a month's last day
 *    → that month's last day), "vs last month" / "vs previous 3 months" / "vs last year" (12 months)
 *  • any other — the same number of days just before it, "vs previous 10 days" ("vs the day before" for one day)
 */
export const previousPeriod = (from, to) => {
  if (from.endsWith('-01')) {
    const months = monthsSpanned(from, to);
    const toMonth = shiftMonth(to.slice(0, 7), -months);
    const toLast = lastDayKey(toMonth);
    const end = to === lastDayKey(to.slice(0, 7)) ? toLast : `${toMonth}-${pad(Math.min(Number(to.slice(8)), Number(toLast.slice(8))))}`;
    const compare = months === 1 ? 'last month' : months === 12 ? 'last year' : `previous ${months} months`;
    return { from: `${shiftMonth(from.slice(0, 7), -months)}-01`, to: end, compare };
  }
  const days = dayNum(to) - dayNum(from) + 1;
  return { from: dayOf(dayNum(from) - days), to: dayOf(dayNum(from) - 1), compare: days === 1 ? 'the day before' : `previous ${days} days` };
};

/**
 * The days asked ('YYYY-MM-DD' both ends, inclusive) as the dashboard reads them: a last day still to come is cut to today (so "this
 * month" is the month so far, set against the same days of last month). Refused: bad days or the first after the last
 * ({ error: 'days' }), a first day still to come ('future'), more than a year ('long').
 */
export const resolveRange = (from, to, todayKey) => {
  if (!DAY_RE.test(String(from ?? '')) || !DAY_RE.test(String(to ?? '')) || from > to) return { error: 'days' };
  if (from > todayKey) return { error: 'future' };
  const end = to > todayKey ? todayKey : to;
  if (dayNum(end) - dayNum(from) > FH_MAX_RANGE_SPAN) return { error: 'long' };
  const p = previousPeriod(from, end);
  return {
    from,
    to: end,
    month: end.slice(0, 7),
    anchor: end,
    current: end === todayKey,
    days: dayNum(end) - dayNum(from) + 1,
    compare: p.compare,
    previous: { from: p.from, to: p.to },
    // the day before it: the bank and cash it is set against
    opening: dayOf(dayNum(from) - 1),
  };
};

/**
 * Sales Overview / Receivables over a range ([r] from resolveRange): the figures add up the range and are set against its previous
 * period; the line is drawn by day (up to a month), by week (up to 3 months — sevens from the first day) or by month (the range's
 * part of each).
 */
export const rangeWindow = (r) => {
  const unit = r.days <= 31 ? 'day' : r.days <= 92 ? 'week' : 'month';
  const mon = (day) => MONTHS[Number(day.slice(5, 7)) - 1];
  const dd = (day) => Number(day.slice(8));
  const buckets = [];
  if (unit === 'day') {
    for (let n = dayNum(r.from); n <= dayNum(r.to); n += 1) {
      const d = dayOf(n);
      buckets.push({ key: d, label: `${dd(d)} ${mon(d)}`, from: d, to: d, future: false });
    }
  } else if (unit === 'week') {
    for (let n = dayNum(r.from); n <= dayNum(r.to); n += 7) {
      const from = dayOf(n);
      const to = dayOf(Math.min(n + 6, dayNum(r.to)));
      const label = from.slice(0, 7) === to.slice(0, 7) ? `${dd(from)}–${dd(to)} ${mon(to)}` : `${dd(from)} ${mon(from)}–${dd(to)} ${mon(to)}`;
      buckets.push({ key: from, label, from, to, future: false });
    }
  } else {
    const twoYears = r.from.slice(0, 4) !== r.to.slice(0, 4);
    for (let m = r.from.slice(0, 7); m <= r.to.slice(0, 7); m = shiftMonth(m, 1)) {
      const from = `${m}-01` < r.from ? r.from : `${m}-01`;
      const to = lastDayKey(m) > r.to ? r.to : lastDayKey(m);
      buckets.push({ key: m, label: twoYears ? `${mon(from)} ${m.slice(2, 4)}` : mon(from), from, to, future: false });
    }
  }
  return { view: 'custom', unit, compare: r.compare, buckets, window: { from: r.from, to: r.to }, previous: r.previous };
};

/** Which bucket a day falls in (-1 = none). */
export const bucketOf = (buckets, day) => buckets.findIndex((b) => !b.future && day >= b.from && day <= b.to);
const inWindow = (w, day) => day >= w.from && day <= w.to;

/** One customer, however many bookings: the phone's last 10 digits, else the name, else the booking. */
export const customerKey = (b) => {
  const digits = String(b?.phone ?? '').replace(/\D/g, '');
  if (digits.length >= 6) return `p:${digits.slice(-10)}`;
  const name = String(b?.customerName ?? '').trim().toLowerCase();
  return name ? `n:${name}` : `b:${String(b?._id ?? '')}`;
};

const salesOf = (list) => {
  const packageAmount = round2(list.reduce((s, b) => s + (Number(b.totalPrice) || 0), 0));
  const advance = round2(list.reduce((s, b) => s + (Number(b.advanceAmount) || 0), 0));
  return { customers: new Set(list.map(customerKey)).size, advance, packageAmount, balance: round2(packageAmount - advance) };
};

/**
 * Sales Overview from bookings already narrowed to live ones that count toward sales, each with `day` = its BOOKED day (IST
 * createdAt): customers, the advance taken, the package amount and what is left (package − advance), now and before, and the
 * customers in each bucket (the line).
 */
export const salesFigures = (bookings, w) => ({
  current: salesOf(bookings.filter((b) => inWindow(w.window, b.day))),
  previous: salesOf(bookings.filter((b) => inWindow(w.previous, b.day))),
  series: w.buckets.map((bk) => (bk.future ? null : new Set(bookings.filter((b) => b.day >= bk.from && b.day <= bk.to).map(customerKey)).size)),
});

const collectedOf = (list) => ({
  customers: new Set(list.map((c) => customerKey(c.booking ?? { _id: c.bookingId }))).size,
  collected: round2(list.reduce((s, c) => s + (Number(c.amount) || 0), 0)),
});

/** Receivables' money in: verified booking collections ({ day, amount, bookingId, booking }) — collected and who paid, and the line. */
export const collectionFigures = (collections, w) => ({
  current: collectedOf(collections.filter((c) => inWindow(w.window, c.day))),
  previous: collectedOf(collections.filter((c) => inWindow(w.previous, c.day))),
  series: w.buckets.map((bk) => (bk.future ? null : round2(collections.filter((c) => c.day >= bk.from && c.day <= bk.to).reduce((s, c) => s + (Number(c.amount) || 0), 0)))),
});

/**
 * What the bookings still owe at the end of [day] — price − discount − advance − verified collections, a booking never below
 * nothing (the Receivables Aging rule). [stored]: today's figure, from each booking's own collected amount (so it equals the Aging
 * report); otherwise the collections paid up to [day] ([paidByBooking]: bookingId → [{ day, amount }]) and only bookings made by then.
 */
export const outstandingAt = (bookings, { day, stored = false, paidByBooking = new Map() }) => {
  let total = 0;
  for (const b of bookings) {
    if (!isLiveBooking(b)) continue;
    if (!stored && b.day > day) continue;
    const billed = (Number(b.totalPrice) || 0) - (Number(b.discountAmount) || 0);
    const paid = stored
      ? Number(b.collectedAmount) || 0
      : (paidByBooking.get(String(b._id)) ?? []).filter((c) => c.day <= day).reduce((s, c) => s + (Number(c.amount) || 0), 0);
    const owed = round2(billed - (Number(b.advanceAmount) || 0) - paid);
    if (owed > 0.5) total += owed;
  }
  return round2(total);
};

/** Income and expense per IST month from the ledger rows ({ _id: { m, a }, dr, cr }) and each account's nature. */
export const ledgerByMonth = (rows, natureOf) => {
  const byMonth = new Map();
  for (const r of rows) {
    const nature = natureOf.get(String(r._id.a));
    if (nature !== 'income' && nature !== 'expense') continue;
    const m = byMonth.get(r._id.m) ?? { income: 0, expense: 0 };
    if (nature === 'income') m.income += (r.cr || 0) - (r.dr || 0);
    else m.expense += (r.dr || 0) - (r.cr || 0);
    byMonth.set(r._id.m, m);
  }
  for (const v of byMonth.values()) {
    v.income = round2(v.income);
    v.expense = round2(v.expense);
  }
  return byMonth;
};

/**
 * Revenue vs Expenses for the financial year of [month]: its 12 months (a month after this one is `future`), its quarters (Q1 Apr–Jun
 * … Q4 Jan–Mar) and what the year has made and spent so far.
 */
export const fyTrend = (month, byMonth, currentMonth) => {
  const fy = fiscalYearOf(`${month}-01`, FH_FY_START);
  const months = fyMonths(fy).map((k) => {
    const v = byMonth.get(k) ?? { income: 0, expense: 0 };
    const future = k > currentMonth;
    return { key: k, label: MONTHS[Number(k.slice(5, 7)) - 1], revenue: future ? 0 : v.income, expense: future ? 0 : v.expense, future };
  });
  const quarters = [0, 1, 2, 3].map((q) => {
    const part = months.slice(q * 3, q * 3 + 3);
    return {
      key: `Q${q + 1}`,
      label: `Q${q + 1}`,
      span: `${part[0].label}–${part[2].label}`,
      revenue: round2(part.reduce((s, x) => s + x.revenue, 0)),
      expense: round2(part.reduce((s, x) => s + x.expense, 0)),
      future: part.every((x) => x.future),
    };
  });
  return {
    fy: { label: fy.label, from: fy.from, to: fy.to },
    months,
    quarters,
    totals: { revenue: round2(months.reduce((s, x) => s + x.revenue, 0)), expense: round2(months.reduce((s, x) => s + x.expense, 0)) },
  };
};

// ── Department-wise expenses ──────────────────────────────────────────────────────────────────────────────────────────────────
/** The records that carry their own department. */
export const DEPARTMENT_MODELS = ['AdminExpense', 'Salary', 'HraRecord', 'ExpenseClaim', 'CashTransaction'];
/** The records whose department is what they are. */
export const FIXED_DEPARTMENT = {
  FuelExpense: 'Fleet',
  Expense: 'Artist',
  ArtistPayout: 'Artist',
  Purchase: 'Purchases',
  PurchasePayment: 'Purchases',
  DepreciationRun: 'Depreciation',
};

/** The department an expense entry belongs to, from the record that posted it ([doc] = that record, when it carries one). */
export const departmentOf = (model, doc) => {
  if (DEPARTMENT_MODELS.includes(model)) return String(doc?.department ?? '').trim() || 'General';
  return FIXED_DEPARTMENT[model] ?? 'Other';
};

/** [{ department, amount }] → one row per department (names merged whatever their case), biggest first, with its share of the total. */
export const departmentRows = (items) => {
  const byKey = new Map();
  for (const it of items) {
    const name = String(it.department ?? '').trim() || 'General';
    const key = name.toLowerCase();
    const row = byKey.get(key) ?? { department: name, amount: 0 };
    row.amount += Number(it.amount) || 0;
    byKey.set(key, row);
  }
  const rows = [...byKey.values()].map((r) => ({ ...r, amount: round2(r.amount) })).filter((r) => Math.abs(r.amount) >= 0.005);
  const total = round2(rows.reduce((s, r) => s + r.amount, 0));
  return {
    total,
    rows: rows
      .sort((a, b) => b.amount - a.amount || a.department.localeCompare(b.department))
      .map((r) => ({ ...r, pct: total > 0 ? Math.round((r.amount / total) * 1000) / 10 : 0 })),
  };
};
