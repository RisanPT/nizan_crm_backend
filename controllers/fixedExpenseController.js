// Fixed expenses (Administrative Expenses → Fixed expenses): the costs that come back every month, their forecast and the bills that paid
// them. Accounts, the finance head and admins; the CEO / Executive Director only read. Rules: utils/fixedExpenses.js.
import AdminExpense from '../models/AdminExpense.js';
import ChartOfAccount from '../models/ChartOfAccount.js';
import FixedExpense from '../models/FixedExpense.js';
import { billChoices, billLinkFor, billMonthsOf, findFixed, fixedOverview, keepBills, sameNameAs } from '../services/fixedExpenses.js';
import { isApprover } from '../utils/departmentScope.js';
import { isLeadership } from '../utils/leadership.js';
import { LATE_MONTHS, MAX_WINDOW, addMonths, cleanFixedExpense, isDueMonth, isMonth, monthsBetween, nameKey, withOverride } from '../utils/fixedExpenses.js';
import { todayIst } from '../utils/istDate.js';

const refuse = (status, message, code) => Object.assign(new Error(message), { status, code });

/** Runs [work]; a refusal answers with its own status, anything else is a 500. */
const handler = (write, work) => async (req, res) => {
  try {
    if (!isApprover(req.user)) throw refuse(403, 'Only Accounts can see the fixed expenses.');
    if (write && isLeadership(req.user)) throw refuse(403, 'This login is view-only.');
    await work(req, res);
  } catch (error) {
    res.status(error.status ?? 500).json({ message: error.message, ...(error.code && error.status ? { code: error.code } : {}) });
  }
};

const fixedOr404 = async (id) => {
  const f = await findFixed(id);
  if (!f) throw refuse(404, 'That fixed expense was not found. It may have been deleted.');
  return f;
};

/** The head must be an expense ledger that is still in use (an unchanged one is not checked again: it may have been archived since). */
const checkHead = async (code, before = '') => {
  if (code === before) return;
  const ok = await ChartOfAccount.exists({ code, nature: 'expense', status: { $ne: 'archived' }, group: { $not: /non-cash/i } });
  if (!ok) throw refuse(400, `Unknown expense head "${code}".`);
};

const stamp = (user, kind) => ({ [`${kind}By`]: user?._id ?? null, [`${kind}ByName`]: user?.name ?? '' });
const sameKind = (a, b) => a.expenseHead === b.expenseHead && nameKey(a.vendor) === nameKey(b.vendor);

// @route GET /api/admin-expenses/fixed?from=YYYY-MM&to=YYYY-MM   (3 months back to a year ahead unless said)
export const getFixedExpenses = handler(false, async (req, res) => {
  const today = todayIst();
  const month = today.slice(0, 7);
  const from = isMonth(req.query.from) ? req.query.from : addMonths(month, -LATE_MONTHS);
  const to = isMonth(req.query.to) ? req.query.to : addMonths(month, 12);
  if (from > to) throw refuse(400, 'The first month is after the last month.');
  if (monthsBetween(from, to) >= MAX_WINDOW) throw refuse(400, `Choose up to ${MAX_WINDOW} months.`);
  res.json(await fixedOverview({ from, to, today }));
});

const saved = async (res, status = 200) => {
  const today = todayIst();
  const month = today.slice(0, 7);
  res.status(status).json(await fixedOverview({ from: addMonths(month, -LATE_MONTHS), to: addMonths(month, 12), today }));
};

const clashText = (hit) => `There is already a fixed expense "${hit.name}" in ${hit.department}. Change that one, or use another name.`;

// @route POST /api/admin-expenses/fixed   { name, department, expenseHead, vendor, basis, amount, everyMonths, dueDay, startMonth, endMonth, notes }
export const createFixedExpense = handler(true, async (req, res) => {
  const { value, error } = cleanFixedExpense(req.body, { thisMonth: todayIst().slice(0, 7) });
  if (error) throw refuse(400, error);
  await checkHead(value.expenseHead);
  const hit = await sameNameAs(value);
  if (hit) throw refuse(400, clashText(hit));
  await keepBills((f) => sameKind(f, value));
  await FixedExpense.create({ ...value, ...stamp(req.user, 'created') });
  await saved(res, 201);
});

