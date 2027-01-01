import mongoose from 'mongoose';
import Expense from '../models/Expense.js';
import { notifyRoles } from '../utils/notify.js';
import { postDoc, unpostDoc, safePost } from '../services/posting.js';
import { applyMoneyAccount } from '../utils/moneyAccount.js';
import { planApproval, planRejection } from '../utils/expenseApproval.js';
import { runFinanceList } from '../services/financeList.js';
import { isNewStyleQuery, parseFinanceQuery, QueryError } from '../utils/financeListQuery.js';
import { cleanMeals, canonicalMeals, mealsOf, mealsText, singleMeal, mealDayKey } from '../utils/mealAllocation.js';
import { attachMealAllocation, computeAllocations } from '../services/mealAllocation.js';
import { teamMealStates, teamMealKey } from '../services/teamMealLimit.js';
import { teamMealCheck, poolPerHead } from '../utils/foodAllowance.js';
import FoodAllowance from '../models/FoodAllowance.js';
import { istStart, istEnd } from '../utils/istDate.js';
import { foodLimitReport } from '../services/foodLimitCheck.js';
import { FOOD_LIMIT_FILTERS, foodLimitSummary, matchesFoodLimit } from '../utils/foodLimits.js';
import { cameramanKey, cameramenOf, countedCameramenOf, pickCameramen } from '../utils/cameramen.js';
import { listCameramen, markOnShoot } from '../services/cameramen.js';
import {
  APPROVER_ROLES, EXPENSE_STAFF, HISTORY_CAP,
  billDateProblem, changesBetween, decidedEditProblem, expenseReadScope, historyEntry, isOwnerRole, staleApprovalProblem,
} from '../utils/expenseRules.js';
import { duplicatesFor, photoUsedElsewhere, withDuplicates } from '../services/expenseDuplicates.js';
import { workBillProblem } from '../services/workBillRule.js';
import { billsOf, billsOverLimit, cleanBills, oldAppProblem, photosOf, sameBills } from '../utils/expenseBills.js';

const expensePopulate = [
  // travelDistanceKm: the work's distance, shown to Accounts beside the food bill
  // serviceStart/serviceEnd = the event dates, shown on the bill card.
  { path: 'bookingId', select: 'bookingNumber customerName service travelDistanceKm bookingItems.travelDistanceKm serviceStart serviceEnd' },
  { path: 'employeeId', select: 'name phone artistRole status' },
  { path: 'verifiedBy', select: 'name role' },
];

// @desc    Artist expenses, newest first. With ?page / ?summary / ?export / ?from / ?search /
//          ?sort … (the Accounts screens) it is filtered, sorted and paged on the server —
//          see services/financeList.js. Without them, the plain list older callers expect.
// With ?withWorks=1 (the Accounts screens) each FOOD expense also carries `allocation`: the
// work it was eaten for (by the meal's time) and why — services/mealAllocation.js. A failure
// there never fails the list; the expenses are then returned without it.
const withAllocation = async (out, req) => {
  if (req.query.withWorks !== '1' || req.user?.role === 'driver') return out;
  try {
    if (Array.isArray(out)) return await attachMealAllocation(out.map((d) => d.toJSON()));
    const items = await attachMealAllocation(out.items.map((d) => d.toJSON()));
    return { ...out, items };
  } catch (err) {
    console.error('meal allocation failed:', err.message);
    return out;
  }
};

/// Is the team over its limit for the meal(s) on the work this food expense counts under?
///   → { workId, meal, meals, heads, allowancePerHead, limit, alreadySpent, thisAmount, total, over, status } | null
/// (null for anything that is not a meal under a client work). `meals` is the pool the limit is for —
/// the entry's own meals, plus any other the team tied to them on that work — and `meal` its key
/// ('lunch', or 'breakfast+lunch+dinner'); allowancePerHead is the sum over the pool. Never throws:
/// a failure just means no check is reported.
const limitCheckFor = async (expense) => {
  try {
    const meals = mealsOf(expense);
    if (expense.category !== 'food' || meals.length === 0) return null;
    if (expense.workType === 'model_shoot') return await shootLimitCheckFor(expense, meals);
    const { byExpense } = await computeAllocations([expense.toObject()]);
    const workId = byExpense.get(String(expense._id))?.shares?.[0]?.bookingId;
    if (!workId) return null;
    // they ate with the team: heads too — the ones a shoot that day lists, or all once approved (utils/cameramen.js)
    const cameramen = countedCameramenOf(expense).map(cameramanKey);
    const dayKey = mealDayKey(expense.date); // the team and the bills of THAT day (services/teamMealLimit.js)
    const state = (await teamMealStates([{ workId, meals, dayKey, cameramen }], { excludeExpenseId: expense._id })).get(teamMealKey(workId, meals, dayKey));
    if (!state) return null;
    return { workId, meal: state.meals.join('+'), meals: state.meals, ...teamMealCheck({ heads: state.heads, allowancePerHead: state.allowancePerHead, alreadySpent: state.alreadySpent, amount: expense.amount }) };
  } catch (err) {
    console.error('team limit check failed:', err.message);
    return null;
  }
};

