// FORECAST on the Finance Head dashboard (the user, 2026-12-24: "can't select the future dates for get the forcast amount" → money
// in and out). For days still to come, what is EXPECTED — nothing here is in the books yet:
//
//   IN   works whose EVENT day falls in the days: what the client still owes on them (package − discount − advance − collected,
//        the Receivables "still owed" rule: utils/financeHead.js outstandingAt)
//   OUT  studio bills with a due date in the days (what is still unpaid on them)
//        subscriptions renewing in the days (active ones; monthly / quarterly / yearly repeat, one-time once)
//        tax filings marked pending with a due date in the days
//        fixed expenses due in the days that are not paid yet (Administrative Expenses → Fixed expenses: rent, electricity…)
//        salaries: the last month's payroll, once a month on the usual pay day (the day of the month most salaries were paid on;
//        the month's last day when nothing was paid yet). A month whose salaries were already paid is not counted again.
//   NET  in − out; and the bank + cash expected by the last day = today's balance + what comes in and goes out from tomorrow on.
//
// Pure — tests/financeForecast.test.js; services/financeHead.js financeHeadForecast loads the records.

import { isLiveBooking } from './financeHead.js';

const DAY_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const dayNum = (day) => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))) / 86400000;
const dayOf = (n) => new Date(n * 86400000).toISOString().slice(0, 10);
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const pad = (n) => String(n).padStart(2, '0');
const lastDayOf = (month) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
const inWindow = (day, w) => !!day && day >= w.from && day <= w.to;

export const FORECAST_MAX_DAYS = 366;
export const FORECAST_TOP = 8;
/** Every row, for the downloadable report (2026-12-24) — capped so one call stays small. */
export const FORECAST_ALL = 5000;

/**
 * The days to forecast: the part of [from]–[to] after today. → { from, to, days, asked } or { error }
 *   'days' bad days · 'past' nothing after today · 'long' more than a year ahead of tomorrow
 */
export const forecastWindow = (from, to, todayKey) => {
  if (!DAY_RE.test(String(from ?? '')) || !DAY_RE.test(String(to ?? '')) || from > to) return { error: 'days' };
  if (to <= todayKey) return { error: 'past' };
  const tomorrow = dayOf(dayNum(todayKey) + 1);
  const start = from > tomorrow ? from : tomorrow;
  if (dayNum(to) - dayNum(tomorrow) > FORECAST_MAX_DAYS) return { error: 'long' };
  return { from: start, to, days: dayNum(to) - dayNum(start) + 1, asked: { from, to }, tomorrow };
};

const top = (rows, limit = FORECAST_TOP) => [...rows].sort((a, b) => b.amount - a.amount || a.day.localeCompare(b.day)).slice(0, limit);
const sumOf = (rows) => round2(rows.reduce((s, r) => s + r.amount, 0));

/** The bride's details on a report row (the report's "Show bride details" tick, 2026-12-24). */
export const clientDetails = (b, billed) => ({
  phone: b.phone ?? '',
  service: b.service ?? '',
  place: b.district ?? '',
  pincode: b.pincode ?? '',
  address: b.address ?? '',
  status: b.status ?? '',
  bookedOn: b.bookedOn ?? '',
  artists: [...new Set((b.assignedStaff ?? []).map((s) => s?.artistName).filter(Boolean))].join(', '),
  billed: round2(billed),
  advance: round2(b.advanceAmount),
  collected: round2(b.collectedAmount),
});

/**
 * Clients: what is still owed on the works happening in [w]. bookings: [{ _id, bookingNumber, customerName, day, status, totalPrice,
 * discountAmount, advanceAmount, collectedAmount }]; [details] adds the bride's details to each row (phone, package, place, artists…).
 */
export const expectedIn = (bookings, w, limit = FORECAST_TOP, details = false) => {
  const rows = [];
  for (const b of bookings ?? []) {
    if (!isLiveBooking(b) || !inWindow(b.day, w)) continue;
    const billed = (Number(b.totalPrice) || 0) - (Number(b.discountAmount) || 0);
    const owed = round2(billed - (Number(b.advanceAmount) || 0) - (Number(b.collectedAmount) || 0));
    if (owed > 0.5) {
      rows.push({ id: String(b._id), name: b.customerName ?? '', ref: b.bookingNumber ?? '', day: b.day, amount: owed, ...(details ? { details: clientDetails(b, billed) } : {}) });
    }
  }
  return { total: sumOf(rows), count: rows.length, top: top(rows, limit) };
};

/** Studio bills: unpaid balance due in [w]; and what was due before it and is still unpaid (overdue — not in the total). */
export const billsDue = (purchases, w, limit = FORECAST_TOP) => {
  const rows = [];
  const late = [];
  for (const p of purchases ?? []) {
    const left = round2((Number(p.total) || 0) + (Number(p.gstAmount) || 0) - (Number(p.amountPaid) || 0));
    if (left <= 0.5 || !p.day) continue;
    const row = { id: String(p._id), name: p.supplier || p.invoiceNo || 'Bill', ref: p.invoiceNo ?? '', day: p.day, amount: left };
    if (inWindow(p.day, w)) rows.push(row);
    else if (p.day < w.from) late.push(row);
  }
  return { total: sumOf(rows), count: rows.length, top: top(rows, limit), overdue: { total: sumOf(late), count: late.length, top: top(late, limit) } };
};

const STEP = { monthly: 1, quarterly: 3, yearly: 12 };
const addMonths = (day, n, dom) => {
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7)) - 1 + n;
  const month = `${y + Math.floor(m / 12)}-${pad((m % 12) + 1)}`;
  return `${month}-${pad(Math.min(dom, lastDayOf(month)))}`;
};

