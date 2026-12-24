// FOOD LIMIT CHECKS on the artists' food bills (Accounts → Artist Expenses → Food). Three checks; each only FLAGS —
// the full amount stays the work's cost and Accounts still decides what is approved:
//
//   1. MEAL, BY TEAM — a work's spend on a meal that day (or on meals paid together on one bill) against
//      people × that meal's allowance per head: the same rule as By work (utils/foodAllowance.js compareFood).
//   2. FULL DAY, PER PERSON — each person's share of the day's food against the full-day limit per person.
//      Her share = for every work she was on that day, the work's food ÷ the people on it; plus any food she
//      logged that sits under no work (that is hers alone).
//   3. TEAM, PER DAY — a team's food on a day against the people in it × the full-day limit. A team = the works
//      of one lead artist that day; its people = everyone on any of those works.
//
// The people on a work on a day are whoever the CRM put on that day's packages (utils/galleryWorks.js dayTeamOf) —
// the user's rule for the team of a day (2026-12-23). Food is placed under works by the meal-time rules
// (services/mealAllocation.js); services/foodLimitCheck.js loads all of it.
//
// The FULL-DAY LIMIT per person = the 'full_day' allowance in force that day (Accounts sets it beside the meals),
// else breakfast + lunch + snacks + dinner added up — with no full-day figure set, the day limit IS the meals.
//
// Pure — tests/foodLimits.test.js.

import { MEALS } from './mealAllocation.js';
import { compareFood, poolPerHead, ruleFor } from './foodAllowance.js';

export const FULL_DAY = 'full_day';

/** Values the list's ?foodLimit= takes. `unchecked` = anything that could not be judged. */
export const FOOD_LIMIT_FILTERS = ['over', 'within', 'unchecked'];

const toPaise = (rupees) => Math.round((Number(rupees) || 0) * 100);
const toRupees = (paise) => Math.round(paise) / 100;

/**
 * The full-day limit per person on [dayKey] ('YYYY-MM-DD', IST).
 * @returns {{ amount: number, source: 'set' | 'meals' } | null}  null = neither a full-day figure nor all four meals are set
 */
export const dayLimitPerHead = (rules, dayKey) => {
  const set = ruleFor(rules, FULL_DAY, dayKey);
  if (set) return { amount: toRupees(toPaise(set.amountPerHead)), source: 'set' };
  const sum = poolPerHead(rules, MEALS, dayKey);
  return sum === null ? null : { amount: sum, source: 'meals' };
};

/** over | within | no_rule for [paise] spent against [limitPaise] (null = no limit). */
const judge = (paise, limitPaise) => {
  if (limitPaise === null) return { status: 'no_rule', limit: null, over: 0 };
  const over = Math.max(0, Math.round(paise) - limitPaise);
  return { status: over > 0 ? 'over' : 'within', limit: toRupees(limitPaise), over: toRupees(over) };
};

const RANK = { over: 0, within: 1 };
const worse = (a, b) => (RANK[a.status] ?? 2) - (RANK[b.status] ?? 2) || (b.over ?? 0) - (a.over ?? 0);

/**
 * Runs the three checks.
 * @param {object} o
 * @param {Array}  o.rules     every food allowance rule (active ones count)
 * @param {Array}  o.workDays  the works the food sits under, one per work and day:
 *                             [{ key, workId, dayKey, serviceStart (null unless the work starts that day), customerName,
 *                                bookingNumber, people: [{ id, name, lead: boolean }] }]   (people = the CRM's team that day)
 * @param {Array}  o.lines     COUNTED food, one line per share (a bill split between two works is two lines):
 *                             [{ expenseId, employeeId, name, dayKey, amount, total, meals, workDayKey (null = under no work) }]
 *                             `amount` = this share, `total` = the whole bill
 * @returns {{ entries: Map<string, object>, personDays: Array, teamDays: Array, workDays: Array }}
 *   entries     expenseId → { expenseId, employeeId, amount, status, flags, meal, teamDay, personDay, reason }
 *               status  over (any check over) | within (checked, none over) | not_placed | no_meal | no_rule | no_heads
 *               flags   which checks are over: 'meal', 'team_day', 'person_day'
 *   personDays  [{ key, employeeId, name, dayKey, share, limit, over, status, source, works }]   (only days with food)
 *   teamDays    [{ key, leadId, lead, dayKey, heads, people: [name], food, limit, over, status, source, works: [{ workId, customerName, bookingNumber }] }]
 */
