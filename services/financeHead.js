// The Finance Head dashboard's figures (rules: utils/financeHead.js).
//  • the cards: Bank and Cash = the Bank & Cash Balance screen's (cashBankTotalsAt); Revenue and Expenses = the books (posted
//    journal income / expense accounts — the Month-End Review's and the P&L's rule)
//  • Revenue vs Expenses: the same books, month by month across the financial year
//  • Sales Overview: bookings by the day they were BOOKED; Receivables: verified collections by the day paid, and what is still owed
//  • Department-wise Expenses: the books' expense lines, each given the department of the record that posted it — so a month's
//    departments add up to its Total Expenses
import JournalEntry from '../models/JournalEntry.js';
import ChartOfAccount from '../models/ChartOfAccount.js';
import Booking from '../models/Booking.js';
import Collection from '../models/Collection.js';
import AdminExpense from '../models/AdminExpense.js';
import Salary from '../models/Salary.js';
import HraRecord from '../models/HraRecord.js';
import ExpenseClaim from '../models/ExpenseClaim.js';
import CashTransaction from '../models/CashTransaction.js';
import Purchase from '../models/Purchase.js';
import Subscription from '../models/Subscription.js';
import TaxFiling from '../models/TaxFiling.js';
import { FORECAST_ALL, FORECAST_TOP, forecastFor, forecastWindow, usualPayDay } from '../utils/financeForecast.js';
import { fixedLinesBetween } from './fixedExpenses.js';
import { LATE_MONTHS, addMonths } from '../utils/fixedExpenses.js';
import { cashBankTotalsAt } from '../controllers/bankAccountController.js';
import { makeCountsTowardSales } from '../utils/salesRules.js';
import { istDayKey, istEnd, istStart } from '../utils/istDate.js';
import { fiscalYearOf } from '../utils/ceoBooks.js';
import {
  DEPARTMENT_MODELS,
  FH_FY_START,
  activityWindow,
  collectionFigures,
  departmentOf,
  departmentRows,
  fyTrend,
  isLiveBooking,
  lastDayKey,
  ledgerByMonth,
  outstandingAt,
  prevMonthKey,
  rangeWindow,
  resolveMonth,
  resolveRange,
  salesFigures,
} from '../utils/financeHead.js';

const IST = 'Asia/Kolkata';
const DEPARTMENT_SOURCES = { AdminExpense, Salary, HraRecord, ExpenseClaim, CashTransaction };

export class FinanceHeadError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const monthOrThrow = (month, now) => {
  const r = resolveMonth(month, istDayKey(now));
  if (r.error) throw new FinanceHeadError('That month has not started yet.');
  return r;
};

/** A range of the user's own (utils/financeHead.js resolveRange), or a 400 that says what is wrong. */
const rangeOrThrow = (from, to, now) => {
  const r = resolveRange(from, to, istDayKey(now));
  if (r.error === 'future') throw new FinanceHeadError('Those days have not come yet.');
  if (r.error === 'long') throw new FinanceHeadError('Choose a year or less.');
  if (r.error) throw new FinanceHeadError('Choose the days to show.');
  return r;
};
/** from / to given (even empty) = a range of the user's own; neither = the month. */
const isRange = (from, to) => from != null || to != null;

/** Income and expense per IST month between two days, from the posted journal. */
const ledgerMonths = async (from, to) => {
  const rows = await JournalEntry.aggregate([
    { $match: { status: 'posted', date: { $gte: istStart(from), $lte: istEnd(to) } } },
    { $unwind: '$lines' },
    {
      $group: {
        _id: { m: { $dateToString: { format: '%Y-%m', date: '$date', timezone: IST } }, a: '$lines.account' },
        dr: { $sum: '$lines.debit' },
        cr: { $sum: '$lines.credit' },
      },
    },
  ]);
  const accounts = await ChartOfAccount.find({ _id: { $in: [...new Set(rows.map((r) => String(r._id.a)))] } }).select('nature').lean();
  return ledgerByMonth(rows, new Map(accounts.map((a) => [String(a._id), a.nature])));
};

/** Income and expense between two days, from the posted journal (the months above, added up). */
const ledgerTotal = async (from, to) => {
  let income = 0;
  let expense = 0;
  for (const v of (await ledgerMonths(from, to)).values()) {
    income += v.income;
    expense += v.expense;
  }
  return { income: Math.round(income * 100) / 100, expense: Math.round(expense * 100) / 100 };
};

/**
 * The 4 cards and Revenue vs Expenses for a range of days: revenue and expenses over it against its previous period (the same days
 * of the months before when it starts on the 1st, else the days just before); bank and cash at its end against the day before it
 * began; the chart = the financial year of its last day.
 */
