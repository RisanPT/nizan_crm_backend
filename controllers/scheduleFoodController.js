// THE ARTIST FOOD SCREEN (Accounts): food by schedule for a date range, its rules, and the requests outside the rules.
// services/scheduleFood.js does the work; utils/scheduleFood.js holds the rules. Who may open it is Work Profit's rule: Accounts, the
// Finance Head, admins and anyone given the Accounts dashboard permission; leadership reads only. Changing rules / requests: not leadership.
import mongoose from 'mongoose';
import Employee from '../models/Employee.js';
import FoodRequest from '../models/FoodRequest.js';
import FoodScheduleRules from '../models/FoodScheduleRules.js';
import FoodAllowance from '../models/FoodAllowance.js';
import FoodAmountChange from '../models/FoodAmountChange.js';
import { MAX_RANGE_DAYS, daysBetween, loadFoodRules, requestJson, scheduleFood } from '../services/scheduleFood.js';
import { changeKey, mealRate, SCHEDULE_MEALS, SCHEDULE_MEAL_LABELS, validateFoodRules } from '../utils/scheduleFood.js';
import { addDays, parseDayParam } from '../utils/istDate.js';
import { LEADERSHIP_ROLES } from '../utils/leadership.js';

const ACCOUNTS_ROLES = new Set(['accounts', 'finance_head', 'admin']);
const LEADERS = new Set(LEADERSHIP_ROLES);
const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const roleOf = (req) => String(req.user?.role ?? '').trim().toLowerCase();
const hasPayables = (req) => {
  const perms = Array.isArray(req.user?.permissions) ? req.user.permissions : [];
  return perms.includes('payables.dashboard') || perms.includes('payables');
};
const mayUse = (req) => {
  if (!ACCOUNTS_ROLES.has(roleOf(req)) && !LEADERS.has(roleOf(req)) && !hasPayables(req)) throw bad('Only Accounts or an admin can see the artist food.', 403);
};
const mayWrite = (req) => {
  if (LEADERS.has(roleOf(req)) || (!ACCOUNTS_ROLES.has(roleOf(req)) && !hasPayables(req))) throw bad('Only Accounts or an admin can change the artist food.', 403);
};
const fail = (res, e) => {
  const status = e.status ?? (e.name === 'ValidationError' || e.name === 'CastError' ? 400 : 500);
  res.status(status).json({ message: status >= 500 ? 'Could not load the artist food. Try again.' : e.message });
};
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const dayOf = (v, what) => {
  const s = String(v ?? '').trim();
  if (!DAY.test(s) || !parseDayParam(s)) throw bad(`${what} must be a day (YYYY-MM-DD).`);
  return s;
};

/** GET /api/schedule-food?from=&to= — everything for the screen. */
export const getScheduleFood = async (req, res) => {
  try {
    mayUse(req);
    const from = dayOf(req.query.from, 'from');
    const to = dayOf(req.query.to, 'to');
    if (to < from) throw bad('"to" must not be before "from".');
    if (daysBetween(from, to).length > MAX_RANGE_DAYS || addDays(from, MAX_RANGE_DAYS) <= to) throw bad(`Pick ${MAX_RANGE_DAYS} days or fewer.`);
    res.json(await scheduleFood(from, to));
  } catch (e) {
    fail(res, e);
  }
};

/** GET /api/schedule-food/rules */
export const getFoodRules = async (req, res) => {
  try {
    mayUse(req);
    const saved = await FoodScheduleRules.findOne({ key: 'default' }).lean();
    res.json({ rules: await loadFoodRules(), updatedByName: saved?.updatedByName || '', updatedAt: saved?.updatedAt || null });
  } catch (e) {
    fail(res, e);
  }
};

