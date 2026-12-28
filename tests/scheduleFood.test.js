// Food by schedule (utils/scheduleFood.js) against the user's own Excel, "Team N 27 to 31 December Schedule and Food Cost": its 49
// job rows go in, and its Per Person and By Date sheets must come out to the rupee.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  foodForJobs, summarise, workRows, jobNote, mealsEarned, minutesOf, validateFoodRules, cleanFoodRules, DEFAULT_FOOD_RULES, mealTime, foodPlan,
  forecastFood, FORECAST_PEOPLE,
} from '../utils/scheduleFood.js';

// The Excel's Rules sheet: Breakfast 250, Lunch 250, Snack 100, Dinner 280 a head.
const RATES = [
  { meal: 'breakfast', amountPerHead: 250 },
  { meal: 'lunch', amountPerHead: 250 },
  { meal: 'snacks', amountPerHead: 100 },
  { meal: 'dinner', amountPerHead: 280 },
];

// The Excel's Job Entries: person, December day, start, end, booking ID, role, the Excel's own total for the row.
// A row whose role is only "Trial" is the bride's trial artist, not on the work (the app's trialOnly).
const EXCEL_JOBS = [
  ['Fathima Nihala', '27', '01:30', '05:00', '2611234566', 'Trial, Makeup', 250],
  ['Megha M', '27', '01:30', '05:00', '2611234566', 'Trial, Hair', 250],
  ['Anaswara', '27', '03:30', '07:30', '2605293905', 'Hair', 250],
  ['Sandra', '27', '03:30', '07:30', '2605293905', 'Makeup', 250],
  ['Anjali TK', '27', '04:00', '08:00', '2610082465', 'Hair', 250],
  ['Fayiza Irfana BI', '27', '04:00', '08:00', '2610082465', 'Makeup', 250],
  ['Meharban', '27', '04:00', '08:00', '2610082465', 'Makeup', 250],
  ['Fidha', '27', '05:00', '10:00', '2611095982', 'Makeup', 250],
  ['Malu PS', '27', '05:00', '10:00', '2611095982', 'Hair', 250],
  ['Anagha', '27', '05:30', '09:30', '2610229918', 'Makeup', 250],
  ['Anshida', '27', '05:30', '09:30', '2610229918', 'Hair', 250],
  ['Fathima Nihala', '27', '07:00', '09:00', '2608177908', 'Makeup', 0],
  ['Megha M', '27', '07:00', '09:00', '2608177908', 'Hair', 0],
  ['Anjali TK', '27', '10:00', '13:00', '2610038823', 'Hair', 250],
  ['Fayiza Irfana BI', '27', '10:00', '13:00', '2610038823', 'Makeup', 250],
  ['Meharban', '27', '10:00', '13:00', '2610038823', 'Makeup', 250],
  ['Anaswara', '27', '11:30', '15:30', '2606259403', 'Hair', 250],
  ['Fathima Nihala', '27', '11:30', '14:00', '2605191916', 'Makeup', 250],
  ['Megha M', '27', '11:30', '14:00', '2605191916', 'Hair', 250],
  ['Sandra', '27', '11:30', '15:30', '2606259403', 'Makeup', 250],
  ['Anagha', '27', '13:30', '17:00', '2612223036', 'Makeup', 100],
  ['Anjali TK', '27', '13:30', '15:30', '2612227730', 'Hair', 0],
  ['Anshida', '27', '13:30', '17:00', '2612223036', 'Hair', 100],
  ['Fayiza Irfana BI', '27', '13:30', '15:30', '2612227730', 'Makeup', 0],
  ['Meharban', '27', '13:30', '15:30', '2612227730', 'Makeup', 0],
  ['Anaswara', '28', '02:00', '06:00', '2606253391', 'Trial', 0],
  ['Sandra', '28', '02:00', '06:00', '2606253391', 'Trial', 0],
  ['Fathima Nihala', '28', '09:00', '12:30', '2612222121', 'Trial', 0],
  ['Megha M', '28', '09:00', '12:30', '2612222121', 'Trial', 0],
  ['Fidha', '28', '09:30', '13:00', '2612221329', 'Makeup', 250],
  ['Malu PS', '28', '09:30', '13:00', '2612221329', 'Hair', 250],
  ['Fidha', '28', '', '', '2607072074', 'Makeup', 0],
  ['Malu PS', '28', '', '', '2607072074', 'Hair', 0],
  ['Anaswara', '30', '09:00', '10:00', '2606259461', 'Trial', 0],
  ['Sandra', '30', '09:00', '10:00', '2606259461', 'Trial', 0],
  ['Fathima Nihala', '31', '00:00', '00:00', '2608206763', 'Makeup', 0],
  ['jasna', '31', '00:00', '00:00', '2608206763', 'Hair', 0],
  ['Megha M', '31', '00:00', '00:00', '2608206763', 'Hair', 0],
  ['Anjali TK', '31', '06:00', '10:00', '2609081893', 'Hair', 250],
  ['Fayiza Irfana BI', '31', '06:00', '10:00', '2609081893', 'Makeup', 250],
  ['Anaswara', '31', '09:00', '10:00', '2604131167', 'Hair', 0],
  ['Anaswara', '31', '09:00', '10:00', '2606116578', 'Hair', 0],
  ['Fathima Nihala', '31', '09:00', '10:00', '2604137632', 'Makeup', 0],
  ['jasna', '31', '09:00', '10:00', '2604137632', 'Hair', 0],
  ['Malu PS', '31', '09:00', '10:00', '2604131167', 'Hair', 0],
  ['Malu PS', '31', '09:00', '10:00', '2606116578', 'Hair', 0],
  ['Megha M', '31', '09:00', '10:00', '2604137632', 'Hair', 0],
  ['Sandra', '31', '09:00', '10:00', '2604131167', 'Makeup', 0],
  ['Sandra', '31', '09:00', '10:00', '2606116578', 'Makeup', 0],
];
const asJobs = () =>
  EXCEL_JOBS.map(([person, d, start, end, bookingId, role]) => ({
    personKey: person.toLowerCase(),
    person,
    day: `2026-12-${d}`,
    start,
    end,
    bookingId,
    bookingNumber: bookingId,
    roles: role,
    status: 'confirmed',
    trialOnly: role === 'Trial',
  }));