/// A model shoot's food (audit 2026-12-24 — it no longer skips the check): no work, no team, so it is HER limit — one head × the allowance
/// for the meals, against her other model-shoot food for them that day. Same shape as the team check (workId null). Never throws.
const shootLimitCheckFor = async (expense, meals) => {
  try {
    const day = mealDayKey(expense.date);
    const [rules, others] = await Promise.all([
      FoodAllowance.find({ active: true }).lean(),
      Expense.find({
        _id: { $ne: expense._id },
        employeeId: expense.employeeId,
        category: 'food',
        workType: 'model_shoot',
        status: { $ne: 'rejected' },
        date: { $gte: istStart(day), $lte: istEnd(day) },
      })
        .select('meal meals amount')
        .lean(),
    ]);
    const perHead = poolPerHead(rules, meals, day);
    const alreadySpent = others.filter((o) => mealsOf(o).some((m) => meals.includes(m))).reduce((sum, o) => sum + (Number(o.amount) || 0), 0);
    return { workId: null, meal: meals.join('+'), meals, ...teamMealCheck({ heads: 1, allowancePerHead: perHead, alreadySpent, amount: expense.amount }) };
  } catch (err) {
    console.error('model shoot limit check failed:', err.message);
    return null;
  }
};

/// What the client sent for the meals of a food entry: `meals` (a list — one bill may cover several
/// meals), else the older single `meal`. → { meals: [...cleaned], meal: the single one or '' }
const mealFields = (meals, meal, category) => {
  const list = cleanMeals(canonicalMeals(meals).length > 0 ? meals : meal, category);
  return { meals: list, meal: singleMeal(list) };
};

// Who may write artist expenses (audit 2026-12-24 — before, ANY login could add, edit or delete anyone's):
//   an artist (or driver) — her OWN, and edit or delete only while pending; she attaches a bill photo for every amount;
//   the finance team (admin, manager, accounts, finance_head) — anyone's. Reading, dates, copies, approving and history:
//   utils/expenseRules.js.
const mayWrite = (user) => isOwnerRole(user) || EXPENSE_STAFF.has(user?.role);
/// A bill photo is an uploaded image's link (https://…); '' = none.
const billOf = (v) => String(v ?? '').trim();
const BILL_URL = /^https?:\/\/\S+$/i;
/// The amount sent → a number more than 0, or null.
const amountOk = (v) => {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').trim());
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
};
const SAME_PHOTO = 'This bill photo is already on another bill. Attach the photo of this bill.';
/// An artist's bill, or her several bills together, over the team's limit for the meal → why it can't be saved, else null
/// (utils/expenseBills.js). Accounts may save it: then it is flagged, as before.
const overLimitProblem = async (expense, user) => {
  if (!isOwnerRole(user)) return null;
  const check = await limitCheckFor(expense);
  const waiting = cameramenOf(expense).length - countedCameramenOf(expense).length;
  return billsOverLimit(check, mealsText(check?.meals ?? []), { bills: billsOf(expense).length || 1, waiting });
};
/// Two saves of one bill at once (models/Expense.js optimisticConcurrency) → 409; anything else → 500.
const failSave = (res, error) =>
  error?.name === 'VersionError'
    ? res.status(409).json({ message: 'Someone else changed this bill just now. Open it again.', code: 'changed' })
    : res.status(error instanceof QueryError ? error.status : 500).json({ message: error.message });
