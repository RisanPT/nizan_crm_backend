// The Leads list's ADVANCED filters and the "most demanded" view (pure — tests/leadFilters.test.js). Every value comes from the query
// string, so each is read as plain text (never an object a client could slip in as a Mongo operator), checked against what it may be,
// and turned into one condition; the caller ANDs them with its own (scope, search, status, month …).
//
// "Event date" is the lead's `enquiryDate` — the form's "Date Enquired For", the day the client wants. It defaults to the day the lead
// is typed in, so a lead whose event date is still that day has NO chosen date: the demand view leaves such leads out (it would
// otherwise rank "today" as the most wanted day of all) and says how many it left out.
import mongoose from 'mongoose';
import { LEAD_PRIORITIES } from '../models/Lead.js';
import { addDays, isDay, istEnd, istStart } from './istDate.js';

export const FOLLOW_UP_STATES = ['overdue', 'today', 'upcoming', 'none'];
export const BOOKED_STATES = ['yes', 'no'];
export const DEMAND_BY = ['date', 'place', 'month'];
export const DEMAND_MAX_DAYS = 731; // two years of event dates at most
export const DEMAND_ROWS = 40;
const MAX_VALUES = 20; // values in one multi-choice filter

const OPEN = { $nin: ['Converted', 'Lost'] };
const text = (v) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const escapeRx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** "Hot,Warm" (or the same key twice) → ['Hot','Warm']: plain words only, at most 20. */
export const listParam = (v) =>
  [...new Set((Array.isArray(v) ? v : [v]).flatMap((x) => text(x).split(',')).map((s) => s.trim()).filter(Boolean))].slice(0, MAX_VALUES);
const exactI = (s) => new RegExp(`^\\s*${escapeRx(s)}\\s*$`, 'i');
const money = (v) => {
  const s = text(v).replace(/[,\s₹]/g, '');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : NaN;
};

/** The day an IST day ends and the next starts (exclusive bound). */
const dayAfter = (day) => istStart(addDays(day, 1));

/**
 * The advanced filters of the Leads list → { conds: [mongo condition…], error }. Unknown values are refused (400), never ignored, so
 * a screen never shows "filtered" leads that were not. [today] is the IST day (for "due today").
 *   eventFrom / eventTo  YYYY-MM-DD — the event date (Date Enquired For), IST days, either end open
 *   priority             Hot,Warm,Nurture,Cold (any of)
 *   eventType            Wedding,Reception … (any of; as typed, any case)
 *   district / city      one name each (any case) — the lead's own district / city
 *   campaign             a campaign id, or "none" (no campaign)
 *   budgetMin/budgetMax  ₹, either end open
 *   booked               yes = converted or linked to a booking; no = not
 *   followUp             overdue | today | upcoming (open follow-ups) | none (no follow-up date)
 */