test('every job row earns what the Excel says', () => {
  const { jobs } = foodForJobs(asJobs(), { allowances: RATES });
  assert.equal(jobs.length, 49);
  const got = new Map(jobs.map((j) => [`${j.person}|${j.day}|${j.bookingId}`, j.total]));
  for (const [person, d, , , bookingId, , total] of EXCEL_JOBS) {
    assert.equal(got.get(`${person}|2026-12-${d}|${bookingId}`), total, `${person} on ${d} Dec, booking ${bookingId}`);
  }
});

test('Per Person: the Excel to the rupee', () => {
  const { jobs } = foodForJobs(asJobs(), { allowances: RATES });
  const { people, totals } = summarise(jobs);
  const want = {
    Anagha: [250, 0, 100, 0, 350, 2],
    Anaswara: [250, 250, 0, 0, 500, 6],
    'Anjali TK': [500, 250, 0, 0, 750, 4],
    Anshida: [250, 0, 100, 0, 350, 2],
    'Fathima Nihala': [250, 250, 0, 0, 500, 6],
    'Fayiza Irfana BI': [500, 250, 0, 0, 750, 4],
    Fidha: [250, 250, 0, 0, 500, 3],
    jasna: [0, 0, 0, 0, 0, 2],
    'Malu PS': [250, 250, 0, 0, 500, 5],
    'Megha M': [250, 250, 0, 0, 500, 6],
    Meharban: [250, 250, 0, 0, 500, 3],
    Sandra: [250, 250, 0, 0, 500, 6],
  };
  assert.deepEqual(people.map((p) => p.person).sort(), Object.keys(want).sort());
  for (const p of people) {
    assert.deepEqual([p.breakfast, p.lunch, p.snacks, p.dinner, p.total, p.jobs], want[p.person], p.person);
  }
  assert.deepEqual([totals.breakfast, totals.lunch, totals.snacks, totals.dinner, totals.requests, totals.total, totals.jobs], [3250, 2250, 200, 0, 0, 5700, 49]);
});