/// Adds one line to the bill's history (the last HISTORY_CAP kept).
const pushHistory = (expense, line) => {
  const list = [...(expense.history ?? []), line];
  expense.history = list.slice(-HISTORY_CAP);
};
/// The duplicates of one bill, as the list shows them ([] when none).
const duplicatesOfOne = async (expense) => (await duplicatesFor([expense])).get(String(expense._id)) ?? [];

// The food limit checks (utils/foodLimits.js) are for those who approve bills.
const FOOD_CHECK_ROLES = new Set(['accounts', 'finance_head', 'admin', 'manager']);

/// The Food tab's limit check on the list (Accounts only; ignored for anyone else):
///   ?foodLimit=over|within|unchecked  only the food bills whose check says so (paging and totals stay right)
///   ?withFoodCheck=1                   each food bill carries `foodCheck`
/// Both come from ONE report over the list's dates — every artist's food, as a team's total needs it.
const listFoodCheck = async (req) => {
  const want = String(req.query.foodLimit ?? '').trim();
  const attach = req.query.withFoodCheck === '1';
  if ((!want && !attach) || !FOOD_CHECK_ROLES.has(req.user?.role)) return null;
  if (want && !FOOD_LIMIT_FILTERS.includes(want)) throw new QueryError(`foodLimit must be one of: ${FOOD_LIMIT_FILTERS.join(', ')}.`);
  const { from, to } = parseFinanceQuery(req.query, 'expense');
  const report = await foodLimitReport({ from, to });
  const onlyIds = want ? [...report.entries.values()].filter((c) => matchesFoodLimit(c, want)).map((c) => c.expenseId) : null;
  return { report, onlyIds, attach };
};

const withFoodChecks = (out, fc) => {
  if (!fc?.attach) return out;
  const one = (d) => {
    const j = typeof d?.toJSON === 'function' ? d.toJSON() : d;
    const c = fc.report.entries.get(String(j?._id ?? j?.id ?? ''));
    return c ? { ...j, foodCheck: c } : j;
  };
  return Array.isArray(out) ? out.map(one) : { ...out, items: out.items.map(one) };
};

export const getExpenses = async (req, res) => {
  try {
    // an artist / driver reads her own; the finance team, leadership and roles given the finance screens read all (utils/expenseRules.js)
    if (!expenseReadScope(req.user)) return res.status(403).json({ message: 'Not authorized to see artist expenses' });
    if (isNewStyleQuery(req.query)) {
      const fc = await listFoodCheck(req);
      const out = await runFinanceList({ kind: 'expense', query: req.query, user: req.user, populate: expensePopulate, onlyIds: fc?.onlyIds ?? null });
      // each bill that looks like another one carries `duplicates` (a flag for Accounts; services/expenseDuplicates.js)
      return res.json(await withDuplicates(withFoodChecks(await withAllocation(out, req), fc)));
    }
    const { status, employeeId, bookingId, workType } = req.query;
    const filter = {};
    if (status) filter.status = status;
    if (workType && workType !== 'All') filter.workType = workType;
    
    // Role-based scoping
    if (req.user && (req.user.role === 'artist' || req.user.role === 'driver')) {
      filter.employeeId = req.user.employeeId;
    } else if (employeeId) {
      filter.employeeId = employeeId;
    }

    if (bookingId) filter.bookingId = bookingId;

    const expenses = await Expense.find(filter)
      .populate(expensePopulate)
      .sort({ date: -1, createdAt: -1 });
    res.json(await withDuplicates(expenses));
  } catch (error) {
    res.status(error instanceof QueryError ? error.status : 500).json({ message: error.message });
  }
};

// @desc    The Food tab's limit panel: the three checks over a date range — meal by team, full day per person, team per day
//          (utils/foodLimits.js). ?employeeId= narrows it to one artist (her bills, her days, the teams she was on).
// @route   GET /api/expenses/food-check?from=&to=&employeeId=
// @access  Private — those who approve bills
// @returns { from, to, dayLimit: { amount, source: set|meals } | null, totals, personDays, teamDays, truncated }
export const getFoodCheck = async (req, res) => {
  try {
    if (!FOOD_CHECK_ROLES.has(req.user?.role)) return res.status(403).json({ message: 'Not authorized' });
    const { from, to } = parseFinanceQuery(req.query, 'expense');
    const who = mongoose.isValidObjectId(String(req.query.employeeId ?? '')) ? String(req.query.employeeId) : '';
    const report = await foodLimitReport({ from, to });
    res.json({ from, to, dayLimit: report.dayLimit, ...foodLimitSummary(report, who), truncated: report.truncated });
  } catch (error) {
    res.status(error instanceof QueryError ? error.status : 500).json({ message: error.message });
  }
};

