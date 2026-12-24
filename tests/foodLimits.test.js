import test from 'node:test';
import assert from 'node:assert/strict';
import { dayLimitPerHead, foodLimitChecks, foodLimitSummary, matchesFoodLimit, FULL_DAY } from '../utils/foodLimits.js';
import { validateRule } from '../utils/foodAllowance.js';

// the finance team's figures: 150 / 250 / 100 / 280 → 780 a day
const MEAL_RULES = [
  { meal: 'breakfast', amountPerHead: 150, active: true },
  { meal: 'lunch', amountPerHead: 250, active: true },
  { meal: 'snacks', amountPerHead: 100, active: true },
  { meal: 'dinner', amountPerHead: 280, active: true },
];
const DAY = '2026-12-20';
const person = (id, name, lead = false) => ({ id, name, lead });
const work = (key, people, extra = {}) => ({ key, workId: key.split('|')[0], dayKey: DAY, customerName: `Bride ${key}`, bookingNumber: '', serviceStart: null, people, ...extra });
const line = (expenseId, employeeId, amount, meals, workDayKey, extra = {}) => ({ expenseId, employeeId, name: employeeId, dayKey: DAY, amount, total: amount, meals, workDayKey, ...extra });

test('dayLimitPerHead: a full-day rule wins, else the four meals added up, else none', () => {
  assert.deepEqual(dayLimitPerHead(MEAL_RULES, DAY), { amount: 780, source: 'meals' });
  assert.deepEqual(dayLimitPerHead([...MEAL_RULES, { meal: FULL_DAY, amountPerHead: 700, active: true }], DAY), { amount: 700, source: 'set' });
  // a full-day rule outside its dates does not count
  assert.deepEqual(dayLimitPerHead([...MEAL_RULES, { meal: FULL_DAY, amountPerHead: 700, active: true, effectiveFrom: '2027-01-01' }], DAY), { amount: 780, source: 'meals' });
  assert.equal(dayLimitPerHead(MEAL_RULES.filter((r) => r.meal !== 'snacks'), DAY), null);
  assert.deepEqual(dayLimitPerHead([{ meal: FULL_DAY, amountPerHead: 500, active: true }], DAY), { amount: 500, source: 'set' });
});

test('meal by team: a team of two over the lunch limit by 70 = 35 per head', () => {
  const r = foodLimitChecks({
    rules: MEAL_RULES,
    workDays: [work('w1|d', [person('a', 'Asha', true), person('b', 'Bindu')])],
    lines: [line('e1', 'a', 570, ['lunch'], 'w1|d')],
  });
  const e = r.entries.get('e1');
  assert.equal(e.status, 'over');
  assert.deepEqual(e.flags, ['meal']);
  assert.equal(e.meal.allowed, 500);
  assert.equal(e.meal.over, 70);
  assert.equal(e.meal.overPerHead, 35);
  assert.equal(e.meal.heads, 2);
  assert.equal(e.teamDay.status, 'within'); // 570 of 2 × 780
  assert.equal(e.personDay.share, 285);
});

test('meal by team: within, and bills paid together judged as one pool', () => {
  const r = foodLimitChecks({
    rules: MEAL_RULES,
    workDays: [work('w1|d', [person('a', 'Asha', true)])],
    lines: [line('e1', 'a', 380, ['breakfast', 'lunch'], 'w1|d'), line('e2', 'a', 20, ['lunch'], 'w1|d')],
  });
  // pool breakfast+lunch = 400 per head; 400 spent
  assert.equal(r.entries.get('e1').status, 'within');
  assert.equal(r.entries.get('e2').meal.meal, 'breakfast+lunch');
  assert.equal(r.entries.get('e2').meal.over, 0);
});

