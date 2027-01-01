// Fixed expenses — the database side (rules: utils/fixedExpenses.js). Reading works out every month from the fixed expenses and the bills
// recorded in Administrative Expenses; nothing is written while reading, and nothing here ever touches the books.
import mongoose from 'mongoose';
import AdminExpense from '../models/AdminExpense.js';
import FixedExpense from '../models/FixedExpense.js';
import {
  AVERAGE_LOOKBACK, HRA_HEAD, addMonths, averageBefore, billMoney, dueMonths, isDueMonth, isMonth, linesFor, matchBills, nameKey, rateAt,
} from '../utils/fixedExpenses.js';
import { istDayKey, istStart } from '../utils/istDate.js';

const BILL_FIELDS = 'title vendor department expenseHead amount gstType gstAmount date status source fixedExpenseId fixedMonth fixedOff';
const withDay = (e) => ({ ...e, day: e.date ? istDayKey(e.date) : '' });

/** The bills that could count for [fixed]: linked to one of them, or since [sinceMonth] under one of their heads (HRA payments too). */
const loadBills = async (fixed, sinceMonth) => {
  if (!fixed.length) return [];
  const since = istStart(`${sinceMonth}-01`);
  const or = [
    { fixedExpenseId: { $in: fixed.map((f) => f._id) } },
    { fixedExpenseId: null, expenseHead: { $in: [...new Set(fixed.map((f) => f.expenseHead))] }, date: { $gte: since } },
  ];
  if (fixed.some((f) => f.expenseHead === HRA_HEAD)) or.push({ source: 'hra', date: { $gte: since } });
  const rows = await AdminExpense.find({ status: { $ne: 'rejected' }, $or: or }).select(BILL_FIELDS).lean();
  return rows.map(withDay);
};

/** Every fixed expense with its bills matched, for months from [from] on (and far enough back for the averages). */
const load = async (from, today) => {
  const fixed = await FixedExpense.find({}).sort({ name: 1 }).lean();
  const thisMonth = today.slice(0, 7);
  const oldest = from < thisMonth ? from : thisMonth;
  const matched = matchBills(fixed, await loadBills(fixed, addMonths(oldest, -AVERAGE_LOOKBACK)));
  return { fixed, matched };
};

/** The lines of [from]–[to] ('YYYY-MM') with each expense's name and vendor — for the Finance Head forecast. */
export const fixedLinesBetween = async (from, to, today) => {
  const { fixed, matched } = await load(from, today);
  const by = new Map(fixed.map((f) => [String(f._id), f]));
  return linesFor(fixed, matched, { from, to, today }).map((l) => ({ ...l, name: by.get(l.fixedId).name, vendor: by.get(l.fixedId).vendor }));
};

const view = (f, bills, thisMonth) => {
  const avg = averageBefore(bills, addMonths(thisMonth, 1), thisMonth);
  return {
    id: String(f._id),
    name: f.name,
    department: f.department,
    expenseHead: f.expenseHead,
    vendor: f.vendor,
    basis: f.basis,
    amount: rateAt(f.rates, thisMonth < f.startMonth ? f.startMonth : thisMonth), // the typed amount in force
    rates: f.rates,
    overrides: f.overrides,
    average: avg, // the average of the last bills, whatever the basis: the form offers it
    everyMonths: f.everyMonths,
    dueDay: f.dueDay,
    startMonth: f.startMonth,
    endMonth: f.endMonth,
    notes: f.notes,
    updatedByName: f.updatedByName || f.createdByName,
    updatedAt: f.updatedAt,
    billMonths: [...(bills?.keys() ?? [])].filter((m) => m >= f.startMonth).length,
  };
};

/** The tab: every fixed expense, and each month of it from [from] to [to]. */
export const fixedOverview = async ({ from, to, today }) => {
  const { fixed, matched } = await load(from, today);
  const thisMonth = today.slice(0, 7);
  return {
    today, month: thisMonth, from, to,
    items: fixed.map((f) => view(f, matched.get(String(f._id)), thisMonth)),
    lines: linesFor(fixed, matched, { from, to, today }),
  };
};

export const findFixed = (id) => (mongoose.isValidObjectId(id) ? FixedExpense.findById(id) : null);