test('By Date: heads paid for each meal and the cost', () => {
  const { jobs } = foodForJobs(asJobs(), { allowances: RATES });
  const { days } = summarise(jobs);
  const row = (day) => days.find((d) => d.day === day);
  assert.deepEqual(row('2026-12-27').heads, { breakfast: 11, lunch: 7, snacks: 2, dinner: 0 });
  assert.equal(row('2026-12-27').total, 4700);
  assert.deepEqual(row('2026-12-28').heads, { breakfast: 0, lunch: 2, snacks: 0, dinner: 0 });
  assert.equal(row('2026-12-28').total, 500);
  assert.equal(row('2026-12-30').total, 0);
  assert.deepEqual(row('2026-12-31').heads, { breakfast: 2, lunch: 0, snacks: 0, dinner: 0 });
  assert.equal(row('2026-12-31').total, 500);
});

test('the notes say why a row is not paid', () => {
  const { jobs } = foodForJobs(asJobs(), { allowances: RATES });
  const note = (person, d, bookingId) => jobs.find((j) => j.person === person && j.day === `2026-12-${d}` && j.bookingId === bookingId).noteText;
  assert.equal(note('Sandra', '28', '2606253391'), 'Trial artist only: not paid');
  assert.equal(note('Fidha', '28', '2607072074'), 'Time missing: not paid');
  assert.equal(note('jasna', '31', '2608206763'), 'Wrong time: not paid');
  assert.equal(note('Anagha', '27', '2610229918'), 'OK');
  assert.equal(jobNote({ status: 'Postponed', start: '10:00', end: '12:00' }), 'postponed');
});

test('each meal once a person a day — the first work of her day that earns it', () => {
  const jobs = [
    { personKey: 'a', person: 'A', day: '2026-12-27', start: '05:00', end: '07:00', bookingId: 'w1' },
    { personKey: 'a', person: 'A', day: '2026-12-27', start: '03:00', end: '04:00', bookingId: 'w0' }, // earlier: gets the breakfast
    { personKey: 'a', person: 'A', day: '2026-12-28', start: '05:00', end: '07:00', bookingId: 'w2' }, // a new day: breakfast again
  ];
  const { jobs: out } = foodForJobs(jobs, { allowances: RATES });
  const byWork = Object.fromEntries(out.map((j) => [j.bookingId, j.meals.breakfast]));
  assert.deepEqual(byWork, { w0: 250, w1: 0, w2: 250 });
});

test('the meal rules at their edges', () => {
  const r = DEFAULT_FOOD_RULES;
  const m = (s, e) => mealsEarned(minutesOf(s), minutesOf(e), r);
  assert.equal(m('06:00', '08:00').breakfast, true, '06:00 itself is included');
  assert.equal(m('06:01', '08:00').breakfast, false);
  assert.equal(m('10:00', '13:00').lunch, true, 'back at 13:00 exactly: not back before the cut-off → lunch');
  assert.equal(m('10:00', '12:59').lunch, false, 'back before 13:00 eats at the hostel');
  assert.equal(m('13:30', '17:00').lunch, false, 'not out at 13:00 (starts after it) → no lunch');
  assert.equal(m('13:30', '17:00').snacks, true, 'back in 16:00–19:00');
  assert.equal(m('16:00', '21:00').snacks, true, 'starts in 16:00–19:00');
  assert.equal(m('09:00', '15:59').snacks, false);
  assert.equal(m('17:00', '20:00').dinner, true, 'back at 20:00 → dinner');
  assert.equal(m('17:00', '19:59').dinner, false);
});

test('travel minutes move the time back at the hostel', () => {
  const job = [{ personKey: 'a', person: 'A', day: '2026-12-27', start: '10:00', end: '12:30', bookingId: 'w' }];
  assert.equal(foodForJobs(job, { allowances: RATES }).jobs[0].meals.lunch, 0, 'back 12:30: eats at the hostel');
  const late = foodForJobs(job, { allowances: RATES, rules: { ...DEFAULT_FOOD_RULES, travelMinutes: 45 } }).jobs[0];
  assert.equal(late.back, '13:15');
  assert.equal(late.meals.lunch, 250, 'with 45 minutes on the road she is out at 13:00');
});