export const foodLimitChecks = ({ rules = [], workDays = [], lines = [] }) => {
  const wd = new Map(workDays.map((w) => [w.key, { ...w, heads: (w.people ?? []).length, paise: 0, lines: [] }]));
  const loose = [];
  for (const l of lines) {
    const w = l.workDayKey ? wd.get(l.workDayKey) : null;
    if (w) {
      w.paise += toPaise(l.amount);
      w.lines.push(l);
    } else {
      loose.push(l);
    }
  }
  const limitOf = new Map(); // dayKey → dayLimitPerHead
  const dayLimit = (dayKey) => {
    if (!limitOf.has(dayKey)) limitOf.set(dayKey, dayLimitPerHead(rules, dayKey));
    return limitOf.get(dayKey);
  };

  // 1. the meal, by team: each work-day's pools (meals paid together are judged as one)
  const poolOf = new Map(); // `${workDayKey}|${meal}` → pool row
  for (const w of wd.values()) {
    w.check = compareFood({
      rules,
      dayKey: w.dayKey,
      heads: w.heads,
      serviceStart: w.serviceStart ?? null,
      lines: w.lines.map((l) => ({ meals: l.meals, amount: l.amount })),
    });
    for (const row of w.check.meals) for (const m of row.meals) poolOf.set(`${w.key}|${m}`, row);
  }

  // 2. the full day, per person
  const persons = new Map();
  const person = (id, name, dayKey) => {
    const k = `${id}|${dayKey}`;
    if (!persons.has(k)) persons.set(k, { key: k, employeeId: id, name: name || '', dayKey, paise: 0, works: new Set() });
    const p = persons.get(k);
    if (!p.name && name) p.name = name;
    return p;
  };
  for (const w of wd.values()) {
    if (!w.heads || !w.paise) continue;
    for (const pp of w.people) {
      const p = person(pp.id, pp.name, w.dayKey);
      p.paise += w.paise / w.heads;
      p.works.add(w.workId);
    }
  }
  for (const l of loose) if (l.employeeId) person(l.employeeId, l.name, l.dayKey).paise += toPaise(l.amount);
  const personDays = [...persons.values()]
    .filter((p) => p.paise > 0)
    .map((p) => {
      const lim = dayLimit(p.dayKey);
      return {
        key: p.key,
        employeeId: p.employeeId,
        name: p.name,
        dayKey: p.dayKey,
        share: toRupees(p.paise),
        ...judge(p.paise, lim ? toPaise(lim.amount) : null),
        source: lim?.source ?? '',
        works: p.works.size,
      };
    });

  // 3. the team, per day: one lead's works that day
  const teams = new Map();
  for (const w of wd.values()) {
    if (!w.heads) continue;
    const lead = w.people.find((p) => p.lead) ?? w.people[0];
    const k = `${lead.id}|${w.dayKey}`;
    if (!teams.has(k)) teams.set(k, { key: k, leadId: lead.id, lead: lead.name, dayKey: w.dayKey, people: new Map(), paise: 0, works: [] });
    const t = teams.get(k);
    for (const p of w.people) if (!t.people.has(p.id)) t.people.set(p.id, p.name);
    t.paise += w.paise;
    t.works.push({ workId: w.workId, customerName: w.customerName ?? '', bookingNumber: w.bookingNumber ?? '' });
    w.teamKey = k;
  }
  const teamDays = [...teams.values()]
    .filter((t) => t.paise > 0)
    .map((t) => {
      const lim = dayLimit(t.dayKey);
      const heads = t.people.size;
      return {
        key: t.key,
        leadId: t.leadId,
        lead: t.lead,
        dayKey: t.dayKey,
        heads,
        peopleIds: [...t.people.keys()],
        people: [...t.people.values()],
        food: toRupees(t.paise),
        ...judge(t.paise, lim ? toPaise(lim.amount) * heads : null),
        source: lim?.source ?? '',
        works: t.works,
      };
    });
  const teamByKey = new Map(teamDays.map((t) => [t.key, t]));
  const personByKey = new Map(personDays.map((p) => [p.key, p]));

  // each bill: its worst share
  const entries = new Map();
  for (const l of lines) {
    const w = l.workDayKey ? wd.get(l.workDayKey) : null;
    let share;
    if (!w) {
      share = { status: 'not_placed', over: 0, meal: null, teamDay: null };
    } else {
      const row = l.meals.length ? poolOf.get(`${w.key}|${l.meals[0]}`) : null;
      const meal = row
        ? {
            workId: w.workId,
            customerName: w.customerName ?? '',
            meal: row.meal,
            meals: row.meals,
            heads: w.heads,
            allowancePerHead: row.allowancePerHead,
            allowed: row.allowed,
            actual: row.actual,
            over: row.over,
            overPerHead: w.heads > 0 && row.over > 0 ? toRupees(toPaise(row.over) / w.heads) : 0,
            status: row.status,
          }
        : null;
      const t = w.teamKey ? teamByKey.get(w.teamKey) : null;
      const teamDay = t ? { key: t.key, lead: t.lead, heads: t.heads, food: t.food, limit: t.limit, over: t.over, status: t.status } : null;
      share = {
        status: meal ? meal.status : l.meals.length ? (w.heads ? 'no_rule' : 'no_heads') : w.heads ? 'no_meal' : 'no_heads',
        over: meal?.over ?? 0,
        meal,
        teamDay,
      };
    }
    const prev = entries.get(l.expenseId);
    if (!prev || worse(share, prev.share) < 0) entries.set(l.expenseId, { line: l, share });
  }

  const out = new Map();
  for (const [id, { line: l, share }] of entries) {
    const p = personByKey.get(`${l.employeeId}|${l.dayKey}`);
    const personDay = p ? { share: p.share, limit: p.limit, over: p.over, status: p.status } : null;
    const flags = [
      ...(share.meal?.status === 'over' ? ['meal'] : []),
      ...(share.teamDay?.status === 'over' ? ['team_day'] : []),
      ...(personDay?.status === 'over' ? ['person_day'] : []),
    ];
    const judged = share.meal?.status === 'within' || share.teamDay?.status === 'within' || personDay?.status === 'within';
    out.set(id, {
      expenseId: id,
      employeeId: l.employeeId,
      dayKey: l.dayKey,
      amount: toRupees(toPaise(l.total ?? l.amount)),
      status: flags.length ? 'over' : judged ? 'within' : share.status,
      flags,
      meal: share.meal,
      teamDay: share.teamDay,
      personDay,
    });
  }

  const byOver = (a, b) => b.over - a.over || b.dayKey.localeCompare(a.dayKey);
  return {
    entries: out,
    personDays: personDays.sort(byOver),
    teamDays: teamDays.sort(byOver),
    workDays: [...wd.values()].map((w) => ({ key: w.key, workId: w.workId, dayKey: w.dayKey, heads: w.heads, food: toRupees(w.paise), meals: w.check.meals })),
  };
};