/** Another fixed expense that is still running with this name in this department? */
export const sameNameAs = async ({ name, department, startMonth }, exceptId = null) => {
  const rows = await FixedExpense.find(exceptId ? { _id: { $ne: exceptId } } : {}).select('name department endMonth').lean();
  return rows.find((r) => nameKey(r.name) === nameKey(name) && r.department === department && (!r.endMonth || r.endMonth >= startMonth)) ?? null;
};

/**
 * Before a fixed expense's head or vendor changes — or another one with the same head and vendor joins it — the bills that count for the
 * ones there now are linked to them, so the past keeps what was paid. Only the link on the bill changes, never the bill.
 */
export const keepBills = async (test) => {
  const all = await FixedExpense.find({}).lean();
  const touched = new Set(all.filter(test).map((f) => String(f._id)));
  if (!touched.size) return 0;
  const bills = matchBills(all, await loadBills(all, '2000-01'));
  const ops = [];
  for (const [id, months] of bills) {
    if (!touched.has(id)) continue;
    for (const [month, list] of months) {
      for (const b of list) {
        if (b.linked || b.hra) continue; // HRA always counts by itself
        ops.push({ updateOne: { filter: { _id: b.id, fixedExpenseId: null }, update: { $set: { fixedExpenseId: new mongoose.Types.ObjectId(id), fixedMonth: month } }, timestamps: false } });
      }
    }
  }
  if (ops.length) await AdminExpense.bulkWrite(ops);
  return ops.length;
};

/** How many months from its first one have a bill (a fixed expense with bills is ended, not deleted). */
export const billMonthsOf = async (f) => {
  const all = await FixedExpense.find({}).lean();
  const bills = matchBills(all, await loadBills(all, f.startMonth)).get(String(f._id));
  return [...(bills?.keys() ?? [])].filter((m) => m >= f.startMonth).length;
};

/** The link a bill recorded from [month]'s row gets: { fixedExpenseId, fixedMonth } or { error }. */
export const billLinkFor = async (id, month) => {
  const f = await findFixed(id);
  if (!f) return { error: 'That fixed expense was not found. It may have been deleted.' };
  if (!isMonth(month) || !isDueMonth(f, month)) return { error: `"${f.name}" is not due in that month.` };
  return { fixedExpenseId: f._id, fixedMonth: month };
};

/** Recorded bills somebody could pick for [month] of [f]: from the month before to two months after, the likeliest first. */
export const billChoices = async (f, month) => {
  const from = istStart(`${addMonths(month, -1)}-01`);
  const until = istStart(`${addMonths(month, 3)}-01`);
  const [rows, all] = await Promise.all([
    AdminExpense.find({ status: { $ne: 'rejected' }, source: { $ne: 'hra' }, date: { $gte: from, $lt: until } }).select(BILL_FIELDS).sort({ date: -1 }).limit(500).lean(),
    FixedExpense.find({}).lean(),
  ]);
  const bills = rows.map(withDay);
  const usedBy = new Map();
  for (const [id, months] of matchBills(all, bills)) for (const [m, list] of months) for (const b of list) usedBy.set(b.id, { id, month: m });
  const mine = String(f._id);
  const names = new Map(all.map((x) => [String(x._id), x.name]));
  const score = (e) => (e.expenseHead === f.expenseHead ? 2 : 0) + (nameKey(e.vendor) && nameKey(e.vendor) === nameKey(f.vendor) ? 4 : 0) + (e.department === f.department ? 1 : 0);
  return bills
    .map((e) => ({ e, used: usedBy.get(String(e._id)) ?? null }))
    .filter(({ used }) => !(used && used.id === mine && used.month === month))
    .sort((a, b) => score(b.e) - score(a.e) || b.e.day.localeCompare(a.e.day))
    .slice(0, 60)
    .map(({ e, used }) => ({
      id: String(e._id), title: e.title, vendor: e.vendor, department: e.department, expenseHead: e.expenseHead, day: e.day,
      amount: billMoney(e), status: e.status, usedFor: used ? { name: names.get(used.id) ?? '', month: used.month } : null,
    }));
};

/** The next due month from [month] on, or '' (for a message). */
export const nextDueMonth = (f, month) => dueMonths(f, month, addMonths(month, 12))[0] ?? '';