// @route PUT /api/admin-expenses/fixed/:id   the same fields; a new amount counts from amountFrom ('YYYY-MM', this month unless said)
export const updateFixedExpense = handler(true, async (req, res) => {
  const f = await fixedOr404(req.params.id);
  const { value, error } = cleanFixedExpense(req.body, { prev: f.toObject(), thisMonth: todayIst().slice(0, 7) });
  if (error) throw refuse(400, error);
  await checkHead(value.expenseHead, f.expenseHead);
  const hit = await sameNameAs(value, f._id);
  if (hit) throw refuse(400, clashText(hit));
  const movesBills = !sameKind(f, value) || f.department !== value.department || f.name !== value.name;
  if (movesBills) await keepBills((x) => sameKind(x, f) || sameKind(x, value));
  Object.assign(f, value, stamp(req.user, 'updated'));
  await f.save();
  await saved(res);
});

// @route DELETE /api/admin-expenses/fixed/:id   only while no bill was recorded for it
export const deleteFixedExpense = handler(true, async (req, res) => {
  const f = await fixedOr404(req.params.id);
  const months = await billMonthsOf(f);
  if (months > 0) throw refuse(400, `"${f.name}" has bills in ${months} month${months === 1 ? '' : 's'}. Set its last month instead, so those months stay as they are.`, 'has_bills');
  await f.deleteOne();
  await saved(res);
});

// @route PUT /api/admin-expenses/fixed/:id/month   { month, amount }   that month's own amount; 0 = not due that month; null = back to normal
export const setFixedMonth = handler(true, async (req, res) => {
  const f = await fixedOr404(req.params.id);
  const { month } = req.body;
  if (!isMonth(month) || !isDueMonth(f, month)) throw refuse(400, `"${f.name}" is not due in that month.`);
  let amount = null;
  if (req.body.amount !== null && req.body.amount !== undefined) {
    amount = Math.round(Number(req.body.amount) * 100) / 100;
    if (req.body.amount === '' || !Number.isFinite(amount) || amount < 0 || amount > 1e9) throw refuse(400, 'Type an amount, or 0 when it is not due that month.');
  }
  f.overrides = withOverride(f.overrides, month, amount);
  Object.assign(f, stamp(req.user, 'updated'));
  await f.save();
  await saved(res);
});

// @route GET /api/admin-expenses/fixed/:id/bills?month=YYYY-MM   recorded bills that could be this month's
export const getBillChoices = handler(false, async (req, res) => {
  const f = await fixedOr404(req.params.id);
  if (!isMonth(req.query.month)) throw refuse(400, 'Choose the month.');
  res.json(await billChoices(f, req.query.month));
});

// @route PUT /api/admin-expenses/fixed/:id/bills   { expenseId, month }   this recorded bill is that month's
export const pickBill = handler(true, async (req, res) => {
  const link = await billLinkFor(req.params.id, req.body.month);
  if (link.error) throw refuse(400, link.error);
  const e = await billOr404(req.body.expenseId);
  if (e.status === 'rejected') throw refuse(400, 'That expense was rejected, so it cannot count as a payment.');
  await AdminExpense.updateOne({ _id: e._id }, { $set: { ...link, fixedOff: false } }, { timestamps: false });
  await saved(res);
});

// @route DELETE /api/admin-expenses/fixed/:id/bills/:expenseId   this bill is not that expense's: it is not matched by itself again
export const unpickBill = handler(true, async (req, res) => {
  await fixedOr404(req.params.id);
  const e = await billOr404(req.params.expenseId);
  await AdminExpense.updateOne({ _id: e._id }, { $set: { fixedExpenseId: null, fixedMonth: '', fixedOff: true } }, { timestamps: false });
  await saved(res);
});

const billOr404 = async (id) => {
  const e = /^[a-f\d]{24}$/i.test(String(id ?? '')) ? await AdminExpense.findById(id).select('status source').lean() : null;
  if (!e) throw refuse(404, 'That expense was not found. It may have been deleted.');
  if (e.source === 'hra') throw refuse(400, 'HRA payments are counted from the HRA screen by themselves.');
  return e;
};