/** PUT /api/schedule-food/rules — any of the times and the travel minutes. */
export const updateFoodRules = async (req, res) => {
  try {
    mayWrite(req);
    const current = await loadFoodRules();
    const checked = validateFoodRules({ ...current, ...(req.body ?? {}) });
    if (!checked.ok) throw bad(checked.message);
    const saved = await FoodScheduleRules.findOneAndUpdate(
      { key: 'default' },
      { $set: { ...checked.rules, updatedBy: req.user?._id ?? null, updatedByName: req.user?.name ?? '' } },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    ).lean();
    res.json({ rules: checked.rules, updatedByName: saved.updatedByName || '', updatedAt: saved.updatedAt });
  } catch (e) {
    fail(res, e);
  }
};

/**
 * PUT /api/schedule-food/amount { bookingId, day, meal, personKeys: [..], amount, reason } — another amount for the meal of one person (or
 * several) on one work. amount null, or the rules' own amount, = back to the rules. A meal the rules do not give there is a request.
 */
export const changeFoodAmount = async (req, res) => {
  try {
    mayWrite(req);
    const b = req.body ?? {};
    if (!mongoose.isValidObjectId(b.bookingId)) throw bad('That work is not valid.');
    const bookingId = String(b.bookingId);
    const day = dayOf(b.day, 'The day');
    const meal = String(b.meal ?? '').trim();
    if (!SCHEDULE_MEALS.includes(meal)) throw bad('Pick the meal.');
    const keys = [...new Set((Array.isArray(b.personKeys) ? b.personKeys : []).map((k) => String(k ?? '').trim()).filter(Boolean))];
    if (!keys.length || keys.length > 30) throw bad('Pick the person.');
    const toRules = b.amount === null;
    const amount = toRules ? null : Math.round(typeof b.amount === 'number' ? b.amount : Number.NaN);
    if (!toRules && !(amount >= 0 && amount <= 100000)) throw bad('The amount must be ₹0 to ₹1,00,000.');
    const reason = String(b.reason ?? '').trim();
    if (!toRules && !reason) throw bad('Say why (the reason).');
    if (reason.length > 300) throw bad('The reason can have 300 letters at most.');

    // what the rules give on that work today, read again: the team or the time may have changed since the screen was loaded
    const { jobs } = await scheduleFood(day, day);
    const rows = keys.map((personKey) => {
      const job = jobs.find((j) => j.bookingId === bookingId && j.personKey === personKey);
      const given = !!job && meal in job.ruleAmounts;
      if (!toRules && !given) throw bad(`${SCHEDULE_MEAL_LABELS[meal]} is not given to ${job?.person || 'that person'} on this work now. Load the page again.`, 409);
      const ruleAmount = given ? job.ruleAmounts[meal] : null;
      const before = job?.changed[meal]?.amount ?? null;
      const next = amount === ruleAmount ? null : amount;
      return { personKey, person: job?.person ?? '', ruleAmount, next, same: next === before && !job?.unusedChanges.includes(meal) };
    });
    const change = rows.filter((r) => !r.same);
    if (!change.length) throw bad(toRules || rows.every((r) => r.next === null) ? 'That is already the amount of the rules.' : 'That is already the amount.');
    const at = new Date();
    const byName = req.user?.name ?? '';
    await FoodAmountChange.bulkWrite(
      change.map((r) => {
        const value = { amount: r.next, ruleAmount: r.ruleAmount, reason };
        const _id = changeKey({ bookingId, day, personKey: r.personKey, meal });
        return {
          updateOne: {
            filter: { _id },
            update: {
              $set: { bookingId, day, personKey: r.personKey, meal, ...(r.person ? { person: r.person } : {}), ...value, updatedBy: req.user?._id ?? null, updatedByName: byName },
              $push: { history: { $each: [{ ...value, byName, at }], $slice: -20 } },
            },
            upsert: !toRules,
          },
        };
      }),
    );
    res.json({ ok: true, changed: change.length });
  } catch (e) {
    fail(res, e.code === 11000 ? bad('Somebody changed it at the same moment. Try again.', 409) : e);
  }
};

const MEALS = ['breakfast', 'lunch', 'snacks', 'dinner', 'other'];

