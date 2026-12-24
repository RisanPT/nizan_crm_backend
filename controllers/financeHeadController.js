// The Finance Head dashboard (lib/features/finance/presentation/screens/finance_head_dashboard_screen.dart). Read only.
// Readers: the finance logins that run the books — admin / manager, Accounts and the finance head. Not the CEO / Executive Director:
// the department split carries salary totals, and a small department's total is one person's pay (leadership sees no pay).
import asyncHandler from 'express-async-handler';
import { parseDayParam } from '../utils/istDate.js';
import { FinanceHeadError, financeHeadActivity, financeHeadDepartments, financeHeadForecast, financeHeadSummary } from '../services/financeHead.js';

const READERS = ['admin', 'manager', 'accounts', 'finance_head'];
export const mayReadFinanceHead = (u) => !!u && READERS.includes(String(u.role ?? '').trim().toLowerCase());

const refuse = (res) => res.status(403).json({ message: 'The Finance Head dashboard is for the finance team.' });

/** ?from=&to= (both IST days) = a range of the user's own; a bad day reaches the rules as '' and is refused there. */
const rangeOf = (q) => (q.from != null || q.to != null ? { from: parseDayParam(q.from) ?? '', to: parseDayParam(q.to) ?? '' } : {});

const send = async (res, work) => {
  try {
    res.json(await work());
  } catch (e) {
    if (e instanceof FinanceHeadError) return res.status(e.status).json({ message: e.message });
    throw e;
  }
};

// @route GET /api/finance-head/summary?month=YYYY-MM | ?from=YYYY-MM-DD&to=YYYY-MM-DD — the 4 cards and Revenue vs Expenses
export const getFinanceHeadSummary = asyncHandler(async (req, res) => {
  if (!mayReadFinanceHead(req.user)) return refuse(res);
  await send(res, () => financeHeadSummary({ month: req.query.month, ...rangeOf(req.query) }));
});

// @route GET /api/finance-head/activity?month=YYYY-MM&view=daily|weekly|monthly | ?from=&to= — Sales Overview and Receivables
export const getFinanceHeadActivity = asyncHandler(async (req, res) => {
  if (!mayReadFinanceHead(req.user)) return refuse(res);
  await send(res, () => financeHeadActivity({ month: req.query.month, view: String(req.query.view ?? 'daily'), ...rangeOf(req.query) }));
});

// @route GET /api/finance-head/departments?from=YYYY-MM-DD&to=YYYY-MM-DD — Department-wise Expenses (at most a year)
export const getFinanceHeadDepartments = asyncHandler(async (req, res) => {
  if (!mayReadFinanceHead(req.user)) return refuse(res);
  const from = parseDayParam(req.query.from);
  const to = parseDayParam(req.query.to);
  if (!from || !to || from > to) return res.status(400).json({ message: 'Choose the days to show.' });
  if ((new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 86400000 > 366) {
    return res.status(400).json({ message: 'Choose a year or less.' });
  }
  await send(res, () => financeHeadDepartments({ from, to }));
});

// @route GET /api/finance-head/forecast?from=YYYY-MM-DD&to=YYYY-MM-DD[&rows=all] — money expected in and out over the days still to come
//        (rows=all: every row in each list, for the downloadable forecast report)
export const getFinanceHeadForecast = asyncHandler(async (req, res) => {
  if (!mayReadFinanceHead(req.user)) return refuse(res);
  await send(res, () => financeHeadForecast({ from: parseDayParam(req.query.from) ?? '', to: parseDayParam(req.query.to) ?? '', all: req.query.rows === 'all' }));
});
