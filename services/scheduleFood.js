// FOOD BY SCHEDULE — the database side of utils/scheduleFood.js: the works of a date range, the people the CRM put on each work that
// day, their hours, and the result for the Artist Food screen (the user's Excel: Per Person, By Date, All Works, Job Entries, Requests).
import Booking from '../models/Booking.js';
import FoodAllowance from '../models/FoodAllowance.js';
import FoodAmountChange from '../models/FoodAmountChange.js';
import FoodRequest from '../models/FoodRequest.js';
import FoodScheduleRules from '../models/FoodScheduleRules.js';
import { BRIDE_TEAM_FIELDS, loadBrideTeams } from './brideRecord.js';
import { teamLine } from '../utils/brideTeam.js';
import { dayTeamOf, workDaysOf } from '../utils/galleryWorks.js';
import { artistDays, istTime } from '../utils/myWorks.js';
import { addDays, istEnd, istStart, todayIst } from '../utils/istDate.js';
import { cleanFoodRules, foodForJobs, foodPlan, forecastFood, mealRate, summarise, workChecks, workRows, SCHEDULE_MEALS } from '../utils/scheduleFood.js';

/** Bookings that are not works at all (as the calendar: cancelled, lost, or still a request). Postponed works stay — not paid. */
const NOT_WORK = new Set(['cancelled', 'canceled', 'rejected', 'lost', 'draft', 'pending']);
const WORK_FIELDS = `bookingNumber customerName status serviceStart serviceEnd bookingDate selectedDates service bookingItems.selectedDates bookingItems.service bookingItems.packageName bookingItems.startTime bookingItems.endTime bookingItems.timeNotFixed bookingItems.mapUrl address pincode venueGeo district mapUrl dateMaps ${BRIDE_TEAM_FIELDS}`;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const hm = (s) => (HHMM.test(String(s ?? '').trim()) ? String(s).trim() : '');
const idOf = (v) => (v ? String(v._id ?? v) : '');
const lc = (s) => String(s ?? '').trim().toLowerCase();
const label = (s) => {
  const t = String(s ?? '').replace(/_/g, ' ').trim();
  return t ? t[0].toUpperCase() + t.slice(1) : '';
};

export const MAX_RANGE_DAYS = 62;

/** Every day from [from] to [to] (both 'YYYY-MM-DD'). */
export const daysBetween = (from, to) => {
  const out = [];
  for (let d = from; d <= to && out.length <= MAX_RANGE_DAYS; d = addDays(d, 1)) out.push(d);
  return out;
};

/** The work's hours on [day]: the earliest start and latest end of that day's packages (a package's own time wins over the booking's). */
export const workDayTime = (b, day) => {
  const items = Array.isArray(b?.bookingItems) ? b.bookingItems : [];
  const onDay = items.filter((it) => {
    const own = (it?.selectedDates ?? []).map((x) => String(x).slice(0, 10));
    return own.length ? own.includes(day) : true;
  });
  const bookingStart = istTime(b?.serviceStart);
  const bookingEnd = istTime(b?.serviceEnd);
  const lines = onDay.length ? onDay : [{}];
  let start = '';
  let end = '';
  for (const it of lines) {
    if (it?.timeNotFixed) continue;
    const s = hm(it?.startTime) || bookingStart;
    const e = hm(it?.endTime) || bookingEnd;
    if (s && (!start || s < start)) start = s;
    if (e && (!end || e > end)) end = e;
  }
  return { start, end };
};

const onDay = (it, day) => (it?.selectedDates ?? []).map((x) => String(x).slice(0, 10)).includes(day);

/**
 * Where the work is on [day]: { place: 'Kakkanad, Ernakulam' (the venue's area and district from its pincode; else 'PIN 682030'),
 * mapUrl (that day's package's map link, else the day's, else the booking's), address (as typed) }.
 */
