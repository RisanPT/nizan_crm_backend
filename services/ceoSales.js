// The CEO's sales dashboard — the database side (the rules: utils/ceoSales.js). Company-wide (no territory): whoever may open the CEO
// screen sees the same numbers; the CEO's own filters (place, source, salesperson, event type, priority — utils parseSalesFilter)
// narrow them. Read-only.
import mongoose from 'mongoose';
import Lead from '../models/Lead.js';
import Booking from '../models/Booking.js';
import MonthlyTarget from '../models/MonthlyTarget.js';
import SalesTarget from '../models/SalesTarget.js';
import { makeCountsTowardSales } from '../utils/salesRules.js';
import { addDays, istEnd, istStart, istWeekStart, todayIst } from '../utils/istDate.js';
import { leadDay } from '../utils/marketingLeadStages.js';
import { AUTO_ORIGINS, META_LEAD_BY, isAutoLead, responseOf, responseStats } from '../utils/leadResponse.js';
import { firstActivities, loadResponseSettings } from './leadResponse.js';
import {
  alertsOf,
  bookingMatches,
  byRegionOf,
  bySourceOf,
  chartBuckets,
  countBy,
  eventDaysByMonth,
  filterOptionsOf,
  funnelOf,
  insightsOf,
  isFiltered,
  leadMatches,
  leadTimeOf,
  monthAfter,
  overviewPeriod,
  periodPhraseOf,
  placeOfLead,
  salesSummaryOf,
  salesTotals,
  teamOf,
  waitingQueue,
} from '../utils/ceoSales.js';

const LEAD_CAP = 40000;
const LEAD_FIELDS =
  'source origin createdByName status priority leadDate createdAt enquiryDate enquiryDateKnown eventDate bookingId assignedTo ' +
  'district city region location eventType followUpDate firstContactAt firstContactByName firstContactVia';
const BOOKING_FIELDS =
  'status totalPrice advanceAmount createdAt createdBy region district selectedDates bookingItems.selectedDates serviceStart bookingDate ' +
  'leadId salesPersonId';
const idOf = (v) => (v == null ? '' : String(v._id ?? v));

/** Leads whose day (leadDate, else createdAt) falls in [from, to] (IST days). */
const leadsBetween = (from, to, extra = {}) => {
  const span = { $gte: istStart(from), $lte: istEnd(to) };
  return Lead.find({ ...extra, $or: [{ leadDate: span }, { leadDate: null, createdAt: span }] }).select(LEAD_FIELDS).limit(LEAD_CAP).lean();
};

/** Bookings MADE in [from, to] (createdAt, IST) — the day a sale counts on, as on the Sales EOD and Sales Targets. */
const bookingsMade = (from, to) =>
  Booking.find({ createdAt: { $gte: istStart(from), $lte: istEnd(to) } }).select(BOOKING_FIELDS).limit(50000).lean();

const userNames = async (ids) => {
  const list = [...new Set(ids.filter((id) => mongoose.isValidObjectId(id)))];
  if (!list.length) return new Map();
  const users = await mongoose.model('User').find({ _id: { $in: list } }).select('name').lean();
  return new Map(users.map((u) => [idOf(u), u.name ?? '']));
};

/**
 * [bookings] that pass the filters [f] — each judged with its lead (Booking.leadId) for the place, salesperson, source, event type and
 * priority it may carry. No filter → all of them, untouched.
 */
const filterBookings = async (bookings, f) => {
  if (!isFiltered(f)) return bookings;
  const ids = [...new Set(bookings.map((b) => idOf(b.leadId)).filter((id) => mongoose.isValidObjectId(id)))];
  const leads = ids.length ? await Lead.find({ _id: { $in: ids } }).select(LEAD_FIELDS).lean() : [];
  const byId = new Map(leads.map((l) => [idOf(l._id), l]));
  return bookings.filter((b) => bookingMatches(f, b, byId.get(idOf(b.leadId)) ?? null));
};

/** responseOf for each lead → Map(leadId → response). */
const responsesOf = async (leads, now, settings) => {
  const firsts = await firstActivities(leads.map((l) => l._id));
  return new Map(leads.map((l) => [idOf(l._id), responseOf(l, firsts.get(idOf(l._id)), now, settings)]));
};

/**
 * Overview: today, and the [period] (utils overviewPeriod: this week by default) against the one before it; every figure narrowed
 * by the filters [filter] (utils parseSalesFilter).
 * → { today, weekFrom, period, filtered, asOf, kpis: { newToday, newYesterday, reply: { medianMinutes, withinPct, contacted,
 *     targetMinutes }, waiting: { count, oldestMinutes, late }, alerts }, byPlace, waiting, funnel, sales: { week, lastWeek } }
 * (sales.week / lastWeek = the period / the one before it — the names kept from when it was always the week.)
 */
