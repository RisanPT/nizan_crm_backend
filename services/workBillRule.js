// Loads what utils/workBillRule.js needs to judge a bill before it is saved: the work's team that day, and the other food bills placed
// under the same work that day (the same placement Accounts sees — services/mealAllocation.js computeAllocations).
import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import Employee from '../models/Employee.js';
import Expense from '../models/Expense.js';
import { computeAllocations } from './mealAllocation.js';
import { artistsOf } from '../utils/workArtists.js';
import { mealsOf, mealDayKey } from '../utils/mealAllocation.js';
import { istStart, istEnd } from '../utils/istDate.js';
import { mealOnceRule, teamRule, workTeamIds } from '../utils/workBillRule.js';

// what dayTeamOf needs (the days and staff of each package) and what the message names
const WORK_FIELDS = 'bookingNumber customerName service status selectedDates serviceStart serviceEnd bookingDate assignedStaff bookingItems.selectedDates bookingItems.service bookingItems.packageName bookingItems.assignedStaff';
const idOf = (v) => String(v?._id ?? v ?? '');

/**
 * Is [bill] allowed under its work? (Before saving it; on an edit, pass the bill's own id as excludeId.)
 * @param {object} bill { _id?, employeeId, bookingId, category, workType, meals | meal, date, amount }
 * @returns {Promise<null | { code: 'not_on_team' | 'meal_billed', message }>}
 */
export const workBillProblem = async (bill, { excludeId = null } = {}) => {
  const employeeId = idOf(bill?.employeeId);
  if (!mongoose.isValidObjectId(employeeId) || !bill?.date) return null;
  const pinned = bill.bookingId ? idOf(bill.bookingId) : '';

  // 1. only that day's team puts a bill under the work
  if (pinned && mongoose.isValidObjectId(pinned)) {
    const booking = await Booking.findById(pinned).select(WORK_FIELDS).lean();
    if (booking) {
      const emp = await Employee.findById(employeeId).select('name').lean();
      const problem = teamRule({ booking, employeeId, at: bill.date, employeeName: emp?.name });
      if (problem) return problem;
    }
  }

  // 2. each meal once per work per day — under the work it was picked for, else the one its time places it under
  const meals = mealsOf(bill);
  if (bill.category !== 'food' || meals.length === 0) return null;
  // a model shoot has no work and no team: each meal once a day for HER (audit 2026-12-24 — model-shoot food no longer skips the rules)
  if (bill.workType === 'model_shoot') return modelShootMealProblem(bill, meals, { excludeId, employeeId });
  const probe = { ...bill, _id: bill._id ?? new mongoose.Types.ObjectId(), employeeId, bookingId: pinned || null, meals };
  const workId = (await computeAllocations([probe])).byExpense.get(String(probe._id))?.shares?.[0]?.bookingId;
  if (!workId || !mongoose.isValidObjectId(String(workId))) return null;
  const booking = await Booking.findById(workId).select(WORK_FIELDS).lean();
  if (!booking) return null;
  const day = mealDayKey(bill.date);
  const team = [...new Set([...artistsOf(booking).map((a) => a.employeeId), ...workTeamIds(booking, day)])];
  const skip = [excludeId, bill._id].filter((x) => x && mongoose.isValidObjectId(String(x))).map(String);
  const candidates = (
    await Expense.find({
      category: 'food',
      workType: { $ne: 'model_shoot' },
      status: { $ne: 'rejected' },
      ...(skip.length ? { _id: { $nin: skip } } : {}),
      date: { $gte: istStart(day), $lte: istEnd(day) },
      $or: [{ bookingId: workId }, { bookingId: null, employeeId: { $in: team } }],
    })
      .select('employeeId bookingId category meal meals amount date workType status')
      .lean()
  ).filter((c) => mealsOf(c).length > 0);
  if (!candidates.length) return null;
  const { byExpense } = await computeAllocations(candidates);
  const under = candidates.filter((c) => (byExpense.get(String(c._id))?.shares ?? []).some((s) => String(s.bookingId) === String(workId)));
  if (!under.length) return null;
  const names = new Map((await Employee.find({ _id: { $in: [...new Set(under.map((c) => idOf(c.employeeId)))] } }).select('name').lean()).map((e) => [String(e._id), e.name]));
  return mealOnceRule({
    meals,
    booking,
    day,
    others: under.map((c) => ({ meals: mealsOf(c), amount: c.amount, name: names.get(idOf(c.employeeId)) ?? '' })),
  });
};

/** A model-shoot food bill: one bill per meal per person per day (her own model-shoot food bills that day; rejected ones don't count). */
const modelShootMealProblem = async (bill, meals, { excludeId, employeeId }) => {
  const day = mealDayKey(bill.date);
  const skip = [excludeId, bill._id].filter((x) => x && mongoose.isValidObjectId(String(x))).map(String);
  const others = (
    await Expense.find({
      employeeId,
      category: 'food',
      workType: 'model_shoot',
      status: { $ne: 'rejected' },
      ...(skip.length ? { _id: { $nin: skip } } : {}),
      date: { $gte: istStart(day), $lte: istEnd(day) },
    })
      .select('meal meals amount')
      .lean()
  ).filter((c) => mealsOf(c).length > 0);
  if (!others.length) return null;
  const problem = mealOnceRule({ meals, booking: null, day, others: others.map((c) => ({ meals: mealsOf(c), amount: c.amount, name: '' })) });
  return problem ? { ...problem, message: problem.message.replace('for this work', 'on your model shoot') } : null;
};