test('full day per person: her share over two works the same day', () => {
  const r = foodLimitChecks({
    rules: MEAL_RULES,
    workDays: [
      work('w1|d', [person('a', 'Asha', true), person('b', 'Bindu')]),
      work('w2|d', [person('a', 'Asha', true), person('c', 'Chitra')]),
    ],
    lines: [
      line('e1', 'a', 200, ['breakfast'], 'w1|d'), // 300 allowed for 2 → within
      line('e2', 'b', 400, ['lunch'], 'w1|d'), // 500 allowed → within
      line('e3', 'a', 500, ['dinner'], 'w2|d'), // 560 allowed → within
      line('e4', 'c', 100, ['snacks'], 'w2|d'), // 200 allowed → within
    ],
  });
  // Asha: (200 + 400) / 2 + (500 + 100) / 2 = 300 + 300 = 600 → within 780
  const asha = r.personDays.find((p) => p.employeeId === 'a');
  assert.equal(asha.share, 600);
  assert.equal(asha.status, 'within');
  assert.equal(asha.works, 2);
  // one lead → one team that day: Asha + Bindu + Chitra = 3 people, limit 2,340; food 1,200
  assert.equal(r.teamDays.length, 1);
  assert.equal(r.teamDays[0].heads, 3);
  assert.equal(r.teamDays[0].limit, 2340);
  assert.equal(r.teamDays[0].food, 1200);
  assert.equal(r.teamDays[0].status, 'within');
  assert.equal(r.teamDays[0].works.length, 2);
});

test('full day per person and team per day: over, flagged on the bills of that day', () => {
  const r = foodLimitChecks({
    rules: MEAL_RULES,
    workDays: [work('w1|d', [person('a', 'Asha', true), person('b', 'Bindu')])],
    lines: [
      line('e1', 'a', 300, ['breakfast'], 'w1|d'),
      line('e2', 'a', 500, ['lunch'], 'w1|d'),
      line('e3', 'b', 200, ['snacks'], 'w1|d'),
      line('e4', 'b', 560, ['dinner'], 'w1|d'),
      line('e5', 'a', 430, [], 'w1|d'), // no meal: not checked by meal, still the day's food
    ],
  });
  // 1,990 for 2 people → 995 each, limit 780 → over by 215; the team over by 430
  const team = r.teamDays[0];
  assert.equal(team.food, 1990);
  assert.equal(team.limit, 1560);
  assert.equal(team.over, 430);
  assert.equal(team.status, 'over');
  assert.equal(r.personDays.find((p) => p.employeeId === 'b').over, 215);
  const e1 = r.entries.get('e1');
  assert.equal(e1.status, 'over');
  assert.deepEqual(e1.flags, ['team_day', 'person_day']); // the breakfast itself is within 300
  assert.equal(e1.meal.status, 'within');
  const e5 = r.entries.get('e5');
  assert.equal(e5.meal, null);
  assert.equal(e5.status, 'over'); // its day is over
});

test('food under no work is hers alone; nobody on the work; no allowance', () => {
  const r = foodLimitChecks({
    rules: MEAL_RULES,
    workDays: [work('w1|d', []), work('w2|d', [person('a', 'Asha', true)])],
    lines: [
      line('e1', 'a', 900, ['dinner'], null),
      line('e2', 'y', 100, ['lunch'], 'w1|d'),
      line('e3', 'z', 50, ['dinner'], 'w2|d'),
    ],
  });
  const asha = r.personDays.find((p) => p.employeeId === 'a');
  assert.equal(asha.share, 950); // 900 under no work + 50 / 1 on w2 (z paid for her)
  assert.equal(asha.status, 'over');
  assert.equal(r.entries.get('e1').status, 'over');
  assert.deepEqual(r.entries.get('e1').flags, ['person_day']);
  assert.equal(r.entries.get('e2').status, 'no_heads'); // nobody assigned, and y has no day of her own to judge it on
  // no rules at all → nothing can be judged
  const none = foodLimitChecks({ rules: [], workDays: [work('w2|d', [person('a', 'Asha', true)])], lines: [line('e9', 'a', 100, ['lunch'], 'w2|d')] });
  assert.equal(none.entries.get('e9').status, 'no_rule');
  assert.equal(none.teamDays[0].status, 'no_rule');
  // a bill with no meal on a work with people and no other check → no_meal
  const noMeal = foodLimitChecks({ rules: [], workDays: [work('w2|d', [person('a', 'Asha', true)])], lines: [line('e8', 'a', 100, [], 'w2|d')] });
  assert.equal(noMeal.entries.get('e8').status, 'no_meal');
});

