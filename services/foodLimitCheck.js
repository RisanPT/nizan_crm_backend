// FOOD LIMIT CHECKS — the database side of utils/foodLimits.js: every food bill in a date range, placed under the work it
// was eaten for (services/mealAllocation.js), the CRM's team on that work that day, and the allowance rules.
//
// The checks always look at EVERYONE's food in the range — a team's total needs every member's bills — and are narrowed to
// one artist only afterwards (utils/foodLimits.js foodLimitSummary). Rejected bills are not checked. Model-shoot food IS checked
// (audit 2026-12-24): it is under no work, so it counts in the artist's own full-day limit.
// A cameraman who COUNTS on a counted bill (a shoot that day lists him, or the bill is approved — utils/cameramen.js countedCameramenOf)
// ate with the team: he joins that work-day's people — a head for the
// meal and the team-day limits, with his own full-day share — and the bill stays the work's.
import Booking from '../models/Booking.js';
import Expense from '../models/Expense.js';
import FoodAllowance from '../models/FoodAllowance.js';
import { computeAllocations } from './mealAllocation.js';
import { dayTeamOf } from '../utils/galleryWorks.js';
import { teamOfBooking } from '../utils/workReview.js';
import { mealsOf, mealDayKey } from '../utils/mealAllocation.js';
import { istDayKey, istStart, istEnd } from '../utils/istDate.js';
import { dayLimitPerHead, foodLimitChecks } from '../utils/foodLimits.js';
import { countedCameramenOf, cameramanPeople } from '../utils/cameramen.js';

/** At most this many food bills are checked in one go (newest first); the result says when more were left out. */
export const FOOD_CHECK_CAP = 3000;

const WORK_FIELDS =
  'bookingNumber customerName serviceStart bookingDate selectedDates service assignedStaff bookingItems.selectedDates bookingItems.service bookingItems.packageName bookingItems.assignedStaff';
const idOf = (v) => (v ? String(v._id ?? v) : '');

/**
 * @param {object} [o]  { from, to } — IST days 'YYYY-MM-DD' (either may be empty)
 * @returns {Promise<{ entries: Map, personDays, teamDays, workDays, dayLimit, truncated }>}
 *   entries  every food bill in the range → its check (utils/foodLimits.js), or { status: 'not_checked', reason } for a
 *            rejected bill
 */
export const foodLimitReport = async ({ from = '', to = '' } = {}) => {
  const filter = { category: 'food' };
  if (from || to) filter.date = { ...(from ? { $gte: istStart(from) } : {}), ...(to ? { $lte: istEnd(to) } : {}) };
  const [count, expenses, rules] = await Promise.all([
    Expense.countDocuments(filter),
    Expense.find(filter)
      .select('employeeId bookingId category meal meals amount date workType status cameramen')
      .populate('employeeId', 'name')
      .sort({ date: -1 })
      .limit(FOOD_CHECK_CAP)
      .lean(),
    FoodAllowance.find({ active: true }).lean(),
  ]);
  const checked = expenses.filter((e) => e.status !== 'rejected');
  const { byExpense: placed } = await computeAllocations(checked);

  const workIds = [...new Set([...placed.values()].flatMap((a) => (a.shares ?? []).map((s) => s.bookingId)))];
  const works = new Map(
    (workIds.length ? await Booking.find({ _id: { $in: workIds } }).select(WORK_FIELDS).lean() : []).map((b) => [String(b._id), b]),
  );

  const workDays = new Map();
  const lines = [];
  for (const e of checked) {
    const dayKey = mealDayKey(e.date);
    const base = { expenseId: String(e._id), employeeId: idOf(e.employeeId), name: e.employeeId?.name ?? '', dayKey, meals: mealsOf(e), total: e.amount };
    const shares = placed.get(String(e._id))?.shares ?? [];
    if (shares.length === 0) {
      lines.push({ ...base, amount: e.amount, workDayKey: null });
      continue;
    }
    for (const s of shares) {
      const b = works.get(s.bookingId);
      if (!b) {
        lines.push({ ...base, amount: s.amount, workDayKey: null });
        continue;
      }
      const key = `${s.bookingId}|${dayKey}`;
      if (!workDays.has(key)) {
        // the CRM's team that day; a work whose days don't include it (older records) counts everyone on it
        const team = dayTeamOf(b, dayKey);
        const people = (team.length ? team : teamOfBooking(b)).map((m) => ({
          id: m.key || m.id || `n:${String(m.name ?? '').toLowerCase()}`,
          name: m.name ?? '',
          lead: m.role === 'Lead Artist',
        }));
        workDays.set(key, {
          key,
          workId: s.bookingId,
          dayKey,
          customerName: b.customerName ?? '',
          bookingNumber: b.bookingNumber ?? '',
          // the early-breakfast rate goes by the start time — only known for the day the work starts
          serviceStart: b.serviceStart && istDayKey(b.serviceStart) === dayKey ? b.serviceStart : null,
          people,
        });
      }
      lines.push({ ...base, amount: s.amount, workDayKey: key });
      const w = workDays.get(key);
      for (const c of cameramanPeople(countedCameramenOf(e))) {
        if (!w.people.some((p) => p.id === c.id)) w.people.push({ id: c.id, name: c.name, lead: false, cameraman: true });
      }
    }
  }

  const report = foodLimitChecks({ rules, workDays: [...workDays.values()], lines });
  for (const e of expenses) {
    const id = String(e._id);
    if (!report.entries.has(id)) {
      report.entries.set(id, {
        expenseId: id,
        employeeId: idOf(e.employeeId),
        dayKey: mealDayKey(e.date),
        amount: e.amount,
        status: 'not_checked',
        reason: 'rejected',
        flags: [],
        meal: null,
        teamDay: null,
        personDay: null,
      });
    }
  }
  const refDay = to || lines.map((l) => l.dayKey).sort().pop() || istDayKey(new Date());
  return { ...report, dayLimit: dayLimitPerHead(rules, refDay), truncated: count > FOOD_CHECK_CAP };
};