/** POST /api/schedule-food/requests { employeeId?, person?, day, meal, reason, amount? } — amount defaults to the meal's rate. */
export const createFoodRequest = async (req, res) => {
  try {
    mayWrite(req);
    const b = req.body ?? {};
    const day = dayOf(b.day, 'The day');
    const meal = String(b.meal ?? '').trim();
    if (!MEALS.includes(meal)) throw bad('Pick the meal.');
    const reason = String(b.reason ?? '').trim();
    if (!reason) throw bad('Say why (the reason).');
    let person = String(b.person ?? '').trim();
    let employeeId = null;
    if (b.employeeId) {
      if (!mongoose.isValidObjectId(b.employeeId)) throw bad('That person is not valid.');
      const emp = await Employee.findById(b.employeeId).select('name').lean();
      if (!emp) throw bad('That person was not found.', 404);
      employeeId = emp._id;
      person = emp.name;
    }
    if (!person) throw bad('Pick the person.');
    let amount = b.amount === undefined || b.amount === null || b.amount === '' ? null : Number(b.amount);
    if (amount === null) {
      amount = meal === 'other' ? null : mealRate(await FoodAllowance.find({}).lean(), meal, day);
      if (amount === null) throw bad('Type the amount (no rate is set for that meal).');
    }
    if (!Number.isFinite(amount) || amount < 0 || amount > 100000) throw bad('The amount must be ₹0 to ₹1,00,000.');
    const doc = await FoodRequest.create({
      employeeId,
      person,
      day,
      meal,
      reason,
      amount: Math.round(amount),
      createdBy: req.user?._id ?? null,
      createdByName: req.user?.name ?? '',
    });
    res.status(201).json(requestJson(doc.toObject()));
  } catch (e) {
    fail(res, e);
  }
};

/** PUT /api/schedule-food/requests/:id { status?: pending|approved|rejected, note?, amount?, reason? } */
export const updateFoodRequest = async (req, res) => {
  try {
    mayWrite(req);
    if (!mongoose.isValidObjectId(req.params.id)) throw bad('That request is not valid.');
    const doc = await FoodRequest.findById(req.params.id);
    if (!doc) throw bad('That request was not found.', 404);
    const b = req.body ?? {};
    if (b.amount !== undefined) {
      const a = Number(b.amount);
      if (!Number.isFinite(a) || a < 0 || a > 100000) throw bad('The amount must be ₹0 to ₹1,00,000.');
      doc.amount = Math.round(a);
    }
    if (b.reason !== undefined) {
      const r = String(b.reason ?? '').trim();
      if (!r) throw bad('Say why (the reason).');
      doc.reason = r;
    }
    if (b.status !== undefined) {
      if (!['pending', 'approved', 'rejected'].includes(b.status)) throw bad('Approve, reject or set back to waiting.');
      doc.status = b.status;
      doc.decisionNote = String(b.note ?? '').trim().slice(0, 300);
      const decided = b.status !== 'pending';
      doc.decidedBy = decided ? req.user?._id ?? null : null;
      doc.decidedByName = decided ? req.user?.name ?? '' : '';
      doc.decidedAt = decided ? new Date() : null;
    }
    await doc.save();
    res.json(requestJson(doc.toObject()));
  } catch (e) {
    fail(res, e);
  }
};

/** DELETE /api/schedule-food/requests/:id — only a request still waiting. */
export const deleteFoodRequest = async (req, res) => {
  try {
    mayWrite(req);
    if (!mongoose.isValidObjectId(req.params.id)) throw bad('That request is not valid.');
    const doc = await FoodRequest.findById(req.params.id);
    if (!doc) throw bad('That request was not found.', 404);
    if (doc.status !== 'pending') throw bad('Only a request still waiting can be deleted. Set it back to waiting first.', 409);
    await doc.deleteOne();
    res.json({ ok: true });
  } catch (e) {
    fail(res, e);
  }
};