/** Every renewal of [sub] (renewal day `day`, IST) that falls in [w]. A renewal before [w] repeats on — unless it does not renew. */
export const renewalsIn = (sub, w) => {
  const first = sub?.day;
  if (!first || sub.status !== 'active') return [];
  const step = STEP[sub.billingCycle];
  if (!step) return inWindow(first, w) ? [first] : []; // one-time
  const dom = Number(first.slice(8, 10));
  const out = [];
  for (let i = 0, d = first; d <= w.to && i < 400; i += 1, d = addMonths(first, i * step, dom)) {
    if (d < first) continue;
    if (d > first && sub.autoRenew === false) break;
    if (inWindow(d, w)) out.push(d);
  }
  return out;
};

/** Subscriptions renewing in [w] (in rupees; one in another currency is counted apart, not added). */
export const subscriptionsDue = (subs, w, limit = FORECAST_TOP) => {
  const rows = [];
  let otherCurrency = 0;
  for (const s of subs ?? []) {
    const days = renewalsIn(s, w);
    if (!days.length) continue;
    if (String(s.currency || 'INR').toUpperCase() !== 'INR') {
      otherCurrency += 1; // subscriptions, not renewals
      continue;
    }
    for (const d of days) rows.push({ id: String(s._id), name: s.name ?? '', ref: s.billingCycle ?? '', day: d, amount: round2(s.cost) });
  }
  return { total: sumOf(rows), count: rows.length, top: top(rows, limit), otherCurrency };
};

/** Tax filings marked pending, due in [w]. */
export const taxDue = (filings, w, limit = FORECAST_TOP) => {
  const rows = (filings ?? [])
    .filter((f) => f.status === 'pending' && inWindow(f.day, w) && (Number(f.amount) || 0) > 0)
    .map((f) => ({ id: String(f._id), name: String(f.type ?? '').toUpperCase(), ref: `${f.periodYear}-${pad(f.periodMonth)}`, day: f.day, amount: round2(f.amount) }));
  return { total: sumOf(rows), count: rows.length, top: top(rows, limit) };
};

/**
 * Fixed expenses due in [w]: what is left to pay on them. lines: utils/fixedExpenses.js linesFor, each with its `name` and `vendor`.
 * What was due before [w] and is unpaid is overdue — not in the total.
 */
export const fixedDue = (lines, w, limit = FORECAST_TOP) => {
  const rows = [];
  const late = [];
  for (const l of lines ?? []) {
    if (!(l.left > 0)) continue;
    const row = { id: `${l.fixedId}:${l.month}`, name: l.name ?? '', ref: l.vendor ?? '', day: l.day, amount: round2(l.left) };
    if (inWindow(l.day, w)) rows.push(row);
    else if (l.day < w.from) late.push(row);
  }
  return { total: sumOf(rows), count: rows.length, top: top(rows, limit), overdue: { total: sumOf(late), count: late.length, top: top(late, limit) } };
};

/** The day of the month most salaries were paid on ([days]: IST days of payments), the later one on a tie; null when none. */
export const usualPayDay = (days) => {
  const count = new Map();
  for (const d of days ?? []) if (d) count.set(Number(d.slice(8, 10)), (count.get(Number(d.slice(8, 10))) ?? 0) + 1);
  let best = null;
  for (const [dom, n] of count) if (best === null || n > count.get(best) || (n === count.get(best) && dom > best)) best = dom;
  return best;
};

/**
 * Salaries in [w]: [payroll] = { month 'YYYY-MM', total, people } (the last month's), [payDay] = usualPayDay (null = month end),
 * [paidMonths] = months ('YYYY-MM') whose pay day has already been paid (skipped).
 */
export const salariesDue = (payroll, payDay, w, paidMonths = []) => {
  const basis = { month: payroll?.month ?? '', total: round2(payroll?.total), people: payroll?.people ?? 0, payDay: payDay ?? null, payDaySource: payDay ? 'usual' : 'month_end' };
  if (!payroll || !(payroll.total > 0)) return { total: 0, months: [], basis };
  const months = [];
  for (let m = w.from.slice(0, 7); m <= w.to.slice(0, 7); m = addMonths(`${m}-01`, 1, 1).slice(0, 7)) {
    const day = `${m}-${pad(Math.min(payDay ?? 31, lastDayOf(m)))}`;
    if (inWindow(day, w) && !paidMonths.includes(m)) months.push({ month: m, day, amount: round2(payroll.total) });
  }
  return { total: sumOf(months), months, basis };
};

/** Everything for [w] from the loaded records. [limit] = how many rows each list carries (FORECAST_ALL for the report); [details] = the brides' details. */
export const forecastFor = (w, { bookings, purchases, subscriptions, filings, fixed, payroll, payDay, paidMonths }, limit = FORECAST_TOP, details = false) => {
  const works = expectedIn(bookings, w, limit, details);
  const bills = billsDue(purchases, w, limit);
  const subs = subscriptionsDue(subscriptions, w, limit);
  const tax = taxDue(filings, w, limit);
  const fixedExpenses = fixedDue(fixed, w, limit);
  const salaries = salariesDue(payroll, payDay, w, paidMonths);
  const inTotal = works.total;
  const outTotal = round2(bills.total + subs.total + tax.total + fixedExpenses.total + salaries.total);
  return {
    in: { works, total: inTotal },
    out: { bills, subscriptions: subs, tax, fixed: fixedExpenses, salaries, total: outTotal },
    net: round2(inTotal - outTotal),
  };
};
