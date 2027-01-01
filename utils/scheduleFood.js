// FOOD BY SCHEDULE (2026-12-23; the user's "Team N 27 to 31 December Schedule and Food Cost" Excel, its Rules sheet confirmed by the
// user): the food money each person is due is worked out from the works the CRM assigned them and those works' times — no bills.
//
// THE TEAM OF A DAY is whoever the CRM put on the work for that day (the packages of that day; utils/galleryWorks.js dayTeamOf), not
// the standing artist teams: when the CRM moves someone to another work, her food moves with her.
//
// ONE ROW PER PERSON PER WORK DAY ("job"). Its note says whether it is paid:
//   Postponed work                     → "Postponed: not paid"
//   no start or no end time            → "Time missing: not paid"
//   end not after start                → "Wrong time: not paid"
//   only the bride's TRIAL artist (not on the work that day) → "Trial artist only: not paid"
//   otherwise                          → OK
// BACK AT THE HOSTEL = the work's end + the travel minutes Finance sets (one number for everyone).
// THE MEALS of an OK job (each paid ONCE per person per day — the first job of her day that earns it, in time order):
//   Breakfast  the work STARTS between breakfastFrom and breakfastUpTo (both included; 00:00–06:00)
//   Lunch      she is out at the lunch cut-off: the work starts by 13:00 and she is back at 13:00 or later
//   Snack      the work starts, or she is back, between snackFrom and snackUntil (16:00–19:00, both included)
//   Dinner     she is back at dinnerFrom (20:00) or later
// The rate of a meal is the FOOD ALLOWANCE PER HEAD for that day (utils/foodAllowance.js ruleFor; breakfast as an early work). A meal
// with no rate set is earned but paid ₹0 and listed in `missingRates`, so Finance sees what to set.
// Anything outside these rules is a REQUEST (models/FoodRequest.js); only approved requests are added.
//
// THE FORECAST (2026-12-28, the user: "when not assigned works need show the forecast with minimum 2 persons"): a work from today on
// that nobody is assigned to yet is counted with the food of FORECAST_PEOPLE people, by these same rules and rates (forecastFood). It
// is always kept apart from the food people are due: it is in no one's total, and it is gone as soon as the team is assigned.
//
// A CHANGED AMOUNT (2027-01-01, the user: "warning + change amount"): Accounts may type another amount, with a reason, for one person's
// meal on one work (models/FoodAmountChange.js). It counts instead of the rate while the rules still give her that meal on that work;
// ₹0 = no meal there, and her other work that day does not get it instead. WHAT TO CHECK on a work: workChecks.
//
// Pure — tests/scheduleFood.test.js reproduces the user's Excel to the rupee.

import { ruleFor } from './foodAllowance.js';

export const SCHEDULE_MEALS = ['breakfast', 'lunch', 'snacks', 'dinner'];
export const SCHEDULE_MEAL_LABELS = { breakfast: 'Breakfast', lunch: 'Lunch', snacks: 'Snack', dinner: 'Dinner' };

/** The user's Excel, Rules sheet (confirmed 2026-12-23). Finance can change each one. */
export const DEFAULT_FOOD_RULES = Object.freeze({
  breakfastFrom: '00:00',
  breakfastUpTo: '06:00',
  lunchCutoff: '13:00',
  snackFrom: '16:00',
  snackUntil: '19:00',
  dinnerFrom: '20:00',
  travelMinutes: 0,
});