export const loadCeoSalesOverview = async ({ now = new Date(), filter = null, period = null } = {}) => {
  const today = todayIst();
  const p = period ?? overviewPeriod({}, today);
  const yesterday = addDays(today, -1);
  const replyFrom = addDays(today, -6); // the first-reply median: the last 7 days (a day alone is too few leads)
  const loadFrom = [p.from, replyFrom, yesterday].sort()[0];
  const keep = (l) => leadMatches(filter, l);

  const settings = await loadResponseSettings();
  const since = new Date(now.getTime() - 7 * 86400000);
  const [allLeads, allWaiting, allOpen, current, previous, counts] = await Promise.all([
    leadsBetween(loadFrom, today),
    // came in on their own, still New, nothing stamped — the last 7 days (as the "a new lead is waiting" alert)
    Lead.find({ status: 'New', firstContactAt: null, createdAt: { $gte: since }, $or: [{ origin: { $in: AUTO_ORIGINS } }, { createdByName: META_LEAD_BY }] })
      .select(LEAD_FIELDS)
      .limit(2000)
      .lean(),
    Lead.find({ $or: [{ status: 'Follow-up', followUpDate: { $lt: now } }, { status: 'Pending Lost Approval' }] }).select(LEAD_FIELDS).limit(LEAD_CAP).lean(),
    bookingsMade(p.from, p.to).then((b) => filterBookings(b, filter)),
    bookingsMade(p.prevFrom, p.prevTo).then((b) => filterBookings(b, filter)),
    makeCountsTowardSales(),
  ]);
  const leads = allLeads.filter(keep);
  const waitingLeads = allWaiting.filter(keep);
  const openLeads = allOpen.filter(keep);

  const dayOf = (l) => leadDay(l);
  const inPeriod = leads.filter((l) => dayOf(l) >= p.from && dayOf(l) <= p.to);
  const replyLeads = leads.filter((l) => dayOf(l) >= replyFrom && isAutoLead(l));
  const [replies, waits] = await Promise.all([responsesOf(replyLeads, now, settings), responsesOf(waitingLeads, now, settings)]);
  const stats = responseStats([...replies.values()], settings);
  const waitRows = waitingLeads.map((l) => ({ lead: l, response: waits.get(idOf(l._id)) }));
  const stillWaiting = waitRows.filter((r) => r.response?.state === 'waiting');
  const names = await userNames(stillWaiting.map((r) => idOf(r.lead.assignedTo)));

  return {
    today,
    weekFrom: p.from,
    period: { key: p.key, from: p.from, to: p.to, prevFrom: p.prevFrom, prevTo: p.prevTo, label: p.label, prevLabel: p.prevLabel },
    filtered: isFiltered(filter),
    asOf: now.toISOString(),
    kpis: {
      newToday: leads.filter((l) => dayOf(l) === today).length,
      newYesterday: leads.filter((l) => dayOf(l) === yesterday).length,
      reply: { medianMinutes: stats.medianMinutes, withinPct: stats.withinPct, contacted: stats.contacted, targetMinutes: settings.targetMinutes },
      waiting: {
        count: stillWaiting.length,
        oldestMinutes: stillWaiting.reduce((m, r) => Math.max(m, r.response.waitingMinutes ?? 0), 0),
        late: stillWaiting.filter((r) => r.response.waitingMinutes > settings.targetMinutes).length,
      },
      alerts: alertsOf(openLeads, now),
    },
    byPlace: countBy(inPeriod, placeOfLead, { top: 8 }),
    waiting: waitingQueue(waitRows, { today, targetMinutes: settings.targetMinutes, names, limit: 50 }),
    funnel: funnelOf(inPeriod),
    sales: { week: salesTotals(current, counts), lastWeek: salesTotals(previous, counts) },
  };
};

/**
 * Reports over [from, to] (IST days): leads by source, how far ahead they come, the team; sales by region; and — always from this
 * month on — the event days booked per month (this month + the next 6).
 */