/// The cameramen a food bill names (member ids from GET /expenses/cameramen) → { cameramen } | { error }. A non-food or model-shoot
/// bill names nobody.
const cameramenFor = async (ids, category, workType) => {
  if (category !== 'food' || workType === 'model_shoot') return { cameramen: [] };
  const want = Array.isArray(ids) ? ids : ids ? [ids] : [];
  return pickCameramen(want, want.length ? await listCameramen() : [], category);
};

// @route GET /api/expenses/cameramen — the Marketing team's videographers / photographers, for "Cameraman with the team"
export const getCameramen = async (req, res) => {
  try {
    if (!mayWrite(req.user) && !expenseReadScope(req.user)) return res.status(403).json({ message: 'Not authorized' });
    res.json(await listCameramen());
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const createExpense = async (req, res) => {
  const { employeeId, bookingId, category, amount, date, eventDate, notes, receiptImage, workType, meal, meals } = req.body;

  try {
    if (!mayWrite(req.user)) return res.status(403).json({ message: 'Not authorized to add expenses' });
    // several bills for one meal, each with its photo and amount: the entry's amount is their sum (utils/expenseBills.js)
    const sent = cleanBills(req.body.bills);
    if (sent?.error) return res.status(400).json({ message: sent.error, code: 'bad_bills' });
    const amountNum = amountOk(sent?.total ?? amount);
    if (amountNum == null) return res.status(400).json({ message: 'Enter an amount more than ₹0.' });
    const bill = sent?.first ?? billOf(receiptImage);
    if (bill && !BILL_URL.test(bill)) return res.status(400).json({ message: 'The bill photo did not upload. Attach it again.' });
    if (!bill && isOwnerRole(req.user)) return res.status(400).json({ message: 'Attach the bill photo.' });
    // never in the future; an artist logs the last 7 days, Accounts up to a year back (utils/expenseRules.js)
    const when = date ?? new Date();
    const dateProblem = billDateProblem(when, { owner: isOwnerRole(req.user) });
    if (dateProblem) return res.status(400).json({ message: dateProblem, code: 'bad_date' });
    // one photo, one bill
    if (bill && (await photoUsedElsewhere(sent?.bills.length ? sent.bills.map((b) => b.url) : bill))) return res.status(400).json({ message: SAME_PHOTO, code: 'same_photo' });
    const crew = await cameramenFor(req.body.cameramen, category ?? 'other', workType === 'model_shoot' ? 'model_shoot' : 'bridal');
    if (crew.error) return res.status(400).json({ message: crew.error });
    // is each cameraman on a Marketing shoot that day? Only then does he count as a head before Accounts approves the bill
    crew.cameramen = await markOnShoot(crew.cameramen, mealDayKey(new Date(when)));
    let finalEmployeeId = employeeId;
    if (isOwnerRole(req.user)) {
      finalEmployeeId = req.user.employeeId;
    }
    
    // Create the expense
    const expense = new Expense({
      employeeId: finalEmployeeId,
      bookingId: bookingId || null,
      category: category ?? 'other',
      // for food: one or more of breakfast | lunch | snacks | dinner (the time is `date`); anything else is dropped
      ...mealFields(meals, meal, category ?? 'other'),
      cameramen: crew.cameramen,
      workType: workType === 'model_shoot' ? 'model_shoot' : 'bridal',
      amount: amountNum,
      date: when,
      eventDate: eventDate || null,
      notes: notes ?? '',
      receiptImage: bill,
      bills: sent?.bills ?? [],
    });

    // Only that day's team puts a bill under a work, and each meal is billed once per work (utils/workBillRule.js).
    const rule = await workBillProblem(expense.toObject());
    if (rule) return res.status(400).json({ message: rule.message, code: rule.code });
    const tooMuch = await overLimitProblem(expense, req.user);
    if (tooMuch) return res.status(400).json({ message: tooMuch, code: 'over_limit' });

    pushHistory(expense, historyEntry({ action: 'created', user: req.user }));
    await expense.save();
    // looks like a bill already logged (same artist, day, kind and amount)? Flagged for Accounts, never refused
    const duplicates = await duplicatesOfOne(expense);

    // Is the team over its limit for this meal? (heads × the allowance per head, counting what the
    // team has already logged.) Reported back to the artist and to Accounts.
    const limitCheck = await limitCheckFor(expense);
    const overBy = limitCheck?.status === 'over' ? ` Team limit for ${mealsText(limitCheck.meals) || 'the meal'} exceeded by ₹${limitCheck.over.toLocaleString('en-IN')} (${limitCheck.heads} × ₹${limitCheck.allowancePerHead}).` : '';

    // Notify Accounts + Admins that a new expense/payable was submitted.
    await notifyRoles({
      roles: ['accounts', 'finance_head', 'admin'],
      type: 'expense_recorded',
      title: limitCheck?.status === 'over' ? 'Expense over the food limit' : 'New expense recorded',
      body: `A ${expense.category} expense of ₹${amountNum.toLocaleString('en-IN')} was submitted.${overBy}${duplicates.length ? ' It looks like a bill already logged (same artist, day and amount).' : ''}`,
      link: '/accounts/bills',
      createdBy: req.user?._id ?? null,
      excludeUserId: req.user?._id ?? null,
    });

    const populated = await Expense.findById(expense._id).populate(expensePopulate);
    res.status(201).json({ ...populated.toJSON(), limitCheck, duplicates });
  } catch (error) {
    failSave(res, error);
  }
};

/// Edits an expense. An artist/driver may only change their OWN entry, and
/// only while it is still `pending` — once Accounts has verified or rejected
/// it the record is locked so the audited figure cannot move underneath them.
export const updateExpense = async (req, res) => {
  try {
    const expense = await Expense.findById(req.params.id);
    if (!expense) {
      return res.status(404).json({ message: 'Expense not found' });
    }

    if (!mayWrite(req.user)) return res.status(403).json({ message: 'Not authorized to edit this expense' });
    const owner = isOwnerRole(req.user);
    const before = expense.toObject(); // for the history and the approved-bill rule

    if (owner) {
      if (String(expense.employeeId) !== String(req.user.employeeId)) {
        return res
          .status(403)
          .json({ message: 'Not authorized to edit this expense' });
      }
      if (expense.status !== 'pending') {
        return res.status(400).json({
          message:
            `This expense has already been ${expense.status} by Accounts and can no longer be edited.`,
        });
      }
    }

    const { bookingId, category, date, eventDate, notes, workType, meal, meals } = req.body;
    let { amount, receiptImage } = req.body;
    // Several bills for one meal (utils/expenseBills.js): the amount and the first photo follow from them, never from the request.
    const sent = cleanBills(req.body.bills);
    if (sent?.error) return res.status(400).json({ message: sent.error, code: 'bad_bills' });
    const had = billsOf(before);
    if (!sent && had.length) {
      const old = oldAppProblem({ before, amount, receiptImage });
      if (old) return res.status(400).json({ message: old, code: 'several_bills' });
      amount = undefined;
      receiptImage = undefined;
    } else if (sent && sameBills(sent.bills, had)) {
      // untouched (an approved amount below their sum stays as approved); one bill sent as a list is the old amount + photo
      if (had.length) amount = receiptImage = undefined;
      else if (sent.first) [amount, receiptImage] = [sent.total, sent.first];
    } else if (sent) {
      if (!sent.first && amount === undefined) return res.status(400).json({ message: 'Enter an amount more than ₹0.' });
      if (sent.first) [amount, receiptImage] = [sent.total, sent.first];
      const added = sent.bills.map((b) => b.url).filter((u) => !photosOf(before).includes(u));
      if (await photoUsedElsewhere(added, expense._id)) return res.status(400).json({ message: SAME_PHOTO, code: 'same_photo' });
      expense.bills = sent.bills;
      // new bills = a new amount: what an approval had cut from the old ones no longer applies
      expense.loggedAmount = null;
      expense.approvalNote = '';
    }
    if (eventDate !== undefined) expense.eventDate = eventDate || null;
    if (workType !== undefined) {
      expense.workType = workType === 'model_shoot' ? 'model_shoot' : 'bridal';
    }
    if (bookingId !== undefined) expense.bookingId = bookingId || null;
    if (category !== undefined) expense.category = category;
    // A meal only means something on a food expense: keep it in step with the category.
    if (meal !== undefined || meals !== undefined || category !== undefined) {
      const sent = meals !== undefined || meal !== undefined;
      Object.assign(expense, mealFields(sent ? meals : mealsOf(expense), sent ? meal : '', expense.category));
    }
    if (amount !== undefined) {
      const n = amountOk(amount);
      if (n == null) return res.status(400).json({ message: 'Enter an amount more than ₹0.' });
      expense.amount = n;
      // An approval that reduced the amount keeps the logged one beside it. Editing the amount up to
      // (or past) what was logged means it is no longer "reduced": drop the kept original and the note.
      if (expense.loggedAmount != null && expense.amount >= expense.loggedAmount) {
        expense.loggedAmount = null;
        expense.approvalNote = '';
      }
    }
    if (date !== undefined) {
      // a new date: never in the future; an artist only within the last 7 days (utils/expenseRules.js)
      const moved = new Date(date ?? '').getTime() !== new Date(before.date).getTime();
      if (moved) {
        const dateProblem = billDateProblem(date, { owner });
        if (dateProblem) return res.status(400).json({ message: dateProblem, code: 'bad_date' });
      }
      expense.date = date;
    }
    if (notes !== undefined) expense.notes = notes ?? '';
    if (receiptImage !== undefined) {
      const bill = billOf(receiptImage);
      if (bill && !BILL_URL.test(bill)) return res.status(400).json({ message: 'The bill photo did not upload. Attach it again.' });
      if (bill && bill !== billOf(before.receiptImage) && (await photoUsedElsewhere(bill, expense._id))) {
        return res.status(400).json({ message: SAME_PHOTO, code: 'same_photo' });
      }
      expense.receiptImage = bill;
    }
    // an artist's bill always carries its photo (an older one under ₹100 without it gets one when she edits it)
    if (owner && !billOf(expense.receiptImage)) return res.status(400).json({ message: 'Attach the bill photo.' });
    // the cameramen: as sent; kept as they were when not sent, and dropped when the bill stops being bridal food
    const sentCrew = req.body.cameramen !== undefined;
    const crew = await cameramenFor(sentCrew ? req.body.cameramen : cameramenOf(expense).map((c) => String(c.memberId)), expense.category, expense.workType);
    if (crew.error) {
      if (sentCrew) return res.status(400).json({ message: crew.error });
      crew.cameramen = expense.category === 'food' && expense.workType !== 'model_shoot' ? cameramenOf(expense) : []; // one has left the team: keep what was logged
    }
    // on a Marketing shoot on the bill's day? (worked out again: the day or the cameramen may have changed)
    expense.cameramen = await markOnShoot(crew.cameramen, mealDayKey(expense.date));

    // Moved to another work, day, meal or artist? The same rule as a new bill (utils/workBillRule.js) — an edit of the notes or the
    // photo alone is never refused.
    if (['bookingId', 'date', 'meals', 'meal', 'category', 'workType', 'employeeId'].some((f) => expense.isModified(f))) {
      const rule = await workBillProblem(expense.toObject(), { excludeId: expense._id });
      if (rule) return res.status(400).json({ message: rule.message, code: rule.code });
    }

    // What changed — kept in the bill's history. An APPROVED bill's money fields change only by those who approve, with a reason.
    const changes = changesBetween(before, expense.toObject());
    const decided = decidedEditProblem({ status: before.status, changed: changes.map((c) => c.field), role: req.user?.role, reason: req.body.reason });
    if (decided) return res.status(decided.status).json({ message: decided.message, code: 'approved_bill' });
    // what she spent, or the meal it was for, changed: still within the team's limit? (An edit of the notes alone is never refused.)
    if (changes.some((c) => ['bills', 'amount', 'date', 'category', 'workType', 'bookingId', 'meals', 'cameramen'].includes(c.field))) {
      const tooMuch = await overLimitProblem(expense, req.user);
      if (tooMuch) return res.status(400).json({ message: tooMuch, code: 'over_limit' });
    }
    if (changes.length) pushHistory(expense, historyEntry({ action: 'edited', user: req.user, changes, note: req.body.reason }));

    await expense.save();
    // Keep a posted (popup-verified) expense's voucher in step with edits.
    await safePost(() => postDoc('Expense', expense.toObject(), req.user?._id || null));

    const populated = await Expense.findById(expense._id).populate(
      expensePopulate
    );
    // After an edit, is the team (still) over its limit for this meal?
    res.json({ ...populated.toJSON(), limitCheck: await limitCheckFor(expense), duplicates: await duplicatesOfOne(expense) });
  } catch (error) {
    failSave(res, error);
  }
};

export const verifyExpense = async (req, res) => {
  try {
    // admin, accounts and finance_head approve — never a manager (the app agrees: it shows Approve only to them)
    if (!APPROVER_ROLES.has(req.user?.role)) {
      return res.status(403).json({ message: 'Not authorized to verify expenses' });
    }

    const expense = await Expense.findById(req.params.id);
    if (!expense) {
      return res.status(404).json({ message: 'Expense not found' });
    }

    const { status, verifiedBy, verifiedAt } = req.body;
    if (!['verified', 'rejected'].includes(status)) {
      return res.status(400).json({ message: 'Invalid status' });
    }
    // Nobody approves (or rejects) their own bill.
    if (req.user?.employeeId && String(expense.employeeId) === String(req.user.employeeId)) {
      return res.status(403).json({ message: "You can't approve or reject your own expense." });
    }
    // the amount the approver saw: refused if the artist changed the bill since (utils/expenseRules.js)
    const stale = staleApprovalProblem({ expected: req.body.expectedAmount, current: expense.amount });
    if (stale) return res.status(409).json({ message: stale, code: 'changed' });
    const before = expense.toObject();

    // The amount that counts. Approving may set a SMALLER approved amount (the logged one is kept
    // beside it); only that is posted and taken out of the account. Rejecting pays nothing, so the
    // expense goes back to what was logged.
    const plan = status === 'verified'
      ? planApproval(expense, { approvedAmount: req.body.approvedAmount, note: req.body.approvalNote })
      : planRejection(expense);
    if (plan.error) return res.status(400).json({ message: plan.error });

    expense.status = status;
    // who decided = the signed-in user, never what the request says
    expense.verifiedBy = req.user?._id ?? verifiedBy;
    expense.verifiedAt = verifiedAt ? new Date(verifiedAt) : new Date();
    expense.amount = plan.amount;
    expense.loggedAmount = plan.loggedAmount;
    expense.approvalNote = plan.approvalNote;

    // How it was paid back (approval popup). Only expenses verified with an
    // account post to the ledger.
    if (status === 'verified') {
      const err = await applyMoneyAccount(expense, req.body, {
        modeField: 'paymentMode',
        modes: ['cash', 'upi', 'bank_transfer', 'other'],
      });
      if (err) return res.status(400).json({ message: err });
    }

    const changes = changesBetween(before, expense.toObject()).filter((c) => c.field === 'amount');
    pushHistory(expense, historyEntry({ action: status, user: req.user, changes, note: expense.approvalNote }));
    await expense.save();
    await safePost(() => postDoc('Expense', expense.toObject(), req.user?._id || null));

    const populated = await Expense.findById(expense._id).populate(expensePopulate);
    res.json(populated);
  } catch (error) {
    failSave(res, error);
  }
};

export const deleteExpense = async (req, res) => {
  try {
    const expense = await Expense.findById(req.params.id);
    if (!expense) {
      return res.status(404).json({ message: 'Expense not found' });
    }

    if (!mayWrite(req.user)) return res.status(403).json({ message: 'Not authorized to delete this expense' });
    if (isOwnerRole(req.user) && String(expense.employeeId) !== String(req.user.employeeId)) {
      return res.status(403).json({ message: 'Not authorized to delete this expense' });
    }
    // An artist deletes only what Accounts has not decided yet: deleting an approved bill would take its payment out of the books.
    if (isOwnerRole(req.user) && expense.status !== 'pending') {
      return res.status(400).json({ message: `This expense has already been ${expense.status} by Accounts and can no longer be deleted.` });
    }

    // Restriction removed as per user request: Admin/Accounts need to be able to delete entries.
    /*
    if (expense.status === 'verified') {
      return res.status(400).json({ message: 'Cannot delete a verified expense' });
    }
    */

    await expense.deleteOne();
    await safePost(() => unpostDoc('Expense', expense._id));
    res.json({ message: 'Expense removed' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};