test('a meal with no rate set is still earned (a head) but paid ₹0, and is listed', () => {
  const job = [{ personKey: 'a', person: 'A', day: '2026-12-27', start: '17:00', end: '21:00', bookingId: 'w' }];
  const { jobs, missingRates } = foodForJobs(job, { allowances: RATES.filter((x) => x.meal !== 'dinner') });
  assert.equal(jobs[0].meals.dinner, 0);
  assert.equal(jobs[0].earned.dinner, true);
  assert.deepEqual(missingRates, [{ meal: 'dinner', day: '2026-12-27' }]);
  assert.equal(summarise(jobs).days[0].heads.dinner, 1);
});

test('approved requests are added to the person and the day', () => {
  const { jobs } = foodForJobs(asJobs(), { allowances: RATES });
  const { people, days, totals } = summarise(jobs, [{ personKey: 'sandra', person: 'Sandra', day: '2026-12-28', amount: 100 }]);
  assert.equal(people.find((p) => p.person === 'Sandra').total, 600);
  assert.equal(days.find((d) => d.day === '2026-12-28').total, 600);
  assert.equal(totals.total, 5800);
});

test('All works: staffing and food cost per work day', () => {
  const { jobs } = foodForJobs(asJobs(), { allowances: RATES });
  const works = [
    { bookingId: '2611234566', day: '2026-12-27', start: '01:30', end: '05:00' },
    { bookingId: '2606253391', day: '2026-12-28', start: '02:00', end: '06:00' },
    { bookingId: '2609307230', day: '2026-12-28', start: '02:30', end: '06:30' },
    { bookingId: '2610082465', day: '2026-12-27', start: '04:00', end: '08:00' },
  ];
  const rows = Object.fromEntries(workRows(works, jobs).map((w) => [w.bookingId, [w.people, w.staffing, w.foodCost]]));
  assert.deepEqual(rows, {
    2611234566: [2, 'assigned', 500],
    2606253391: [2, 'trial_only', 0],
    2609307230: [0, 'not_assigned', 0],
    2610082465: [3, 'assigned', 750],
  });
});

test('the rules Finance types are checked', () => {
  assert.equal(validateFoodRules({ lunchCutoff: '1 PM' }).ok, false);
  assert.equal(validateFoodRules({ travelMinutes: -5 }).ok, false);
  assert.equal(validateFoodRules({ breakfastFrom: '07:00', breakfastUpTo: '06:00' }).ok, false);
  const ok = validateFoodRules({ travelMinutes: '30', dinnerFrom: '21:00' });
  assert.equal(ok.ok, true);
  assert.equal(ok.rules.travelMinutes, 30);
  assert.equal(ok.rules.dinnerFrom, '21:00');
  assert.deepEqual(cleanFoodRules({ lunchCutoff: 'x' }).lunchCutoff, '13:00');
});

test('the food time: after the work (breakfast at its end, lunch at 1 PM or its end, snack and dinner when back)', () => {
  const r = DEFAULT_FOOD_RULES;
  assert.equal(mealTime('breakfast', { start: '05:30', end: '09:30' }, r), '09:30');
  assert.equal(mealTime('lunch', { start: '10:00', end: '13:00' }, r), '13:00');
  assert.equal(mealTime('lunch', { start: '11:30', end: '14:00' }, r), '14:00');
  assert.equal(mealTime('lunch', { start: '10:00', end: '12:40' }, { ...r, travelMinutes: 30 }), '13:00'); // back 13:10: lunch at 1 PM
  assert.equal(mealTime('snacks', { start: '13:30', end: '17:00' }, r), '17:00'); // back in the snack hours
  assert.equal(mealTime('snacks', { start: '17:00', end: '21:00' }, r), '17:00'); // started in them, back after: at the start
  assert.equal(mealTime('dinner', { start: '17:00', end: '21:00' }, r), '21:00');
  assert.equal(mealTime('dinner', { start: '17:00', end: '20:00' }, { ...r, travelMinutes: 45 }), '20:45');
  assert.equal(mealTime('breakfast', { start: '05:00', end: '' }, r), '');
});