/** Does [check] (an entry from foodLimitChecks, or a not-checked marker) match the list's ?foodLimit= value? */
export const matchesFoodLimit = (check, want) => {
  const s = check?.status ?? '';
  if (want === 'over') return s === 'over';
  if (want === 'within') return s === 'within';
  return s !== 'over' && s !== 'within';
};

/**
 * What the Food tab's limit panel shows — for everyone, or for one person ([who] = employee id).
 * @param {{ entries: Map, personDays: Array, teamDays: Array }} report
 * @returns {{ totals, personDays, teamDays }}  totals: { food, entries, checked, entriesOver, mealOver: { count, amount },
 *          personDays: { count, over, overAmount, avgShare }, teamDays: { count, over, overAmount }, notPlaced }
 */
export const foodLimitSummary = (report, who = '') => {
  const entries = [...report.entries.values()].filter((e) => e.status !== 'not_checked' && (!who || e.employeeId === who));
  const personDays = who ? report.personDays.filter((p) => p.employeeId === who) : report.personDays;
  const teamDays = who ? report.teamDays.filter((t) => t.peopleIds.includes(who)) : report.teamDays;
  const mealOver = new Map(); // one per over pool, however many bills share it
  for (const e of entries) if (e.meal?.status === 'over') mealOver.set(`${e.meal.workId}|${e.dayKey}|${e.meal.meal}`, e.meal.over);
  const sum = (list, f) => toRupees(list.reduce((a, x) => a + toPaise(f(x)), 0));
  const checkedDays = personDays.filter((p) => p.status !== 'no_rule');
  return {
    totals: {
      food: sum(entries, (e) => e.amount),
      entries: entries.length,
      checked: entries.filter((e) => e.status === 'over' || e.status === 'within').length,
      entriesOver: entries.filter((e) => e.status === 'over').length,
      notPlaced: entries.filter((e) => e.status === 'not_placed').length,
      mealOver: { count: mealOver.size, amount: sum([...mealOver.values()], (v) => v) },
      personDays: {
        count: personDays.length,
        over: personDays.filter((p) => p.status === 'over').length,
        overAmount: sum(personDays, (p) => p.over),
        avgShare: checkedDays.length ? toRupees(checkedDays.reduce((a, p) => a + toPaise(p.share), 0) / checkedDays.length) : null,
      },
      teamDays: {
        count: teamDays.length,
        over: teamDays.filter((t) => t.status === 'over').length,
        overAmount: sum(teamDays, (t) => t.over),
      },
    },
    personDays,
    teamDays: teamDays.map(({ peopleIds, ...t }) => t),
  };
};