export const placeOfDay = (b, day) => {
  const g = b?.venueGeo ?? {};
  const pin = String(g.pincode || b?.pincode || '').trim();
  const parts = [g.area, g.districtName || g.district || b?.district].map((x) => String(x ?? '').trim()).filter(Boolean);
  const place = [...new Set(parts)].join(', ') || (pin ? `PIN ${pin}` : '');
  const item = (b?.bookingItems ?? []).find((it) => onDay(it, day) && String(it?.mapUrl ?? '').trim());
  const maps = b?.dateMaps;
  const dayMap = maps ? (maps instanceof Map ? maps.get(day) : maps[day]) : '';
  const mapUrl = String(item?.mapUrl || dayMap || b?.mapUrl || '').trim();
  return { place, mapUrl, address: String(b?.address ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) };
};

const serviceOn = (b, day) => {
  const items = (b?.bookingItems ?? []).filter((it) => (it?.selectedDates ?? []).map((x) => String(x).slice(0, 10)).includes(day));
  const names = [...new Set(items.map((it) => String(it?.service || it?.packageName || '').trim()).filter(Boolean))];
  return names.length ? names.join(', ') : String(b?.service ?? '').trim();
};

/** "Trial, Makeup" — her parts on the bride's team; the lead / assistant when no part is known. */
const rolesOf = (team, member) => {
  const same = (p) => (member.id ? p.id === member.id : p.name === member.name);
  const out = [];
  for (const [k, word] of [['trial', 'Trial'], ['makeup', 'Makeup'], ['hair', 'Hair'], ['draping', 'Draping']]) {
    if ((team?.[k] ?? []).some(same)) out.push(word);
  }
  if (out.length === 0 || (out.length === 1 && out[0] === 'Trial')) out.push(member.roleType === 'lead' ? 'Lead' : 'Assistant');
  return out.join(', ');
};
const isOutsource = (team, member) =>
  ['trial', 'makeup', 'hair', 'draping', 'others'].some((k) => (team?.[k] ?? []).some((p) => (member.id ? p.id === member.id : p.name === member.name) && p.outsource));

/**
 * The jobs and work days of [bookings] in [from]..[to] (pure but for its inputs; the teams come from loadBrideTeams).
 * → { works: [{ bookingId, bookingNumber, client, service, day, start, end, status, staffLine }], jobs: [...] } — see utils/scheduleFood.js.
 */
export const jobsOf = (bookings, teams, from, to) => {
  const works = [];
  const jobs = [];
  for (const b of bookings ?? []) {
    const bookingId = idOf(b._id);
    const team = teams?.get?.(bookingId) ?? null;
    const status = lc(b.status);
    for (const day of workDaysOf(b).filter((d) => d >= from && d <= to)) {
      const time = workDayTime(b, day);
      const base = { bookingId, bookingNumber: String(b.bookingNumber ?? ''), client: String(b.customerName ?? '').trim(), service: serviceOn(b, day), day, status, ...placeOfDay(b, day) };
      works.push({ ...base, start: time.start, end: time.end, statusLabel: label(b.status), staffLine: teamLine(team) });
      const crew = dayTeamOf(b, day);
      for (const m of crew) {
        const own = m.id ? artistDays(b, m.id).find((x) => x.day === day) : null;
        jobs.push({
          ...base,
          personKey: m.id || `n:${lc(m.name)}`,
          person: String(m.name ?? '').trim(),
          employeeId: m.id || null,
          start: own ? own.start : time.start,
          end: own ? own.end : time.end,
          roles: rolesOf(team, m),
          outsource: isOutsource(team, m),
          lead: m.roleType === 'lead', // marked lead on this day's work (Manage Booking): the Forecast's "team lead" filter
          trialOnly: false,
        });
      }
      // The bride's trial artist who is not on the work that day: listed, not paid (the user's rule, 2026-12-23).
      for (const t of team?.trial ?? []) {
        if (crew.some((m) => (t.id ? m.id === t.id : lc(m.name) === lc(t.name)))) continue;
        jobs.push({ ...base, personKey: t.id || `n:${lc(t.name)}`, person: String(t.name ?? '').trim(), employeeId: t.id || null, start: time.start, end: time.end, roles: 'Trial', outsource: !!t.outsource, lead: false, trialOnly: true });
      }
    }
  }
  return { works, jobs };
};

