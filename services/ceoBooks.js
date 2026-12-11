// The CEO dashboard's figures (Zoho-style "Dashboard"): receivables and payables, the cash flow, income and expense month by month
// (accrual = the books; cash = money in and out of the bank and cash accounts), the top expenses and today's bank and cash. One
// fiscal year at a time (utils/ceoBooks.js resolveFy). Everything is a company TOTAL — no person's pay is named (the CEO login's rule).
import JournalEntry from '../models/JournalEntry.js';
import ChartOfAccount from '../models/ChartOfAccount.js';
import BankAccount from '../models/BankAccount.js';
import CeoBooksSetting from '../models/CeoBooksSetting.js';
import { liveCashBankTotals } from '../controllers/bankAccountController.js';
import { receivableItems, payableItems, buildAging } from '../controllers/accountingController.js';
import { addDays, istDayKey, istStart } from '../utils/istDate.js';
import { cashFlowYear, fyMonths, incomeExpenseYear, resolveFy, settingView, topExpenses } from '../utils/ceoBooks.js';

const IST = 'Asia/Kolkata';
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

export const loadCeoBooksSetting = async () =>
  (await CeoBooksSetting.findOneAndUpdate({ key: 'ceo' }, { $setOnInsert: { key: 'ceo' } }, { upsert: true, new: true, setDefaultsOnInsert: true }).lean());

/** The ledger accounts that ARE the bank and cash: those linked to the active Bank & Cash accounts (else every Cash / Bank account). */
const cashLedgerIds = async () => {
  const linked = await BankAccount.find({ active: true, ledger: { $ne: null } }).select('ledger').lean();
  if (linked.length) return new Set(linked.map((b) => String(b.ledger)));
  const accs = await ChartOfAccount.find({ $or: [{ isCash: true }, { isBank: true }, { accountType: { $in: ['cash', 'bank'] } }] }).select('_id').lean();
  return new Set(accs.map((a) => String(a._id)));
};

/**
 * The first day every active bank and cash account has a balance entered (the day after the latest FIRST balance; a balance is "as of
 * the end of" its day). null = an account has none at all, or there is no account: the books alone then.
 */
const balancesKnownFrom = async () => {
  const accs = await BankAccount.find({ active: true }).select('asOf history.asOf').lean();
  if (!accs.length) return null;
  let latest = null;
  for (const a of accs) {
    const days = [a.asOf, ...(a.history ?? []).map((h) => h.asOf)].filter(Boolean).map((d) => istDayKey(new Date(d)));
    if (!days.length) return null;
    const first = days.sort()[0];
    if (!latest || first > latest) latest = first;
  }
  return addDays(latest, 1);
};

/**
 * Money in and out of the bank and cash, per month of the year up to [cutoff] (today, or the year's last day), and what moved after
 * it (afterNet — a future-dated voucher included). Cash ↔ bank moves are not money in or out. [flowFrom]: only what moved from that
 * day counts towards the cash flow (`moves`); `all` keeps the whole year for the cash-basis income and expense.
 */
const cashMoves = async (range, ids, cutoff, flowFrom) => {
  const moves = new Map();
  const all = new Map();
  let afterNet = 0;
  if (!ids.size) return { moves, all, afterNet };
  const entries = await JournalEntry.find({ status: 'posted', date: { $gte: istStart(range.from) }, 'lines.account': { $in: [...ids] } })
    .select('date lines.account lines.debit lines.credit')
    .lean();
  const add = (map, key, delta) => {
    const m = map.get(key) ?? { in: 0, out: 0 };
    if (delta > 0) m.in += delta;
    else m.out -= delta;
    map.set(key, m);
  };
  for (const e of entries) {
    let delta = 0;
    let other = false;
    for (const l of e.lines ?? []) {
      if (ids.has(String(l.account))) delta += (l.debit || 0) - (l.credit || 0);
      else other = true;
    }
    if (!other || Math.abs(delta) < 0.005) continue; // a transfer between bank and cash, or nothing moved
    const day = istDayKey(e.date);
    if (day > cutoff) {
      afterNet += delta;
      continue;
    }
    add(all, day.slice(0, 7), delta);
    if (day >= flowFrom) add(moves, day.slice(0, 7), delta);
  }
  return { moves, all, afterNet };
};

/**
 * Income and expense per month from the books (accrual), and each expense account's year — up to [cutoff] only: a booking is posted on
 * its EVENT day, so a wedding still to come is not income yet (Zoho shows nothing after today either).
 */
