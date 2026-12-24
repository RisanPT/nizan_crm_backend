import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import Expense from '../models/Expense.js';
import FoodAllowance from '../models/FoodAllowance.js';
import { poolPerHead } from '../utils/foodAllowance.js';
import { canonicalMeals, mealsOf, mealDayKey } from '../utils/mealAllocation.js';
import { workTeamIds } from '../utils/workBillRule.js';
import { istDayKey, istStart, istEnd } from '../utils/istDate.js';
import { computeAllocations } from './mealAllocation.js';
import { ARTIST_WORK_FIELDS } from './artistDay.js';
import { cameramanKey, countedCameramenOf } from '../utils/cameramen.js';

// The TEAM'S limit on the meal(s) of one work, and what the team has already logged against it.
//   limit        = heads × the food allowance per head (utils/foodAllowance.js), heads = everyone
//                  assigned to the work (lead + assistants)
//   alreadySpent = every counted (not rejected) food expense for that meal that is placed under
//                  the work — by anyone on the team — using the same placement rules as Accounts
//                  sees (utils/mealAllocation.js), so the artist and Accounts always agree.
// An expense being EDITED is left out (excludeExpenseId), so changing its amount is judged fresh.
//
// ONE ENTRY MAY COVER SEVERAL MEALS (breakfast + lunch + dinner on one bill). Meals paid together are
// one POOL (utils/foodAllowance.js mealPools): the entry being checked brings its meals, and any
// other entry touching one of them brings its own too. The pool's allowance per head is the SUM of
// its meals' allowances, and what counts against it is everything the team logged for those meals.
// For one meal on its own the pool is just that meal — the old meal-by-meal check.
//
// CAMERAMEN (the user, 2026-12-24): a cameraman who ate with the team is named on the bill (utils/cameramen.js) and is a head too:
// heads = the artists + every cameraman named on the team's bills for the pool's meals there (and on the bill being checked: `cameramen`
// on the pair, as keys). Only the cameramen that COUNT (a shoot that day lists him, or the bill is approved — countedCameramenOf).
//
// ONE DAY AT A TIME (audit 2026-12-24): the limit is for the meal on ONE day of the work — the bill's day (`dayKey` on the pair, the meal's
// IST day). Heads = that day's team (utils/workBillRule.js workTeamIds: the packages of that day, else everyone on the work), and only
// the bills of that day count. Before, a multi-day booking counted everyone on it and every day's bills together.

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const keyOf = (workId, meals, dayKey = '') => `${workId}|${canonicalMeals(meals).join('+')}${dayKey ? `|${dayKey}` : ''}`;
// what the day's team needs (the days and staff of each package), on top of the artist-day fields
const WORK_FIELDS = `${ARTIST_WORK_FIELDS} selectedDates bookingDate bookingItems.selectedDates bookingItems.service bookingItems.packageName`;

/**
 * @param {Array<{ workId, meal?, meals?, dayKey?, cameramen? }>} pairs   the meal(s) to check on each work, on the bill's day
 *        (dayKey 'YYYY-MM-DD'; missing = the work's first day)
 * @param {object} [o]  { excludeExpenseId }
 * @returns {Promise<Map<string, { workId, meal, meals, heads, dayKey, allowancePerHead: number|null, alreadySpent: number }>>}
 *   keyed by teamMealKey(workId, meals, dayKey) of the REQUESTED meals and day; `meals` is the whole pool (it can be wider
 *   than the request when other entries tie more meals in); a work that does not exist is simply absent
 */