export const advancedLeadConditions = (q = {}, { now = new Date(), today } = {}) => {
  const conds = [];
  const fail = (error) => ({ conds: [], error });

  const from = text(q.eventFrom);
  const to = text(q.eventTo);
  if ((from && !isDay(from)) || (to && !isDay(to))) return fail('Pick the event dates from the calendar.');
  if (from && to && to < from) return fail('The last event date is before the first.');
  if (from || to) conds.push({ enquiryDate: { ...(from ? { $gte: istStart(from) } : {}), ...(to ? { $lt: dayAfter(to) } : {}) } });

  const priorities = listParam(q.priority).filter((p) => p !== 'All');
  if (priorities.some((p) => !LEAD_PRIORITIES.includes(p))) return fail('Choose the priority from the list.');
  if (priorities.length) conds.push({ priority: { $in: priorities } });

  const types = listParam(q.eventType).filter((t) => t !== 'All');
  if (types.some((t) => t.length > 60)) return fail('Choose the event type from the list.');
  if (types.length) conds.push({ eventType: { $in: types.map(exactI) } });

  const district = text(q.district);
  if (district.length > 80) return fail('Choose the district from the list.');
  if (district) conds.push({ district: exactI(district) });
  const city = text(q.city);
  if (city.length > 80) return fail('Choose the city from the list.');
  if (city) conds.push({ city: exactI(city) });

  const campaign = text(q.campaign);
  if (campaign === 'none') conds.push({ campaignId: null });
  else if (campaign) {
    if (!mongoose.isValidObjectId(campaign)) return fail('Choose the campaign from the list.');
    conds.push({ campaignId: new mongoose.Types.ObjectId(campaign) }); // an ObjectId: the same match also runs in aggregate()
  }

  const min = money(q.budgetMin);
  const max = money(q.budgetMax);
  if (Number.isNaN(min) || Number.isNaN(max)) return fail('The budget must be a number of rupees.');
  if (min != null && max != null && max < min) return fail('The highest budget is below the lowest.');
  if (min != null || max != null) conds.push({ budget: { ...(min != null ? { $gte: min } : {}), ...(max != null ? { $lte: max } : {}) } });

  const booked = text(q.booked);
  if (booked && !BOOKED_STATES.includes(booked)) return fail('Choose booked or not booked.');
  if (booked === 'yes') conds.push({ $or: [{ status: 'Converted' }, { bookingId: { $ne: null } }] });
  if (booked === 'no') conds.push({ status: { $ne: 'Converted' }, bookingId: null });

  const follow = text(q.followUp);
  if (follow && !FOLLOW_UP_STATES.includes(follow)) return fail('Choose a follow-up state from the list.');
  if (follow === 'overdue') conds.push({ status: OPEN, followUpDate: { $lt: now } });
  if (follow === 'upcoming') conds.push({ status: OPEN, followUpDate: { $gte: now } });
  if (follow === 'today') {
    const day = today ?? new Date(now.getTime() + 330 * 60 * 1000).toISOString().slice(0, 10);
    conds.push({ status: OPEN, followUpDate: { $gte: istStart(day), $lte: istEnd(day) } });
  }
  if (follow === 'none') conds.push({ followUpDate: null });

  return { conds, error: null };
};

/**
 * The demand view's window of EVENT dates: from / to (YYYY-MM-DD), by default the next 90 days from [today]; at most two years.
 * → { from, to } or { error }.
 */
export const demandWindow = (q = {}, today) => {
  const from = text(q.from) || today;
  if (!isDay(from)) return { error: 'Pick the dates from the calendar.' };
  const to = text(q.to) || addDays(from, 89);
  if (!isDay(to)) return { error: 'Pick the dates from the calendar.' };
  if (to < from) return { error: 'The end date is before the start date.' };
  if (istStart(to) - istStart(from) > (DEMAND_MAX_DAYS - 1) * 864e5) return { error: 'Choose at most two years of event dates.' };
  return { from, to };
};

/** What the demand rows are grouped by: the event day, the place (district, else the typed location), or the event month. */
export const demandBy = (v) => (DEMAND_BY.includes(text(v)) ? text(v) : null);

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A row's label: "Sat 14 Dec 2026" / "Dec 2026" / the place as typed. */
export const demandLabel = (by, key, place = '') => {
  if (by === 'date' && isDay(key)) {
    const d = new Date(`${key}T12:00:00Z`);
    return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  }
  if (by === 'month' && /^\d{4}-\d{2}$/.test(key)) return `${MONTHS[Number(key.slice(5)) - 1]} ${key.slice(0, 4)}`;
  return place || key;
};

/**
 * The aggregate's groups → the rows, most leads first (then the nearer date / the name), at most [limit]: each with its open, hot,
 * converted and lost counts and, for a date or month, the places most asked for.
 * groups: [{ _id, leads, open, hot, converted, lost, place, places: [string] }]
 */
export const demandRows = (by, groups = [], { limit = DEMAND_ROWS } = {}) =>
  (groups ?? [])
    .filter((g) => g && g._id)
    .map((g) => {
      const counts = new Map();
      for (const p of g.places ?? []) {
        const k = String(p ?? '').trim();
        if (k) counts.set(k.toLowerCase(), { name: counts.get(k.toLowerCase())?.name ?? k, n: (counts.get(k.toLowerCase())?.n ?? 0) + 1 });
      }
      const topPlaces = [...counts.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)).slice(0, 3).map((p) => ({ place: p.name, leads: p.n }));
      return {
        key: String(g._id),
        label: demandLabel(by, String(g._id), g.place ?? ''),
        leads: g.leads ?? 0,
        open: g.open ?? 0,
        hot: g.hot ?? 0,
        converted: g.converted ?? 0,
        lost: g.lost ?? 0,
        ...(by === 'place' ? {} : { topPlaces }),
      };
    })
    .sort((a, b) => b.leads - a.leads || a.key.localeCompare(b.key))
    .slice(0, limit);