test("the food plan: each meal with its time, work, place and people — the Excel's ₹5,700", () => {
  const jobs = asJobs().map((j) => ({ ...j, place: `Place of ${j.bookingId}`, mapUrl: 'https://maps.app.goo.gl/x', client: `Bride ${j.bookingId}` }));
  const { jobs: priced } = foodForJobs(jobs, { allowances: RATES });
  const plan = foodPlan(priced, DEFAULT_FOOD_RULES);
  assert.equal(plan.reduce((s, r) => s + r.amount, 0), 5700);
  assert.equal(plan.reduce((s, r) => s + r.heads, 0), 13 + 9 + 2); // B 13 · L 9 · S 2 · D 0
  const bride6 = plan.find((r) => r.bookingId === '2610229918' && r.meal === 'breakfast');
  assert.deepEqual(
    { day: bride6.day, time: bride6.time, heads: bride6.heads, amount: bride6.amount, place: bride6.place, work: `${bride6.start}–${bride6.end}` },
    { day: '2026-12-27', time: '09:30', heads: 2, amount: 500, place: 'Place of 2610229918', work: '05:30–09:30' },
  );
  assert.deepEqual([...bride6.people].sort(), ['Anagha', 'Anshida']);
  // Anjali TK's third work on the 27th earns nothing new (lunch already paid at Bride 8): no plan row
  assert.equal(plan.some((r) => r.bookingId === '2612227730'), false);
  // the trial artist only (not paid) is never in the plan
  assert.equal(plan.some((r) => r.people.includes('jasna')), false);
  // by day, then time
  for (let i = 1; i < plan.length; i++) {
    const [a, b] = [plan[i - 1], plan[i]];
    assert.ok(a.day < b.day || (a.day === b.day && minutesOf(a.time) <= minutesOf(b.time)), `${a.day} ${a.time} before ${b.day} ${b.time}`);
  }
});

test('the food plan leaves out unpaid rows and keeps a meal with no rate (₹0, so Finance sees it)', () => {
  const jobs = [
    { personKey: 'a', person: 'A', day: '2027-01-03', start: '05:00', end: '09:00', bookingId: 'b1', status: 'confirmed' },
    { personKey: 'b', person: 'B', day: '2027-01-03', start: '05:00', end: '09:00', bookingId: 'b2', status: 'postponed' },
  ];
  const { jobs: priced } = foodForJobs(jobs, { allowances: [] });
  const plan = foodPlan(priced, DEFAULT_FOOD_RULES);
  assert.equal(plan.length, 1);
  assert.deepEqual({ meal: plan[0].meal, time: plan[0].time, amount: plan[0].amount, people: plan[0].people }, { meal: 'breakfast', time: '09:00', amount: 0, people: ['A'] });
});

// ── the forecast: works nobody is assigned to yet, counted with 2 people (the user, 2026-12-28) ─────────────
const open = (over = {}) => ({ bookingId: 'w1', bookingNumber: '1', client: 'Bride', day: '2027-01-10', start: '05:00', end: '13:30', status: 'confirmed', staffing: 'not_assigned', people: 0, foodCost: 0, ...over });
const forecast = (rows, over = {}) => forecastFood(rows, { allowances: RATES, today: '2027-01-05', ...over });

test('a work with no team is counted with the food of 2 people, by the same meal rules', () => {
  assert.equal(FORECAST_PEOPLE, 2);
  const { works, totals, days } = forecast([open()]);
  // out from 05:00 (breakfast), back 13:30 (lunch): 250 + 250 a head
  assert.deepEqual(works[0].forecast.meals, { breakfast: 500, lunch: 500, snacks: 0, dinner: 0 });
  assert.deepEqual(works[0].forecast.heads, { breakfast: 2, lunch: 2, snacks: 0, dinner: 0 });
  assert.equal(works[0].forecast.people, 2);
  assert.equal(works[0].forecast.total, 1000);
  assert.equal(works[0].foodCost, 0, 'what people are due is not touched');
  assert.deepEqual({ works: totals.works, people: totals.people, total: totals.total }, { works: 1, people: 2, total: 1000 });
  assert.equal(days.get('2027-01-10').food, 1000);
});