test('a bill split between two works keeps its worst share', () => {
  const r = foodLimitChecks({
    rules: MEAL_RULES,
    workDays: [work('w1|d', [person('a', 'Asha', true)]), work('w2|d', [person('b', 'Bindu', true)])],
    lines: [
      line('e1', 'a', 200, ['lunch'], 'w1|d', { total: 600 }),
      line('e1', 'a', 400, ['lunch'], 'w2|d', { total: 600 }),
    ],
  });
  const e = r.entries.get('e1');
  assert.equal(e.amount, 600);
  assert.equal(e.meal.workId, 'w2');
  assert.equal(e.meal.over, 150);
  assert.equal(r.teamDays.length, 2); // two leads → two teams
});

test('foodLimitSummary: everyone, and one artist; over pools counted once', () => {
  const r = foodLimitChecks({
    rules: MEAL_RULES,
    workDays: [work('w1|d', [person('a', 'Asha', true), person('b', 'Bindu')]), work('w2|d', [person('c', 'Chitra', true)])],
    lines: [
      line('e1', 'a', 400, ['lunch'], 'w1|d'),
      line('e2', 'b', 300, ['lunch'], 'w1|d'), // the pool: 700 of 500 → over by 200, shared by two bills
      line('e3', 'c', 100, ['snacks'], 'w2|d'),
    ],
  });
  r.entries.set('e4', { expenseId: 'e4', employeeId: 'c', amount: 999, status: 'not_checked', flags: [] }); // rejected
  const all = foodLimitSummary(r);
  assert.equal(all.totals.food, 800);
  assert.equal(all.totals.entries, 3);
  assert.equal(all.totals.entriesOver, 2);
  assert.deepEqual(all.totals.mealOver, { count: 1, amount: 200 });
  assert.equal(all.totals.teamDays.count, 2);
  assert.equal(all.totals.personDays.count, 3);
  assert.equal(all.totals.personDays.avgShare, 266.67); // (350 + 350 + 100) / 3, to the paisa
  assert.equal(all.teamDays[0].peopleIds, undefined);
  const chitra = foodLimitSummary(r, 'c');
  assert.equal(chitra.totals.food, 100);
  assert.equal(chitra.totals.entriesOver, 0);
  assert.equal(chitra.teamDays.length, 1);
  assert.equal(chitra.personDays.length, 1);
});

test('matchesFoodLimit', () => {
  assert.ok(matchesFoodLimit({ status: 'over' }, 'over'));
  assert.ok(!matchesFoodLimit({ status: 'within' }, 'over'));
  assert.ok(matchesFoodLimit({ status: 'within' }, 'within'));
  for (const s of ['not_placed', 'no_meal', 'no_rule', 'no_heads', 'not_checked']) assert.ok(matchesFoodLimit({ status: s }, 'unchecked'), s);
  assert.ok(!matchesFoodLimit({ status: 'over' }, 'unchecked'));
});

test('validateRule takes a full-day limit', () => {
  const ok = validateRule({ meal: 'full_day', amountPerHead: 780 });
  assert.equal(ok.clean.meal, 'full_day');
  const clash = validateRule({ meal: 'full_day', amountPerHead: 700 }, [{ meal: 'full_day', amountPerHead: 780, active: true }]);
  assert.match(clash.error, /active full-day allowance/);
  assert.match(validateRule({ meal: 'brunch', amountPerHead: 10 }).error, /Choose a meal/);
});