const bookMoves = async (range, cutoff) => {
  const rows = await JournalEntry.aggregate([
    { $match: { status: 'posted', date: { $gte: istStart(range.from), $lt: istStart(addDays(cutoff, 1)) } } },
    { $unwind: '$lines' },
    {
      $group: {
        _id: { m: { $dateToString: { format: '%Y-%m', date: '$date', timezone: IST } }, a: '$lines.account' },
        dr: { $sum: '$lines.debit' },
        cr: { $sum: '$lines.credit' },
      },
    },
  ]);
  const accounts = await ChartOfAccount.find({ _id: { $in: [...new Set(rows.map((r) => String(r._id.a)))] } }).select('name nature').lean();
  const expenseIds = accounts.filter((a) => a.nature === 'expense').map((a) => a._id);
  // the first expense the books hold this year: before it, the company's costs were kept outside the ERP
  const firstExpense = expenseIds.length
    ? await JournalEntry.findOne({ status: 'posted', date: { $gte: istStart(range.from), $lt: istStart(addDays(cutoff, 1)) }, 'lines.account': { $in: expenseIds } }).sort({ date: 1 }).select('date').lean()
    : null;
  const byId = new Map(accounts.map((a) => [String(a._id), a]));
  const byMonth = new Map();
  const expenseByAccount = new Map();
  for (const r of rows) {
    const a = byId.get(String(r._id.a));
    if (!a || !['income', 'expense'].includes(a.nature)) continue;
    const m = byMonth.get(r._id.m) ?? { income: 0, expense: 0 };
    if (a.nature === 'income') m.income += (r.cr || 0) - (r.dr || 0);
    else {
      const v = (r.dr || 0) - (r.cr || 0);
      m.expense += v;
      expenseByAccount.set(String(a._id), { name: a.name, amount: (expenseByAccount.get(String(a._id))?.amount ?? 0) + v });
    }
    byMonth.set(r._id.m, m);
  }
  return { byMonth, expenses: [...expenseByAccount.values()], expensesFrom: firstExpense ? istDayKey(firstExpense.date) : null };
};

const dues = (items, asOf) => {
  const aging = buildAging(items, asOf);
  return {
    total: aging.totalOutstanding,
    notYetDue: aging.totalNotYetDue,
    overdue: aging.totalOverdue,
    overdueCount: items.filter((i) => i.amount > 0.5 && i.days >= 0).length,
    buckets: aging.buckets,
  };
};

/** The whole dashboard for the fiscal year asked ([fy], the year it starts), as the setup allows. */
export const ceoBooksDashboard = async ({ fy, now = new Date() } = {}) => {
  const stored = await loadCeoBooksSetting();
  const setting = settingView(stored);
  const today = istDayKey(now);
  const { range, locked, options } = resolveFy({ fy, setting, today });
  const months = fyMonths(range);
  // what has happened: up to today in this year, the whole of a past year
  const cutoff = range.to < today ? range.to : today;
  const ids = await cashLedgerIds();
  // the cash flow starts where every bank and cash balance is known (else the whole year, from the books)
  const known = await balancesKnownFrom();
  const flowFrom = known && known > range.from ? known : range.from;
  const [cash, books, bank, receivables, payables] = await Promise.all([
    cashMoves(range, ids, cutoff, flowFrom),
    bookMoves(range, cutoff),
    liveCashBankTotals(),
    receivableItems(now),
    payableItems(now),
  ]);
  const cashFlow = cashFlowYear({ months, moves: cash.moves, closingNow: bank.total, afterNet: cash.afterNet, startDay: flowFrom > cutoff ? null : flowFrom });
  if (flowFrom > cutoff) {
    // no balance known in this year yet: nothing to draw
    cashFlow.months = cashFlow.months.map((m) => ({ ...m, known: false, opening: 0, in: 0, out: 0, closing: 0 }));
    Object.assign(cashFlow, { startsOn: flowFrom, opening: cashFlow.closing, incoming: 0, outgoing: 0 });
  }
  const cashBasis = new Map(months.map((k) => [k, { income: cash.all.get(k)?.in ?? 0, expense: cash.all.get(k)?.out ?? 0 }]));
  return {
    companyName: setting.companyName || process.env.COMPANY_NAME || 'Team N Makeovers',
    fy: { ...range, locked, current: options[0].fy === range.fy, today },
    fyOptions: options,
    sections: setting.sections,
    receivables: dues(receivables, now),
    payables: dues(payables, now),
    // asOn: the day the closing balance is of (today in this year)
    cashFlow: { ...cashFlow, from: range.from, to: range.to, asOn: cutoff },
    incomeExpense: { accrual: incomeExpenseYear(months, books.byMonth), cash: incomeExpenseYear(months, cashBasis) },
    topExpenses: topExpenses(books.expenses),
    // the first day the books hold an expense this year (null = none): what came before was kept outside the ERP
    expensesFrom: books.expensesFrom,
    banking: { bank: round2(bank.bank), cash: round2(bank.cash), total: round2(bank.total), accounts: bank.count ?? 0 },
  };
};