test('every work has its own 2 people: two works on one day are both counted in full', () => {
  const { totals, days } = forecast([open(), open({ bookingId: 'w2', bookingNumber: '2' })]);
  assert.equal(totals.total, 2000);
  assert.equal(totals.people, 4);
  assert.equal(days.get('2027-01-10').heads.breakfast, 4);
});

test('no forecast for an assigned work, a day already over, a postponed work or a work with no time', () => {
  const rows = [
    open({ bookingId: 'a', staffing: 'assigned', people: 1, foodCost: 250 }),
    open({ bookingId: 'b', day: '2027-01-04' }),
    open({ bookingId: 'c', status: 'postponed' }),
    open({ bookingId: 'd', end: '' }),
    open({ bookingId: 'e', start: '10:00', end: '09:00' }),
    open({ bookingId: 'f', day: '2027-01-05' }), // today counts
    open({ bookingId: 'g', staffing: 'trial_only', people: 1 }), // only the trial artist: nobody is on the work
  ];
  const { works, totals } = forecast(rows);
  const of = Object.fromEntries(works.map((w) => [w.bookingId, w.forecast]));
  assert.equal(of.a, null);
  assert.equal(of.b, null);
  assert.deepEqual([of.c.total, of.c.people, of.c.noteText], [0, 0, 'Postponed: no food']);
  assert.deepEqual([of.d.total, of.d.people, of.d.noteText], [0, 0, 'Time missing: food not known']);
  assert.deepEqual([of.e.total, of.e.noteText], [0, 'Wrong time: food not known']);
  assert.equal(of.f.total, 1000);
  assert.equal(of.g.total, 1000);
  assert.deepEqual({ works: totals.works, noTime: totals.noTime, people: totals.people, total: totals.total }, { works: 2, noTime: 2, people: 4, total: 2000 });
});

test("the forecast uses that day's rate and says which rate is missing", () => {
  const none = forecast([open()], { allowances: RATES.filter((r) => r.meal !== 'lunch') });
  assert.equal(none.works[0].forecast.total, 500);
  assert.deepEqual(none.missingRates, [{ meal: 'lunch', day: '2027-01-10' }]);
});

test('the forecast in the food plan: 2 heads, no names, marked; totals agree everywhere', () => {
  const rows = [open(), open({ bookingId: 'w2', bookingNumber: '2', day: '2027-01-11', start: '16:00', end: '21:00' })];
  const { plan, totals, days, works } = forecast(rows);
  assert.deepEqual(plan.map((r) => [r.day, r.meal, r.time, r.heads, r.amount, r.forecast, r.people.length]), [
    ['2027-01-10', 'breakfast', '13:30', 2, 500, true, 0],
    ['2027-01-10', 'lunch', '13:30', 2, 500, true, 0],
    ['2027-01-11', 'snacks', '16:00', 2, 200, true, 0],
    ['2027-01-11', 'dinner', '21:00', 2, 560, true, 0],
  ]);
  const sum = (list, f) => list.reduce((s, x) => s + f(x), 0);
  assert.equal(totals.total, 1760);
  assert.equal(sum(plan, (r) => r.amount), 1760);
  assert.equal(sum([...days.values()], (d) => d.food), 1760);
  assert.equal(sum(works, (w) => w.forecast.total), 1760);
});

test("the user's Excel has every work assigned: no forecast at all, whatever today is", () => {
  const { jobs } = foodForJobs(asJobs(), { allowances: RATES });
  const works = [...new Map(asJobs().map((j) => [`${j.bookingId}|${j.day}`, { bookingId: j.bookingId, bookingNumber: j.bookingId, day: j.day, start: j.start, end: j.end, status: 'confirmed' }])).values()];
  const rows = workRows(works, jobs).filter((w) => w.staffing === 'assigned');
  assert.equal(forecast(rows, { today: '2026-01-01' }).totals.total, 0);
});