const summaryForRange = async (from, to, now) => {
  const r = rangeOrThrow(from, to, now);
  const today = istDayKey(now);
  const fy = fiscalYearOf(r.to, FH_FY_START);
  const [cur, before, byMonth, money, moneyBefore] = await Promise.all([
    ledgerTotal(r.from, r.to),
    ledgerTotal(r.previous.from, r.previous.to),
    ledgerMonths(fy.from, fy.to),
    cashBankTotalsAt(r.current ? null : istEnd(r.to)),
    cashBankTotalsAt(istEnd(r.opening)),
  ]);
  const comparable = moneyBefore.missing === 0 && moneyBefore.count > 0;
  return {
    custom: true,
    month: r.month,
    from: r.from,
    to: r.to,
    anchor: r.anchor,
    current: r.current,
    today,
    compare: r.compare,
    previous: r.previous,
    opening: r.opening,
    cards: {
      bank: { value: money.bank, previous: comparable ? moneyBefore.bank : null },
      cash: { value: money.cash, previous: comparable ? moneyBefore.cash : null },
      revenue: { value: cur.income, previous: before.income },
      expenses: { value: cur.expense, previous: before.expense },
      accountsMissing: money.missing,
      accounts: money.count,
    },
    trend: fyTrend(r.month, byMonth, today.slice(0, 7)),
  };
};

/** The 4 cards and Revenue vs Expenses for [month] ('YYYY-MM'), or for the days [from]–[to] when either is given. */
export const financeHeadSummary = async ({ month, from, to, now = new Date() } = {}) => {
  if (isRange(from, to)) return summaryForRange(from, to, now);
  const r = monthOrThrow(month, now);
  const today = istDayKey(now);
  const fy = fiscalYearOf(`${r.month}-01`, FH_FY_START);
  const prev = prevMonthKey(r.month);
  const start = `${prev}-01` < fy.from ? `${prev}-01` : fy.from;
  const [byMonth, money, moneyBefore] = await Promise.all([
    ledgerMonths(start, fy.to),
    // live while the month runs (the Bank & Cash Balance screen's figure), else at its end
    cashBankTotalsAt(r.current ? null : istEnd(r.to)),
    cashBankTotalsAt(istEnd(lastDayKey(prev))),
  ]);
  const cur = byMonth.get(r.month) ?? { income: 0, expense: 0 };
  const before = byMonth.get(prev) ?? { income: 0, expense: 0 };
  // a total can only be set against last month's when every account had a balance by then
  const comparable = moneyBefore.missing === 0 && moneyBefore.count > 0;
  return {
    month: r.month,
    anchor: r.anchor,
    current: r.current,
    today,
    cards: {
      bank: { value: money.bank, previous: comparable ? moneyBefore.bank : null },
      cash: { value: money.cash, previous: comparable ? moneyBefore.cash : null },
      revenue: { value: cur.income, previous: before.income },
      expenses: { value: cur.expense, previous: before.expense },
      // accounts with no balance entered by then (left out of the figure), and how many there are
      accountsMissing: money.missing,
      accounts: money.count,
    },
    trend: fyTrend(r.month, byMonth, today.slice(0, 7)),
  };
};

/**
 * Sales Overview and Receivables for [month] in [view] (daily | weekly | monthly) — or, when [from] / [to] are given, over those days
 * against their previous period, the line by day / week / month as the range's length suits ([view] then ignored).
 */
