// WHO MAY PUT A BILL UNDER A WORK, and EACH MEAL ONCE (the user, 2026-12-24). Pure — tests/workBillRule.test.js.
//
//   "the morning work was finished, then that day the other team can't add the expense under the work into breakfast"
//   — the user picked: only that day's team, AND each meal once.
//
// 1. A bill tied to a work is for someone on that work's team ON THE BILL'S DAY (utils/galleryWorks.js dayTeamOf — the packages of
//    that day). A day that is not one of the work's days (a travel bill the night before) → anyone on the work. Who keys the bill in
//    (the artist herself or Accounts for her) does not matter: it is about the artist the bill is for.
// 2. Under one work, on one day, a meal (breakfast / lunch / snacks / dinner) is billed ONCE — by anyone. A second bill for a meal that
//    is already billed there is refused: add to that bill instead. Rejected bills do not count (a rejected one can be filed again).
//    The work a food bill goes under is the one picked on it, else the one its time places it under (utils/mealAllocation.js), so
//    leaving it on "automatic" does not get round the rule.
import { dayTeamOf } from './galleryWorks.js';
import { artistsOf } from './workArtists.js';
import { canonicalMeals, mealsText } from './mealAllocation.js';
import { istDayKey } from './istDate.js';

const idOf = (v) => String(v?._id ?? v ?? '');
const inr = (n) => `₹${(Math.round((Number(n) || 0) * 100) / 100).toLocaleString('en-IN')}`;
const dayLabel = (day) => {
  const d = new Date(`${day}T12:00:00+05:30`);
  return Number.isNaN(d.getTime()) ? day : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
};
// (kept short: the app shows a server message only up to 180 characters)

/** The people [employeeId] must be among to put a bill dated [day] under [booking]: that day's team, else everyone on the work. */
export const workTeamIds = (booking, day) => {
  const team = dayTeamOf(booking ?? {}, day).map((m) => idOf(m.id)).filter(Boolean);
  return team.length ? team : artistsOf(booking ?? {}).map((a) => a.employeeId);
};

/**
 * @param {object} o { booking, employeeId, at (the bill's date / the meal's time), employeeName? }
 * @returns {null | { code: 'not_on_team', message }}
 */
export const teamRule = ({ booking, employeeId, at, employeeName = '' }) => {
  if (!booking) return null;
  const day = istDayKey(at ? new Date(at) : new Date());
  if (workTeamIds(booking, day).includes(idOf(employeeId))) return null;
  const who = String(employeeName ?? '').trim().slice(0, 40) || 'This artist';
  return {
    code: 'not_on_team',
    message: `${who} wasn't on this work's team on ${dayLabel(day)}. Put the bill under her own work.`,
  };
};

/**
 * @param {object} o { meals: the bill's meals, booking, day, others: [{ meals, amount, name }] — the other counted food bills placed under
 *                     the same work on the same day }
 * @returns {null | { code: 'meal_billed', meals: [...already billed], message }}
 */
export const mealOnceRule = ({ meals, booking, day, others }) => {
  const mine = canonicalMeals(meals);
  if (!mine.length) return null;
  const taken = [];
  for (const o of others ?? []) {
    const hit = canonicalMeals(o?.meals).filter((m) => mine.includes(m));
    if (hit.length) taken.push({ meals: hit, amount: Number(o?.amount) || 0, name: String(o?.name ?? '').trim() });
  }
  if (!taken.length) return null;
  const which = canonicalMeals(taken.flatMap((t) => t.meals));
  const by = taken.slice(0, 2).map((t) => `${inr(t.amount)}${t.name ? ` by ${t.name.split(/\s+/)[0]}` : ''}`).join(', ') + (taken.length > 2 ? ` +${taken.length - 2} more` : '');
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  return {
    code: 'meal_billed',
    meals: which,
    message: `${cap(mealsText(which))} for this work on ${dayLabel(day)} ${which.length > 1 ? 'are' : 'is'} already billed (${by}). Add to that bill instead.`,
  };
};