/** The rules in force (the saved record, else the Excel's defaults). */
export const loadFoodRules = async () => cleanFoodRules((await FoodScheduleRules.findOne({ key: 'default' }).lean()) ?? {});

/** The bookings worked on a day in [from]..[to]. */
export const loadWorks = async (from, to) => {
  const days = daysBetween(from, to);
  const rows = await Booking.find({
    $or: [{ selectedDates: { $in: days } }, { 'bookingItems.selectedDates': { $in: days } }, { serviceStart: { $gte: istStart(from), $lte: istEnd(to) } }],
  })
    .select(WORK_FIELDS)
    .lean();
  return rows.filter((b) => !NOT_WORK.has(lc(b.status)) && workDaysOf(b).some((d) => d >= from && d <= to));
};

const requestJson = (q) => ({
  id: idOf(q._id),
  employeeId: q.employeeId ? idOf(q.employeeId) : null,
  personKey: q.employeeId ? idOf(q.employeeId) : `n:${lc(q.person)}`,
  person: q.person,
  day: q.day,
  meal: q.meal,
  reason: q.reason,
  amount: q.amount,
  status: q.status,
  decisionNote: q.decisionNote || '',
  decidedByName: q.decidedByName || '',
  decidedAt: q.decidedAt || null,
  createdByName: q.createdByName || '',
  createdAt: q.createdAt || null,
});
export { requestJson };

/**
 * Everything the Forecast screen (was "Artist Food") shows for [from]..[to]. The food of works with no team yet is in its own fields
 * (works[].forecast, days[].forecast, totals.forecast, planForecast), never in what a person is due — an older app simply ignores it.
 */
export const scheduleFood = async (from, to, { today = todayIst() } = {}) => {
  const [bookings, rules, allowances, requests, changes] = await Promise.all([
    loadWorks(from, to),
    loadFoodRules(),
    FoodAllowance.find({}).lean(),
    FoodRequest.find({ day: { $gte: from, $lte: to } }).sort({ day: 1, createdAt: 1 }).lean(),
    FoodAmountChange.find({ day: { $gte: from, $lte: to } }).lean(),
  ]);
  const teams = await loadBrideTeams(bookings);
  const { works, jobs } = jobsOf(bookings, teams, from, to);
  const { jobs: priced, missingRates } = foodForJobs(jobs, { rules, allowances, changes });
  const reqs = requests.map(requestJson);
  const sum = summarise(priced, reqs.filter((q) => q.status === 'approved'));
  const forecast = forecastFood(workRows(works, priced), { rules, allowances, today });
  // every day of the range, a quiet one as a row of zeros (the Excel's By Date)
  const byDay = new Map(sum.days.map((d) => [d.day, d]));
  const noHeads = { breakfast: 0, lunch: 0, snacks: 0, dinner: 0 };
  const days = daysBetween(from, to).map((day) => ({
    ...(byDay.get(day) ?? { day, heads: noHeads, food: 0, requests: 0, total: 0 }),
    forecast: forecast.days.get(day) ?? { heads: noHeads, food: 0 },
  }));
  const jobsOfWork = new Map();
  for (const j of priced) jobsOfWork.set(`${j.bookingId}|${j.day}`, [...(jobsOfWork.get(`${j.bookingId}|${j.day}`) ?? []), j]);
  const unpriced = new Map([...missingRates, ...forecast.missingRates].map((r) => [`${r.day}|${SCHEDULE_MEALS.indexOf(r.meal)}`, r]));
  const rates = Object.fromEntries(SCHEDULE_MEALS.map((m) => [m, mealRate(allowances, m, to)]));
  return {
    from,
    to,
    rules,
    rates,
    missingRates: [...unpriced.keys()].sort().map((k) => unpriced.get(k)),
    today,
    works: forecast.works.map((w) => ({ ...w, check: workChecks(w, jobsOfWork.get(`${w.bookingId}|${w.day}`)) })),
    jobs: priced,
    plan: foodPlan(priced, rules),
    planForecast: forecast.plan,
    people: sum.people,
    days,
    totals: { ...sum.totals, requestsWaiting: reqs.filter((q) => q.status === 'pending').length, forecast: forecast.totals },
    requests: reqs,
  };
};