export const financeHeadActivity = async ({ month, view, from, to, now = new Date() } = {}) => {
  let r;
  let w;
  if (isRange(from, to)) {
    r = rangeOrThrow(from, to, now);
    w = rangeWindow(r);
  } else {
    r = monthOrThrow(month, now);
    w = activityWindow(['daily', 'weekly', 'monthly'].includes(view) ? view : 'daily', r.anchor);
  }
  const spanFrom = w.previous.from < w.buckets[0].from ? w.previous.from : w.buckets[0].from;
  const spanTo = r.anchor;
  const countsTowardSales = await makeCountsTowardSales();

  const [sold, paid, owing, paidToDate] = await Promise.all([
    Booking.find({ createdAt: { $gte: istStart(spanFrom), $lte: istEnd(spanTo) } })
      .select('customerName phone totalPrice advanceAmount status createdBy createdAt')
      .lean(),
    Collection.find({ status: 'verified', bookingId: { $ne: null }, date: { $gte: istStart(spanFrom), $lte: istEnd(spanTo) } })
      .select('bookingId amount date')
      .lean(),
    // every booking, for what is still owed (the Receivables Aging rule)
    Booking.find({}).select('totalPrice discountAmount advanceAmount collectedAmount status createdAt').limit(50000).lean(),
    // what was paid up to the day compared with (a past day is worked out from the payments' dates)
    Collection.find({ status: 'verified', bookingId: { $ne: null }, date: { $lte: istEnd(r.anchor) } }).select('bookingId amount date').lean(),
  ]);

  const bookings = sold.filter((b) => isLiveBooking(b) && countsTowardSales(b)).map((b) => ({ ...b, day: istDayKey(b.createdAt) }));
  const payers = new Map(
    (await Booking.find({ _id: { $in: [...new Set(paid.map((c) => String(c.bookingId)))] } }).select('customerName phone').lean()).map((b) => [String(b._id), b]),
  );
  const collections = paid.map((c) => ({ ...c, day: istDayKey(c.date), booking: payers.get(String(c.bookingId)) ?? { _id: c.bookingId } }));

  const owingRows = owing.map((b) => ({ ...b, day: istDayKey(b.createdAt) }));
  const paidByBooking = new Map();
  for (const c of paidToDate) {
    const k = String(c.bookingId);
    if (!paidByBooking.has(k)) paidByBooking.set(k, []);
    paidByBooking.get(k).push({ day: istDayKey(c.date), amount: c.amount });
  }
  const balanceNow = outstandingAt(owingRows, { day: r.anchor, stored: r.anchor === istDayKey(now), paidByBooking });
  const balanceBefore = outstandingAt(owingRows, { day: w.previous.to, paidByBooking });

  const sales = salesFigures(bookings, w);
  const money = collectionFigures(collections, w);
  return {
    month: r.month,
    view: w.view,
    // a range's line: 'day' | 'week' | 'month'
    ...(w.unit ? { unit: w.unit, from: r.from, to: r.to } : {}),
    anchor: r.anchor,
    compare: w.compare,
    fy: w.fy ?? null,
    window: w.window,
    previous: w.previous,
    buckets: w.buckets.map((b, i) => ({ ...b, customers: sales.series[i], collected: money.series[i] })),
    sales: { current: sales.current, previous: sales.previous },
    receivables: {
      current: { ...money.current, balance: balanceNow },
      previous: { ...money.previous, balance: balanceBefore },
    },
  };
};

/** Expenses by department between two days ('YYYY-MM-DD'), from the books. */
export const financeHeadDepartments = async ({ from, to }) => {
  const expenseIds = (await ChartOfAccount.find({ nature: 'expense' }).select('_id').lean()).map((a) => String(a._id));
  if (!expenseIds.length) return { from, to, total: 0, rows: [] };
  const isExpense = new Set(expenseIds);
  const entries = await JournalEntry.find({ status: 'posted', date: { $gte: istStart(from), $lte: istEnd(to) }, 'lines.account': { $in: expenseIds } })
    .select('source lines.account lines.debit lines.credit')
    .lean();

  // the departments of the records that carry one, loaded once per kind
  const idsByModel = new Map();
  for (const e of entries) {
    const model = e.source?.model;
    if (DEPARTMENT_MODELS.includes(model) && e.source?.id) {
      if (!idsByModel.has(model)) idsByModel.set(model, new Set());
      idsByModel.get(model).add(String(e.source.id));
    }
  }
  const docs = new Map();
  await Promise.all(
    [...idsByModel.entries()].map(async ([model, ids]) => {
      const rows = await DEPARTMENT_SOURCES[model].find({ _id: { $in: [...ids] } }).select('department').lean();
      for (const d of rows) docs.set(`${model}:${d._id}`, d);
    }),
  );

  const items = [];
  for (const e of entries) {
    let amount = 0;
    for (const l of e.lines ?? []) if (isExpense.has(String(l.account))) amount += (l.debit || 0) - (l.credit || 0);
    if (Math.abs(amount) < 0.005) continue;
    const model = e.source?.model ?? '';
    items.push({ department: departmentOf(model, docs.get(`${model}:${e.source?.id}`)), amount });
  }
  return { from, to, ...departmentRows(items) };
};

/**
 * FORECAST for the days of [from]–[to] still to come (rules: utils/financeForecast.js): money expected in and out, the net, and the
 * bank + cash expected by the last day (today's balance + everything from tomorrow on). Nothing here is in the books yet.
 */