export const teamMealStates = async (pairs, { excludeExpenseId = null } = {}) => {
  const wanted = new Map(); // key → { workId, meals, dayKey, cameramen }
  for (const p of pairs) {
    const meals = canonicalMeals(p?.meals ?? (p?.meal ? [p.meal] : []));
    if (p?.workId && meals.length > 0 && mongoose.isValidObjectId(String(p.workId))) {
      const dayKey = DAY.test(String(p.dayKey ?? '')) ? String(p.dayKey) : '';
      const k = keyOf(String(p.workId), meals, dayKey);
      const crew = new Set([...(wanted.get(k)?.cameramen ?? []), ...(Array.isArray(p.cameramen) ? p.cameramen.map(String).filter(Boolean) : [])]);
      wanted.set(k, { workId: String(p.workId), meals, dayKey, cameramen: crew });
    }
  }
  const out = new Map();
  if (wanted.size === 0) return out;

  const workIds = [...new Set([...wanted.values()].map((w) => w.workId))];
  const [works, rules] = await Promise.all([
    Booking.find({ _id: { $in: workIds } }).select(WORK_FIELDS).lean(),
    FoodAllowance.find({ active: true }).lean(),
  ]);
  const byId = new Map(works.map((b) => [String(b._id), b]));
  // each request's day (the work's first day when none was sent) and that day's team
  for (const w of wanted.values()) {
    const b = byId.get(w.workId);
    if (!b) continue;
    w.day = w.dayKey || (b.serviceStart ? istDayKey(b.serviceStart) : '');
    w.headIds = w.day ? workTeamIds(b, w.day).map(String) : [];
  }
  const live = [...wanted.values()].filter((w) => byId.has(w.workId) && w.day);
  if (live.length === 0) return out;

  // everything the team has logged those days: tied to the work, or the team's own food that day. (Every meal, not just the requested
  // ones — an entry covering several meals can tie the requested meal to others.)
  const headIds = [...new Set(live.flatMap((w) => w.headIds))];
  const days = [...new Set(live.map((w) => w.day))].sort();
  const candidates = (
    await Expense.find({
      category: 'food',
      workType: 'bridal',
      status: { $ne: 'rejected' },
      ...(excludeExpenseId && mongoose.isValidObjectId(String(excludeExpenseId)) ? { _id: { $ne: excludeExpenseId } } : {}),
      date: { $gte: istStart(days[0]), $lte: istEnd(days[days.length - 1]) },
      $or: [{ bookingId: { $in: workIds.filter((id) => byId.has(id)) } }, { bookingId: null, employeeId: { $in: headIds } }],
    })
      .select('employeeId bookingId category meal meals amount date workType status cameramen')
      .lean()
  ).filter((c) => mealsOf(c).length > 0);
  const { byExpense } = await computeAllocations(candidates);

  // per work: what each entry placed there cost, on which day, and which meals it covers
  const placed = new Map(); // workId → [{ day, meals, paise, crew }]
  for (const c of candidates) {
    const meals = mealsOf(c);
    const crew = countedCameramenOf(c).map(cameramanKey);
    const day = mealDayKey(c.date);
    for (const s of byExpense.get(String(c._id))?.shares ?? []) {
      if (!placed.has(s.bookingId)) placed.set(s.bookingId, []);
      placed.get(s.bookingId).push({ day, meals: [...meals], paise: Math.round((Number(s.amount) || 0) * 100), crew });
    }
  }

  for (const [k, w] of wanted) {
    const b = byId.get(w.workId);
    if (!b || !w.day) continue;
    // grow the pool: any entry of that day touching a meal in it brings its other meals in
    const entries = (placed.get(w.workId) ?? []).filter((e) => e.day === w.day);
    const pool = new Set(w.meals);
    for (let changed = true; changed; ) {
      changed = false;
      for (const e of entries) {
        if (e.meals.some((m) => pool.has(m)) && e.meals.some((m) => !pool.has(m))) {
          e.meals.forEach((m) => pool.add(m));
          changed = true;
        }
      }
    }
    const meals = canonicalMeals([...pool]);
    const inPool = entries.filter((e) => e.meals.some((m) => pool.has(m)));
    const spent = inPool.reduce((sum, e) => sum + e.paise, 0);
    // the cameramen who ate with the team for these meals: on this bill, or on the team's other bills for them
    const crew = new Set([...w.cameramen, ...inPool.flatMap((e) => e.crew)]);
    for (const id of w.headIds) crew.delete(String(id)); // never one person twice
    // the early-breakfast rate goes by the start time — only known for the day the work starts
    const serviceStart = b.serviceStart && istDayKey(b.serviceStart) === w.day ? b.serviceStart : null;
    const perHead = poolPerHead(rules, meals, w.day, { serviceStart });
    out.set(k, {
      workId: w.workId,
      meal: meals.length === 1 ? meals[0] : '',
      meals,
      heads: w.headIds.length + crew.size,
      cameramen: crew.size,
      dayKey: w.day,
      allowancePerHead: perHead,
      alreadySpent: spent / 100,
    });
  }
  return out;
};

export const teamMealKey = keyOf;