export const loadCeoSalesReports = async ({ from, to, now = new Date(), filter = null }) => {
  const today = todayIst();
  const months = Array.from({ length: 7 }, (_, i) => monthAfter(today, i));
  const evFrom = `${months[0]}-01`;
  const last = months[months.length - 1];
  const evTo = `${last}-${String(new Date(Date.UTC(Number(last.slice(0, 4)), Number(last.slice(5, 7)), 0)).getUTCDate()).padStart(2, '0')}`;

  const settings = await loadResponseSettings();
  const [allLeads, made, upcoming, counts] = await Promise.all([
    leadsBetween(from, to),
    bookingsMade(from, to).then((b) => filterBookings(b, filter)),
    Booking.find({
      $or: [
        { selectedDates: { $gte: evFrom, $lte: `${evTo}￿` } },
        { 'bookingItems.selectedDates': { $gte: evFrom, $lte: `${evTo}￿` } },
        { selectedDates: { $size: 0 }, serviceStart: { $gte: istStart(evFrom), $lte: istEnd(evTo) } },
        { selectedDates: { $size: 0 }, serviceStart: null, bookingDate: { $gte: istStart(evFrom), $lte: istEnd(evTo) } },
      ],
    })
      .select(BOOKING_FIELDS)
      .limit(50000)
      .lean()
      .then((b) => filterBookings(b, filter)),
    makeCountsTowardSales(),
  ]);

  const leads = allLeads.filter((l) => leadMatches(filter, l));
  const auto = leads.filter(isAutoLead);
  const [responses, names] = await Promise.all([responsesOf(auto, now, settings), userNames(leads.map((l) => idOf(l.assignedTo)))]);
  const funnel = funnelOf(leads);
  return {
    from,
    to,
    today,
    filtered: isFiltered(filter),
    totals: { leads: leads.length, booked: funnel.stages[3].count, lost: funnel.lost, ...salesTotals(made, counts) },
    eventDays: eventDaysByMonth(upcoming, months, counts),
    team: teamOf(leads, { responses, names }),
    targetMinutes: settings.targetMinutes,
    bySource: bySourceOf(leads),
    leadTime: leadTimeOf(leads),
    byRegion: byRegionOf(made, counts),
  };
};

/** What the filters can offer: from the last year's leads (utils filterOptionsOf). */
export const loadCeoSalesOptions = async () => {
  const today = todayIst();
  const leads = await leadsBetween(addDays(today, -365), today);
  return filterOptionsOf(leads, await userNames(leads.map((l) => idOf(l.assignedTo))));
};

/**
 * The month's sales target (₹) for IST month 'YYYY-MM': the CEO's monthly revenue target (Monthly Targets), else the salespeople's
 * monthly targets added up (Sales Targets) — 0 when neither is set.
 */
export const monthTarget = async (ym) => {
  const year = Number(ym.slice(0, 4));
  const month = Number(ym.slice(5, 7));
  const plan = await MonthlyTarget.findOne({ year, month }).select('revenueTarget').lean();
  if (Number(plan?.revenueTarget) > 0) return Number(plan.revenueTarget);
  const rows = await SalesTarget.find({ year, month }).select('salesTarget').lean();
  return rows.reduce((t, r) => t + (Number(r.salesTarget) || 0), 0);
};

/**
 * The Overview after the user's mockup (2026-12-08): leads today, leads / conversions / revenue in the [period] against the one
 * before, the chart's columns (weeks of a month, days of a week…), revenue today / this week / this month, the four lead sources,
 * the month's target and a few sentences — all narrowed by the CEO's [filter]. The month's target is the company's, so it is left
 * out while a filter is on.
 */
export const loadCeoSalesSummary = async ({ now = new Date(), filter = null, period = null } = {}) => {
  const today = todayIst();
  const p = period ?? overviewPeriod({ period: 'month' }, today);
  const buckets = chartBuckets(p, today);
  const from = [p.prevFrom, buckets[0]?.from ?? p.from, addDays(istWeekStart(today), -7), `${monthAfter(today, -1)}-01`, addDays(today, -1)].sort()[0];
  const filtered = isFiltered(filter);
  const monthly = p.key === 'month' || p.key === 'last_month';
  const [allLeads, bookings, counts, target] = await Promise.all([
    leadsBetween(from, today),
    bookingsMade(from, today).then((b) => filterBookings(b, filter)),
    makeCountsTowardSales(),
    monthly && !filtered ? monthTarget(p.from.slice(0, 7)) : 0,
  ]);
  const leads = allLeads.filter((l) => leadMatches(filter, l));
  const summary = salesSummaryOf({ leads, bookings, p, buckets, today, counts, target });
  return {
    today,
    asOf: now.toISOString(),
    filtered,
    period: { key: p.key, from: p.from, to: p.to, prevFrom: p.prevFrom, prevTo: p.prevTo, label: p.label, prevLabel: p.prevLabel },
    chart: { from: buckets[0]?.from ?? p.from, to: buckets[buckets.length - 1]?.to ?? p.to },
    ...summary,
    insights: insightsOf({ kpis: summary.kpis, prevLabel: p.prevLabel, periodPhrase: periodPhraseOf(p.key), target: summary.target, sources: summary.sources }),
  };
};