export const financeHeadForecast = async ({ from, to, now = new Date(), all = false } = {}) => {
  const today = istDayKey(now);
  const w = forecastWindow(from, to, today);
  if (w.error === 'past') throw new FinanceHeadError('Choose days after today to see a forecast.');
  if (w.error === 'long') throw new FinanceHeadError('Choose up to a year ahead.');
  if (w.error) throw new FinanceHeadError('Choose the days to show.');
  const ahead = { from: w.tomorrow, to: w.to }; // from tomorrow: what the balance on the last day depends on
  const firstMonth = `${w.tomorrow.slice(0, 7)}-01`;
  const payWindowStart = new Date(istStart(firstMonth).getTime() - 92 * 86400000);

  const [bookings, purchases, subscriptions, filings, fixed, lastRun, paidLately, money] = await Promise.all([
    Booking.find({ serviceStart: { $gte: istStart(w.tomorrow), $lte: istEnd(w.to) } })
      .select(`bookingNumber customerName serviceStart status totalPrice discountAmount advanceAmount collectedAmount${all ? ' phone service district pincode address createdAt assignedStaff.artistName' : ''}`)
      .lean(),
    // studio bills (an artist's own purchase is not a company bill) still owed, with a due date by the last day
    Purchase.find({ owner: null, paid: { $ne: true }, dueDate: { $ne: null, $lte: istEnd(w.to) } })
      .select('supplier invoiceNo dueDate total gstAmount amountPaid')
      .lean(),
    Subscription.find({ status: 'active' }).select('name cost currency billingCycle renewalDate status autoRenew').lean(),
    TaxFiling.find({ status: 'pending', dueDate: { $gte: istStart(w.tomorrow), $lte: istEnd(w.to) } }).select('type periodMonth periodYear status dueDate amount').lean(),
    // rent, electricity… (Administrative Expenses → Fixed expenses); a few months back too, for the ones that were never paid
    fixedLinesBetween(addMonths(today.slice(0, 7), -LATE_MONTHS), w.to.slice(0, 7), today),
    Salary.findOne({ status: { $in: ['approved_by_hr', 'paid'] } }).sort({ year: -1, month: -1 }).select('month year').lean(),
    Salary.find({ status: 'paid', paymentDate: { $gte: payWindowStart } }).select('paymentDate').lean(),
    cashBankTotalsAt(null),
  ]);

  let payroll = null;
  if (lastRun) {
    const rows = await Salary.find({ year: lastRun.year, month: lastRun.month, status: { $in: ['approved_by_hr', 'paid'] } }).select('netAmount').lean();
    payroll = {
      month: `${lastRun.year}-${String(lastRun.month).padStart(2, '0')}`,
      total: Math.round(rows.reduce((t, r) => t + (Number(r.netAmount) || 0), 0) * 100) / 100,
      people: rows.length,
    };
  }
  const paidDays = paidLately.map((r) => (r.paymentDate ? istDayKey(r.paymentDate) : '')).filter(Boolean);
  const records = {
    bookings: bookings.map((b) => ({ ...b, day: b.serviceStart ? istDayKey(b.serviceStart) : '', bookedOn: b.createdAt ? istDayKey(b.createdAt) : '' })),
    purchases: purchases.map((p) => ({ ...p, day: istDayKey(p.dueDate) })),
    subscriptions: subscriptions.map((s) => ({ ...s, day: s.renewalDate ? istDayKey(s.renewalDate) : '' })),
    filings: filings.map((f) => ({ ...f, day: istDayKey(f.dueDate) })),
    fixed,
    payroll,
    payDay: usualPayDay(paidDays),
    // a month whose salaries have already gone out (this month, paid early) is not counted again
    paidMonths: [...new Set(paidDays.filter((d) => d >= firstMonth).map((d) => d.slice(0, 7)))],
  };

  // all = the downloadable report: every row in each list, not the biggest few
  const inDays = forecastFor(w, records, all ? FORECAST_ALL : FORECAST_TOP, all);
  const untilEnd = w.from === w.tomorrow ? inDays : forecastFor({ ...ahead }, records);
  const opening = Math.round(((Number(money.bank) || 0) + (Number(money.cash) || 0)) * 100) / 100;
  return {
    today,
    asked: w.asked,
    from: w.from,
    to: w.to,
    days: w.days,
    ...inDays,
    // overdue bills (due before these days, still unpaid) are shown apart, not added
    balance: {
      today: opening,
      bank: money.bank,
      cash: money.cash,
      accountsMissing: money.missing,
      accounts: money.count,
      from: ahead.from,
      in: untilEnd.in.total,
      out: untilEnd.out.total,
      expected: Math.round((opening + untilEnd.net) * 100) / 100,
    },
  };
};