const HM = /^([01]\d|2[0-3]):([0-5]\d)$/;
/** 'HH:MM' → minutes after midnight, or null. */
export const minutesOf = (hhmm) => {
  const m = HM.exec(String(hhmm ?? '').trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
/** Minutes after midnight → 'HH:MM' (past midnight: '24:30' style, so a late return still reads as the same night). */
export const hmOf = (mins) => (mins == null ? '' : `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`);

/** The rules with every field valid (defaults for anything missing or wrong). */
export const cleanFoodRules = (raw = {}) => {
  const out = { ...DEFAULT_FOOD_RULES };
  for (const k of ['breakfastFrom', 'breakfastUpTo', 'lunchCutoff', 'snackFrom', 'snackUntil', 'dinnerFrom']) {
    if (minutesOf(raw?.[k]) != null) out[k] = String(raw[k]).trim();
  }
  const t = Number(raw?.travelMinutes);
  if (Number.isFinite(t) && t >= 0 && t <= 600) out.travelMinutes = Math.round(t);
  return out;
};

/** What a person sends to change the rules → { ok, rules } or { ok: false, message }. */
export const validateFoodRules = (body = {}) => {
  const labels = {
    breakfastFrom: 'Breakfast: work starts from',
    breakfastUpTo: 'Breakfast: work starts up to',
    lunchCutoff: 'Lunch cut-off',
    snackFrom: 'Snack: from',
    snackUntil: 'Snack: until',
    dinnerFrom: 'Dinner: back from',
  };
  for (const [k, label] of Object.entries(labels)) {
    if (body[k] !== undefined && minutesOf(body[k]) == null) return { ok: false, message: `${label} must be a time like 06:00.` };
  }
  if (body.travelMinutes !== undefined) {
    const t = Number(body.travelMinutes);
    if (!Number.isFinite(t) || t < 0 || t > 600) return { ok: false, message: 'Travel time must be 0 to 600 minutes.' };
  }
  const rules = cleanFoodRules(body);
  if (minutesOf(rules.breakfastUpTo) < minutesOf(rules.breakfastFrom)) return { ok: false, message: 'Breakfast "up to" must not be before "from".' };
  if (minutesOf(rules.snackUntil) < minutesOf(rules.snackFrom)) return { ok: false, message: 'Snack "until" must not be before "from".' };
  return { ok: true, rules };
};

export const NOTE_TEXT = {
  ok: 'OK',
  postponed: 'Postponed: not paid',
  time_missing: 'Time missing: not paid',
  wrong_time: 'Wrong time: not paid',
  trial_only: 'Trial artist only: not paid',
};

/** Whether a job is paid at all → note code (see NOTE_TEXT). */
export const jobNote = (job) => {
  if (String(job?.status ?? '').trim().toLowerCase() === 'postponed') return 'postponed';
  if (job?.trialOnly) return 'trial_only';
  const s = minutesOf(job?.start);
  const e = minutesOf(job?.end);
  if (s == null || e == null) return 'time_missing';
  if (e <= s) return 'wrong_time';
  return 'ok';
};

/** Which meals an OK job earns on its own (before "once a day"). */
export const mealsEarned = (start, back, rules) => {
  const r = cleanFoodRules(rules);
  const within = (v, from, to) => v != null && v >= minutesOf(from) && v <= minutesOf(to);
  const cut = minutesOf(r.lunchCutoff);
  return {
    breakfast: within(start, r.breakfastFrom, r.breakfastUpTo),
    lunch: start != null && back != null && start <= cut && back >= cut,
    snacks: within(start, r.snackFrom, r.snackUntil) || within(back, r.snackFrom, r.snackUntil),
    dinner: back != null && back >= minutesOf(r.dinnerFrom),
  };
};

/** The rate of [meal] on [day] from the food allowance rules, or null when none is set. */
export const mealRate = (allowances, meal, day) => {
  const rule = ruleFor(allowances ?? [], meal, day, meal === 'breakfast');
  return rule && Number.isFinite(Number(rule.amountPerHead)) ? Number(rule.amountPerHead) : null;
};

/** One person's meal on one work: what a changed amount is kept under. */
export const changeKey = (c) => [c?.bookingId, c?.day, c?.personKey, c?.meal].map((x) => String(x ?? '')).join('|');

const byStart = (a, b) =>
  (minutesOf(a.start) ?? 9999) - (minutesOf(b.start) ?? 9999) ||
  (minutesOf(a.end) ?? 9999) - (minutesOf(b.end) ?? 9999) ||
  String(a.bookingNumber ?? '').localeCompare(String(b.bookingNumber ?? ''));

/**
 * The food of every job. [jobs] = [{ personKey, person, employeeId, day, start, end, status, trialOnly, bookingId, bookingNumber, … }].
 * → the same jobs, in day / person / time order, each with { note, noteText, back, meals: { breakfast…dinner: rupees }, total } and why:
 *   ruleAmounts — { meal: rupees | null (no rate) } for the meals the rules give her on this work
 *   paidOn      — { meal: { bookingNumber, client, start, end } } for a meal her hours earn here but an earlier work that day gave
 *   changed     — { meal: { amount, ruleAmount, reason, byName, at } } typed by Accounts ([changes] = the FoodAmountChange records)
 *   unusedChanges — meals with a typed amount that the rules do not give here any more (the time or the team changed after it)
 *   changeLog   — [{ meal, amount, ruleAmount, reason, byName, at }] every change ever made, the newest first
 * plus `missingRates` = [{ meal, day }] for meals earned on a day with no rate set.
 */
export const foodForJobs = (jobs, { rules = DEFAULT_FOOD_RULES, allowances = [], changes = [] } = {}) => {
  const r = cleanFoodRules(rules);
  const typed = new Map((changes ?? []).map((c) => [changeKey(c), c]));
  const paid = new Map(); // personKey|day → Map(meal → the job that gave it)
  const missing = new Map();
  const sorted = [...(jobs ?? [])].sort((a, b) => String(a.day).localeCompare(String(b.day)) || String(a.person ?? '').localeCompare(String(b.person ?? '')) || byStart(a, b));
  const out = sorted.map((job) => {
    const note = jobNote(job);
    const meals = { breakfast: 0, lunch: 0, snacks: 0, dinner: 0 };
    const earned = { breakfast: false, lunch: false, snacks: false, dinner: false }; // paid to this job (a missing rate pays ₹0)
    const ruleAmounts = {};
    const paidOn = {};
    const changed = {};
    const records = typed.size ? SCHEDULE_MEALS.map((meal) => typed.get(changeKey({ ...job, meal }))).filter(Boolean) : [];
    const isTyped = (c) => c?.amount != null;
    let back = null;
    if (note === 'ok') {
      const start = minutesOf(job.start);
      back = minutesOf(job.end) + r.travelMinutes;
      const can = mealsEarned(start, back, r);
      const key = `${job.personKey}|${job.day}`;
      const done = paid.get(key) ?? new Map();
      for (const meal of SCHEDULE_MEALS) {
        if (!can[meal]) continue;
        const first = done.get(meal);
        if (first) {
          paidOn[meal] = { bookingNumber: first.bookingNumber ?? '', client: first.client ?? '', start: first.start, end: first.end };
          continue;
        }
        done.set(meal, job);
        const rate = mealRate(allowances, meal, job.day);
        ruleAmounts[meal] = rate;
        const c = records.find((x) => x.meal === meal);
        if (isTyped(c)) {
          changed[meal] = { amount: c.amount, ruleAmount: c.ruleAmount ?? null, reason: c.reason ?? '', byName: c.updatedByName ?? '', at: c.updatedAt ?? null };
          meals[meal] = c.amount;
          earned[meal] = c.amount > 0;
          continue;
        }
        earned[meal] = true;
        if (rate == null) missing.set(`${meal}|${job.day}`, { meal, day: job.day });
        meals[meal] = rate ?? 0;
      }
      paid.set(key, done);
    }
    const total = SCHEDULE_MEALS.reduce((s, m) => s + meals[m], 0);
    const unusedChanges = records.filter((c) => isTyped(c) && !changed[c.meal]).map((c) => c.meal);
    const changeLog = records
      .flatMap((c) => (c.history ?? []).map((h) => ({ meal: c.meal, amount: h.amount ?? null, ruleAmount: h.ruleAmount ?? null, reason: h.reason ?? '', byName: h.byName ?? '', at: h.at ?? null })))
      .sort((a, b) => new Date(b.at ?? 0) - new Date(a.at ?? 0));
    return { ...job, note, noteText: NOTE_TEXT[note], back: hmOf(back), meals, earned, total, ruleAmounts, paidOn, changed, unusedChanges, changeLog };
  });
  return { jobs: out, missingRates: [...missing.values()].sort((a, b) => a.day.localeCompare(b.day) || SCHEDULE_MEALS.indexOf(a.meal) - SCHEDULE_MEALS.indexOf(b.meal)) };
};

/**
 * The Excel's summary sheets from the jobs (after foodForJobs) and the APPROVED requests ([{ personKey, person, day, amount }]):
 *   people  — per person: breakfast, lunch, snacks, dinner, requests, total, jobs (rows), by name
 *   days    — per day: heads paid for each meal, requests, total
 *   totals  — the same over everything
 */
export const summarise = (jobs, approvedRequests = []) => {
  const people = new Map();
  const days = new Map();
  const blankPerson = (key, name, employeeId) => ({ personKey: key, person: name, employeeId: employeeId ?? null, breakfast: 0, lunch: 0, snacks: 0, dinner: 0, requests: 0, total: 0, jobs: 0 });
  const blankDay = (day) => ({ day, heads: { breakfast: 0, lunch: 0, snacks: 0, dinner: 0 }, food: 0, requests: 0, total: 0 });
  for (const j of jobs ?? []) {
    const p = people.get(j.personKey) ?? blankPerson(j.personKey, j.person, j.employeeId);
    const d = days.get(j.day) ?? blankDay(j.day);
    p.jobs += 1;
    for (const m of SCHEDULE_MEALS) {
      const v = Number(j.meals?.[m] ?? 0);
      p[m] += v;
      if (j.earned?.[m]) d.heads[m] += 1;
    }
    d.food += Number(j.total ?? 0);
    people.set(j.personKey, p);
    days.set(j.day, d);
  }
  for (const q of approvedRequests ?? []) {
    const amount = Number(q.amount ?? 0);
    const p = people.get(q.personKey) ?? blankPerson(q.personKey, q.person, q.employeeId);
    p.requests += amount;
    people.set(q.personKey, p);
    const d = days.get(q.day) ?? blankDay(q.day);
    d.requests += amount;
    days.set(q.day, d);
  }
  for (const p of people.values()) p.total = p.breakfast + p.lunch + p.snacks + p.dinner + p.requests;
  for (const d of days.values()) d.total = d.food + d.requests;
  const peopleList = [...people.values()].sort((a, b) => String(a.person).localeCompare(String(b.person), 'en', { sensitivity: 'base' }));
  const dayList = [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
  const totals = { breakfast: 0, lunch: 0, snacks: 0, dinner: 0, requests: 0, total: 0, jobs: 0, heads: { breakfast: 0, lunch: 0, snacks: 0, dinner: 0 } };
  for (const p of peopleList) for (const k of ['breakfast', 'lunch', 'snacks', 'dinner', 'requests', 'total', 'jobs']) totals[k] += p[k];
  for (const d of dayList) for (const m of SCHEDULE_MEALS) totals.heads[m] += d.heads[m];
  return { people: peopleList, days: dayList, totals };
};

/**
 * WHEN a meal is needed (the user's choice 2026-12-23, "after the work"): breakfast when the early work ends; lunch at the lunch
 * cut-off (13:00), or when the work ends if that is later; snack and dinner when she is back. A snack earned by STARTING in the snack
 * hours (she is back after them) is at the start. → 'HH:MM' ('' when the time is not known).
 */
export const mealTime = (meal, job, rules = DEFAULT_FOOD_RULES) => {
  const r = { ...DEFAULT_FOOD_RULES, ...rules };
  const start = minutesOf(job?.start);
  const end = minutesOf(job?.end);
  const back = end == null ? null : end + (Number(r.travelMinutes) || 0);
  switch (meal) {
    case 'breakfast':
      return hmOf(end);
    case 'lunch':
      return end == null ? '' : hmOf(Math.max(end, minutesOf(r.lunchCutoff)));
    case 'snacks':
      return hmOf(back != null && back >= minutesOf(r.snackFrom) && back <= minutesOf(r.snackUntil) ? back : start);
    case 'dinner':
      return hmOf(back);
    default:
      return '';
  }
};

/**
 * THE FOOD PLAN (2026-12-23, the user: "predict next month's assigned works: the food time and cost, who needs it, with the work time
 * and location"): one row per meal, work and time — { day, meal, time, bookingId, bookingNumber, client, service, start, end, place,
 * mapUrl, address, people: [names], heads, amount } — from the jobs after foodForJobs (the meals they are paid), by day and time.
 */
export const foodPlan = (jobs, rules = DEFAULT_FOOD_RULES) => {
  const rows = new Map();
  for (const j of jobs ?? []) {
    if (j.note !== 'ok') continue;
    for (const meal of SCHEDULE_MEALS) {
      if (!j.earned?.[meal]) continue;
      const time = mealTime(meal, j, rules);
      const key = `${j.day}|${meal}|${j.bookingId}|${time}`;
      const row = rows.get(key) ?? {
        day: j.day, meal, time, bookingId: j.bookingId, bookingNumber: j.bookingNumber, client: j.client, service: j.service,
        start: j.start, end: j.end, place: j.place ?? '', mapUrl: j.mapUrl ?? '', address: j.address ?? '', people: [], heads: 0, amount: 0,
      };
      row.people.push(j.person);
      row.heads += 1;
      row.amount += Number(j.meals?.[meal] ?? 0);
      if (j.start && (!row.start || j.start < row.start)) row.start = j.start;
      if (j.end && (!row.end || j.end > row.end)) row.end = j.end;
      rows.set(key, row);
    }
  }
  const at = (t) => minutesOf(t) ?? 24 * 60 + 1;
  return [...rows.values()].sort(
    (a, b) => a.day.localeCompare(b.day) || at(a.time) - at(b.time) || SCHEDULE_MEALS.indexOf(a.meal) - SCHEDULE_MEALS.indexOf(b.meal) || String(a.bookingNumber ?? '').localeCompare(String(b.bookingNumber ?? '')),
  );
};

/**
 * One row per work day (the Excel's "All works"): staffing = assigned (someone works it) | trial_only (only the bride's trial artist
 * is known) | not_assigned; people = job rows; foodCost = the food its jobs earned.
 */
export const workRows = (works, jobs) => {
  const byWork = new Map();
  for (const j of jobs ?? []) {
    const k = `${j.bookingId}|${j.day}`;
    const w = byWork.get(k) ?? { people: 0, workers: 0, foodCost: 0 };
    w.people += 1;
    if (!j.trialOnly) w.workers += 1;
    w.foodCost += Number(j.total ?? 0);
    byWork.set(k, w);
  }
  return (works ?? [])
    .map((w) => {
      const s = byWork.get(`${w.bookingId}|${w.day}`) ?? { people: 0, workers: 0, foodCost: 0 };
      const staffing = s.workers > 0 ? 'assigned' : s.people > 0 ? 'trial_only' : 'not_assigned';
      return { ...w, people: s.people, staffing, foodCost: s.foodCost };
    })
    .sort((a, b) => a.day.localeCompare(b.day) || (minutesOf(a.start) ?? 9999) - (minutesOf(b.start) ?? 9999) || String(a.bookingNumber ?? '').localeCompare(String(b.bookingNumber ?? '')));
};

/**
 * What somebody should check on a work before trusting its food (the split-up window's warnings), from its row and its jobs:
 *   time_missing | wrong_time — no food is counted;  default_time — 09:00–10:00 is what a booking saved without a time gets;
 *   no_rate — a meal counts ₹0;  no_lead — a team with nobody marked lead (under no team lead's filter);
 *   change_unused — a typed amount the rules do not give any more.
 */
export const workChecks = (work, jobs) => {
  if (jobNote(work) === 'postponed') return [];
  const crew = (jobs ?? []).filter((j) => !j.trialOnly);
  const notes = new Set([jobNote(work), ...crew.map((j) => j.note)]);
  const noRate = (j) => Object.entries(j.ruleAmounts ?? {}).some(([meal, amount]) => amount == null && !j.changed?.[meal]);
  return [
    ['time_missing', notes.has('time_missing')],
    ['wrong_time', notes.has('wrong_time')],
    ['default_time', work?.start === '09:00' && work?.end === '10:00'],
    ['no_rate', crew.some(noRate)],
    ['no_lead', crew.length > 0 && !crew.some((j) => j.lead)],
    ['change_unused', crew.some((j) => j.unusedChanges?.length)],
  ]
    .filter(([, on]) => on)
    .map(([code]) => code);
};

/** How many people a work with no team yet is counted with (the user, 2026-12-28). */
export const FORECAST_PEOPLE = 2;

const FORECAST_NOTE = { ok: '', postponed: 'Postponed: no food', time_missing: 'Time missing: food not known', wrong_time: 'Wrong time: food not known' };

/**
 * The food of the works nobody is assigned to yet, from [today] on. [rows] = workRows(); a work with only the bride's trial artist has
 * no team either. A day already over keeps no forecast: nobody will be paid for it unless the CRM puts the team on the work.
 * → { works: the same rows, each with forecast: null | { people, note, noteText, back, meals: {…₹}, heads: {…}, total },
 *     plan:  foodPlan() rows with forecast: true and nobody's name,
 *     days:  Map day → { heads: {…}, food },
 *     totals: { works, noTime, people, breakfast, lunch, snacks, dinner, heads: {…}, total },
 *     missingRates }
 */
export const forecastFood = (rows, { rules = DEFAULT_FOOD_RULES, allowances = [], today, people = FORECAST_PEOPLE } = {}) => {
  const none = () => ({ breakfast: 0, lunch: 0, snacks: 0, dinner: 0 });
  const isOpen = (w) => w.staffing !== 'assigned' && String(w.day) >= String(today);
  const crew = (rows ?? []).filter(isOpen).flatMap((w) =>
    Array.from({ length: people }, (_, i) => ({ ...w, personKey: `forecast:${w.bookingId}:${i + 1}`, person: `Person ${i + 1}`, trialOnly: false })),
  );
  const { jobs, missingRates } = foodForJobs(crew, { rules, allowances });

  const byWork = new Map();
  const days = new Map();
  const totals = { works: 0, noTime: 0, people: 0, ...none(), heads: none(), total: 0 };
  for (const j of jobs) {
    const key = `${j.bookingId}|${j.day}`;
    const f = byWork.get(key) ?? { people: 0, note: j.note, noteText: FORECAST_NOTE[j.note] ?? '', back: j.back, meals: none(), heads: none(), total: 0 };
    if (j.note === 'ok') f.people += 1;
    const d = days.get(j.day) ?? { heads: none(), food: 0 };
    for (const m of SCHEDULE_MEALS) {
      f.meals[m] += j.meals[m];
      totals[m] += j.meals[m];
      if (!j.earned[m]) continue;
      f.heads[m] += 1;
      d.heads[m] += 1;
      totals.heads[m] += 1;
    }
    f.total += j.total;
    d.food += j.total;
    totals.total += j.total;
    byWork.set(key, f);
    days.set(j.day, d);
  }
  for (const f of byWork.values()) {
    if (f.note === 'ok') totals.works += 1;
    if (f.note === 'time_missing' || f.note === 'wrong_time') totals.noTime += 1;
    totals.people += f.people;
  }
  return {
    works: (rows ?? []).map((w) => ({ ...w, forecast: (isOpen(w) && byWork.get(`${w.bookingId}|${w.day}`)) || null })),
    plan: foodPlan(jobs, rules).map((r) => ({ ...r, people: [], forecast: true })),
    days,
    totals,
    missingRates,
  };
};
