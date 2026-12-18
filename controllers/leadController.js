import mongoose from 'mongoose';
import { stampFirstContact } from '../services/leadResponse.js';
import Lead from '../models/Lead.js';
import Booking from '../models/Booking.js';
import Consultation from '../models/Consultation.js';
import StylistClient from '../models/StylistClient.js';
import { postDoc, safePost } from '../services/posting.js';
import { regionScopedMatch } from '../utils/geoScope.js';
import { advancedLeadConditions, demandBy, demandRows, demandWindow, DEMAND_ROWS } from '../utils/leadFilters.js';
import { leadSourceGroup, normalizeLeadSource } from '../utils/marketingLeadStages.js';
import { addDays, istStart, todayIst } from '../utils/istDate.js';
import { worksBetween } from '../utils/crmCare.js';
import { applyLeadGeography } from '../services/leadGeography.js';
import { applyLeadMarkets } from '../services/leadMarkets.js';
import { DERIVED_KEYS } from '../utils/leadGeography.js';
import { applyNotBookedReason, checkLostReason } from '../services/notBookedReason.js';
import {
  notify,
  getUserIdsByRoles,
  getSalesLeadIds,
  NOTIFICATION_TYPES,
} from '../utils/notify.js';

// Roles allowed to approve/reject a lost-lead request. Mirrors
// `kLostReviewerRoles` in the Flutter sales_leads_screen — keep the two in sync.
const LOST_REVIEWER_ROLES = ['admin', 'manager', 'sales_manager', 'regional_manager'];

const isLostReviewer = (role) => LOST_REVIEWER_ROLES.includes(role);

// Last 10 digits of a phone number, for tolerant matching regardless of the
// spaces / +91 prefix a user typed.
const digits = (v) => String(v ?? '').replace(/\D/g, '');
const last10 = (v) => digits(v).slice(-10);

// Matches a stored number ending in these 10 digits whatever its formatting —
// "+91 98765 43210", "98765-43210", "09876543210" all match "9876543210".
const phoneTailRx = (key) => new RegExp(`${key.split('').join('[^0-9]*')}[^0-9]*$`);

/// The first OTHER lead using any of [numbers] as its phone or alternate
/// number (last 10 digits), or null. One mobile number = one lead.
/// (Also used by services/metaLeads.js, so a Meta form never makes a second lead for a number.)
export const findDuplicateLead = async (numbers, excludeId = null) => {
  const keys = [...new Set(numbers.map(last10).filter((k) => k.length === 10))];
  if (keys.length === 0) return null;
  const rx = keys.map(phoneTailRx);
  return Lead.findOne({
    $or: [{ phone: { $in: rx } }, { alternateNumber: { $in: rx } }],
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
  })
    .select('name phone alternateNumber status assignedTo createdByName')
    .populate('assignedTo', 'name')
    .lean();
};

const duplicateResponse = (res, dupe) =>
  res.status(409).json({
    message: `This number already belongs to the lead "${dupe.name}". Open that lead instead of adding a new one.`,
    duplicateId: dupe._id,
    duplicate: {
      id: dupe._id,
      name: dupe.name,
      phone: dupe.phone,
      status: dupe.status,
      owner: dupe.assignedTo?.name ?? dupe.createdByName ?? '',
    },
  });

// Numbers being saved right now — stops a double-tap (two requests at once)
// from creating the same lead twice before either is stored.
const savingNumbers = new Set();

// Fields the client must never set directly — they are owned by the lost
// workflow / server. Stripping them stops a plain create/update from spoofing
// an approval or forging the audit trail.
const SERVER_OWNED = [
  'previousStatus',
  'lostRequestedBy',
  'lostRequestedAt',
  'lostReviewedBy',
  'lostReviewedAt',
  'lostDecision',
  'lostReviewNote',
  'auditLog',
  // Creator is stamped from the authenticated user, never the client.
  'createdBy',
  'createdByName',
  // speed to lead: where it came in from and its first contact are the server's (utils/leadResponse.js)
  'origin',
  'firstContactAt',
  'firstContactBy',
  'firstContactByName',
  'firstContactVia',
  'responseAlertAt',
];

const IST_OFFSET_MS = 330 * 60 * 1000;
/// IST calendar day (YYYY-MM-DD) of an instant, '' for none.
const istDay = (d) =>
  d ? new Date(new Date(d).getTime() + IST_OFFSET_MS).toISOString().slice(0, 10) : '';

/// Move a booking's "booked on" date (createdAt) to [day] (IST), keeping its
/// time of day — same raw write as a booking edit, since Mongoose treats
/// createdAt as immutable. Then resync every linked lead and re-post the
/// sales invoice, exactly as updateBooking does. Returns false if not found.
const moveBookedDate = async (bookingId, day, userId) => {
  const booking = await Booking.findById(bookingId).select('createdAt').lean();
  if (!booking) return false;
  const old = booking.createdAt ? new Date(booking.createdAt) : new Date();
  const timeOfDay = new Date(old.getTime() + IST_OFFSET_MS).toISOString().slice(11, 23);
  const next = new Date(`${day}T${timeOfDay}+05:30`);
  await Booking.collection.updateOne({ _id: booking._id }, { $set: { createdAt: next } });
  await Lead.updateMany({ bookingId: booking._id }, { $set: { bookedDate: next } });
  const fresh = await Booking.findById(booking._id);
  if (fresh) await safePost(() => postDoc('Booking', fresh.toObject(), userId));
  // A verified advance's receipt is dated by the booked date too.
  if (fresh) await safePost(() => postDoc('BookingAdvance', fresh.toObject(), userId));
  return true;
};

const stripServerOwned = (data) => {
  for (const key of SERVER_OWNED) delete data[key];
  return data;
};

const auditEntry = (req, action, note = '') => ({
  action,
  by: req.user?._id ?? null,
  byName: req.user?.name ?? '',
  note,
  at: new Date(),
});

/**
 * The Leads list's source filter: the source picked (Instagram, WhatsApp, Profile Awareness, Meta Ad — or an older spelling, read as
 * its group) → a condition matching every saved spelling counted in that group (2026-12-08: older leads keep their own source), or
 * null for All. WhatsApp also takes the leads saved with no source.
 */
const sourceCondition = async (picked) => {
  if (!picked || picked === 'All') return null;
  const group = leadSourceGroup(String(picked));
  const values = (await Lead.distinct('source')).filter((v) => leadSourceGroup(v) === group);
  return group.key === 'whatsapp' ? { $or: [{ source: { $in: values } }, { source: { $in: [null, ''] } }] } : { source: { $in: values } };
};

/**
 * The Leads list's filter → { query } or { error }: who may see which leads (a salesperson: her own), the salesperson picked, the
 * search, status, source, month (the day the lead came in) and the advanced filters (utils/leadFilters.js). Shared by the list and
 * the "most demanded" view, so both count the same leads. The territory scope (regionScopedMatch) is added by the caller.
 */
const leadListQuery = (user, q = {}) => {
  const { search, status, source, salesperson, month } = q;
  // Every filter is one condition ANDed with the rest — so "Unassigned", the search and the month never overwrite each other's $or.
  const and = [];
  if (user && user.role === 'sales') {
    and.push({ assignedTo: user._id });
  } else if (salesperson && salesperson !== 'All') {
    if (salesperson === 'Unassigned') {
      and.push({ $or: [{ assignedTo: null }, { assignedTo: { $exists: false } }] });
    } else if (mongoose.Types.ObjectId.isValid(salesperson)) {
      // MUST be an ObjectId, not a string: Lead.find/countDocuments auto-cast
      // strings, but Lead.aggregate ($match for the dashboard stat counts) does
      // NOT — a string assignedTo matches zero docs, so the counts stayed 0
      // while the list filtered correctly.
      // Also the leads this person entered (data-entry staff add leads that
      // stay unassigned, so "assigned to" alone showed them nothing).
      const id = new mongoose.Types.ObjectId(salesperson);
      and.push({ $or: [{ assignedTo: id }, { createdBy: id }] });
    }
  }

  if (search) {
    const raw = String(search).trim();
    // Escape regex metacharacters so a query like "+91..." or "(0480)" is treated
    // as literal text, not a (broken) regex — an unescaped leading "+" is an
    // invalid quantifier that made the whole query error out and return nothing.
    const esc = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const or = [
      { name: { $regex: esc, $options: 'i' } },
      { location: { $regex: esc, $options: 'i' } },
      { pincode: { $regex: esc, $options: 'i' } },
      { district: { $regex: esc, $options: 'i' } },
    ];
    // Phone matching is digit-tolerant: strip everything but digits from the
    // query, keep at most the last 10 (drops a typed country code), and allow any
    // non-digit separators between digits so "+91 98765 43210", "98765-43210",
    // "9876543210" and "919876543210" all match each other.
    const d = digits(raw);
    if (d.length >= 3) {
      const tail = d.length > 10 ? d.slice(-10) : d;
      const phoneRx = tail.split('').join('[^0-9]*');
      or.push({ phone: { $regex: phoneRx } });
      or.push({ alternateNumber: { $regex: phoneRx } });
    } else {
      or.push({ phone: { $regex: esc, $options: 'i' } });
      or.push({ alternateNumber: { $regex: esc, $options: 'i' } });
    }
    and.push({ $or: or });
  }

  // the source picked (one of the four — utils/marketingLeadStages.js) matches the older spellings counted in it: sourceCondition
  if (q.sourceCondition) and.push(q.sourceCondition);
  else if (source && source !== 'All') and.push({ source: String(source) });

  if (month && month !== 'All') {
    const [year, monthStr] = String(month).split('-');
    const startDate = new Date(Date.UTC(parseInt(year), parseInt(monthStr) - 1, 1));
    const endDate = new Date(Date.UTC(parseInt(year), parseInt(monthStr), 1));
    and.push({
      $or: [
        { leadDate: { $gte: startDate, $lt: endDate } },
        { leadDate: { $exists: false }, createdAt: { $gte: startDate, $lt: endDate } },
        { leadDate: null, createdAt: { $gte: startDate, $lt: endDate } },
      ],
    });
  }

  // The advanced filters (event dates, priority, event type, place, campaign, budget, booked, follow-up) — utils/leadFilters.js.
  // `priority` may name several ("Hot,Warm"); one name works as before.
  const advanced = advancedLeadConditions(q, { today: todayIst() });
  if (advanced.error) return { error: advanced.error };
  and.push(...advanced.conds);

  const query = and.length ? { $and: and } : {};
  // the status stays a top-level key: the follow-up counts below swap it for their own ({ ...query, status: 'Follow-up' })
  if (status && status !== 'All') query.status = String(status);
  return { query };
};

export const getLeads = async (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const limit = parseInt(req.query.limit) || 20;
  const skip = (page - 1) * limit;

  const built = leadListQuery(req.user, { ...req.query, sourceCondition: await sourceCondition(req.query.source) });
  if (built.error) return res.status(400).json({ message: built.error });
  const { query } = built;

  try {
    // Territory scoping: full-access sees all; a scoped user is limited to the
    // regions their login covers (sales users are already limited to their own
    // leads above — this narrows managers to their region).
    Object.assign(query, await regionScopedMatch(req.user));

    const totalItems = await Lead.countDocuments(query);
    const leads = await Lead.find(query)
      .populate('assignedTo', 'name email role')
      .sort({ leadDate: -1, createdAt: -1 })
      .skip(skip)
      .limit(limit);

    // Calculate accurate stats for the dashboard based on the filtered query
    const statsAgg = await Lead.aggregate([
      { $match: query },
      { 
        $group: { 
          _id: "$status", 
          count: { $sum: 1 } 
        } 
      }
    ]);

    const now = new Date();
    // For missed count, we need to match followUpDate < now AND status not converted/lost
    const missedQuery = { ...query };
    missedQuery.followUpDate = { $lt: now };
    missedQuery.status = { $nin: ['Converted', 'Lost'] };
    const missedCount = await Lead.countDocuments(missedQuery);

    // ── Follow-up management widgets (Today's / Pending / Completed / Overdue) ──
    // Scoped to the same `query` so a Sales Executive only sees their own numbers.
    const startToday = new Date(now);
    startToday.setHours(0, 0, 0, 0);
    const endToday = new Date(now);
    endToday.setHours(23, 59, 59, 999);

    const [todayCount, pendingCount, overdueCount, completedAgg] = await Promise.all([
      // Due at any point today (still open).
      Lead.countDocuments({
        ...query,
        status: 'Follow-up',
        followUpDate: { $gte: startToday, $lte: endToday },
      }),
      // Upcoming / not yet due.
      Lead.countDocuments({
        ...query,
        status: 'Follow-up',
        followUpDate: { $gte: now },
      }),
      // Past due, still on the Follow-up stage.
      Lead.countDocuments({
        ...query,
        status: 'Follow-up',
        followUpDate: { $lt: now },
      }),
      // Sum of actioned follow-ups across the scoped leads.
      Lead.aggregate([
        { $match: query },
        { $group: { _id: null, total: { $sum: { $ifNull: ['$followUpCompletedCount', 0] } } } },
      ]),
    ]);

    // Kept flat (all integer values) because the Flutter PaginatedResponse parses
    // `stats` as Map<String,int> — a nested object would break that cast.
    const stats = {
      New: 0,
      'Follow-up': 0,
      Closed: 0,
      Missed: missedCount,
      followUpsToday: todayCount,
      followUpsPending: pendingCount,
      followUpsCompleted: completedAgg[0]?.total || 0,
      followUpsOverdue: overdueCount,
    };

    statsAgg.forEach(s => {
      if (s._id === 'New') stats.New = s.count;
      else if (s._id === 'Follow-up') stats['Follow-up'] = s.count;
      else if (['Converted', 'Lost'].includes(s._id)) stats.Closed += s.count;
    });

    res.json({
      items: leads,
      totalItems,
      totalPages: Math.ceil(totalItems / limit),
      page,
      limit,
      stats,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// GET /api/leads/clusters?threshold=25
// Surfaces "demand pileups": groups of leads that share the SAME event date
// (`enquiryDate` — the form's "Date Enquired For", shown as "Event Date") AND
// the SAME place (`location`), where the group has reached the threshold.
// Scoped exactly like getLeads: a `sales` user sees only their own leads; a
// manager is narrowed to their region; admins see everything.
/**
 * @route GET /api/leads/demand?by=date|place|month&from&to + the list's filters
 * The MOST DEMANDED event dates (or places, or months): the leads whose "Date Enquired For" falls in [from, to] (default the next 90
 * days), counted per day / place / month, most first — with how many are still open, hot, converted or lost and, per date or month,
 * the places most asked for and the works already booked. A lead whose event date was left at the day it came in (the form's default)
 * has no chosen date: it is left out and counted in `undated`. Same leads as the list: same scope, same filters.
 */
export const getLeadDemand = async (req, res) => {
  const by = demandBy(req.query.by ?? 'date');
  if (!by) return res.status(400).json({ message: 'Show the demand by date, place or month.' });
  const today = todayIst();
  const win = demandWindow(req.query, today);
  if (win.error) return res.status(400).json({ message: win.error });
  // the window sets the event dates: the list's own event-date filter is not applied on top
  const rest = { ...req.query };
  delete rest.eventFrom;
  delete rest.eventTo;
  const built = leadListQuery(req.user, { ...rest, sourceCondition: await sourceCondition(rest.source) });
  if (built.error) return res.status(400).json({ message: built.error });
  try {
    const match = { ...built.query, ...(await regionScopedMatch(req.user)) };
    match.$and = [...(match.$and ?? []), { enquiryDate: { $gte: istStart(win.from), $lt: istStart(addDays(win.to, 1)) } }];
    const IST = 'Asia/Kolkata';
    const closed = ['Converted', 'Lost'];
    const key = by === 'month' ? { $substrCP: ['$_eday', 0, 7] } : by === 'place' ? { $toLower: '$_place' } : '$_eday';
    const [out] = await Lead.aggregate([
      { $match: match },
      {
        $addFields: {
          _eday: { $dateToString: { format: '%Y-%m-%d', date: '$enquiryDate', timezone: IST } },
          _lday: { $dateToString: { format: '%Y-%m-%d', date: { $ifNull: ['$leadDate', '$createdAt'] }, timezone: IST } },
          // the place: the lead's district, else the location typed
          _place: {
            $trim: { input: { $cond: [{ $gt: [{ $strLenCP: { $ifNull: ['$district', ''] } }, 0] }, '$district', { $ifNull: ['$location', ''] }] } },
          },
        },
      },
      {
        $facet: {
          undated: [{ $match: { $expr: { $eq: ['$_eday', '$_lday'] } } }, { $count: 'n' }],
          dated: [{ $match: { $expr: { $ne: ['$_eday', '$_lday'] } } }, { $count: 'n' }],
          noPlace: [{ $match: { $expr: { $and: [{ $ne: ['$_eday', '$_lday'] }, { $eq: ['$_place', ''] }] } } }, { $count: 'n' }],
          // the window as a whole (the summary card): every dated lead, not only the rows shown
          totals: [
            { $match: { $expr: { $ne: ['$_eday', '$_lday'] } } },
            {
              $group: {
                _id: null,
                leads: { $sum: 1 },
                open: { $sum: { $cond: [{ $in: ['$status', closed] }, 0, 1] } },
                hot: { $sum: { $cond: [{ $and: [{ $eq: ['$priority', 'Hot'] }, { $not: [{ $in: ['$status', closed] }] }] }, 1, 0] } },
                converted: { $sum: { $cond: [{ $eq: ['$status', 'Converted'] }, 1, 0] } },
                lost: { $sum: { $cond: [{ $eq: ['$status', 'Lost'] }, 1, 0] } },
              },
            },
          ],
          // how the demand runs through the window (the summary card's line): leads per event day — per month on the Months view
          trend: [
            { $match: { $expr: { $ne: ['$_eday', '$_lday'] } } },
            { $group: { _id: by === 'month' ? { $substrCP: ['$_eday', 0, 7] } : '$_eday', leads: { $sum: 1 } } },
            { $sort: { _id: 1 } },
          ],
          groups: [
            { $match: { $expr: { $and: [{ $ne: ['$_eday', '$_lday'] }, ...(by === 'place' ? [{ $ne: ['$_place', ''] }] : [])] } } },
            {
              $group: {
                _id: key,
                leads: { $sum: 1 },
                open: { $sum: { $cond: [{ $in: ['$status', closed] }, 0, 1] } },
                hot: { $sum: { $cond: [{ $and: [{ $eq: ['$priority', 'Hot'] }, { $not: [{ $in: ['$status', closed] }] }] }, 1, 0] } },
                converted: { $sum: { $cond: [{ $eq: ['$status', 'Converted'] }, 1, 0] } },
                lost: { $sum: { $cond: [{ $eq: ['$status', 'Lost'] }, 1, 0] } },
                place: { $first: '$_place' },
                ...(by === 'place' ? {} : { places: { $push: '$_place' } }),
              },
            },
            { $sort: { leads: -1, _id: 1 } },
            { $limit: DEMAND_ROWS },
          ],
        },
      },
    ]);
    const rows = demandRows(by, out?.groups ?? []);
    // the works already booked on each of those days (or months), and in the whole window: how full, next to how wanted
    let worksInWindow = 0;
    {
      const bookings = await Booking.find({
        status: { $nin: ['cancelled', 'canceled', 'rejected', 'lost', 'draft', 'pending'] },
        $or: [
          { selectedDates: { $elemMatch: { $gte: win.from, $lte: `${win.to}\uffff` } } },
          { 'bookingItems.selectedDates': { $elemMatch: { $gte: win.from, $lte: `${win.to}\uffff` } } },
          { selectedDates: { $size: 0 }, bookingDate: { $gte: istStart(win.from), $lt: istStart(addDays(win.to, 1)) } },
        ],
      })
        .select('status selectedDates bookingItems.selectedDates bookingDate serviceStart')
        .limit(10000)
        .lean();
      const works = new Map();
      for (const { day } of worksBetween(bookings, win.from, win.to)) {
        const k = by === 'month' ? day.slice(0, 7) : day;
        works.set(k, (works.get(k) ?? 0) + 1);
        worksInWindow += 1;
      }
      if (by !== 'place') for (const r of rows) r.works = works.get(r.key) ?? 0;
    }
    const t = out?.totals?.[0] ?? {};
    res.json({
      by,
      from: win.from,
      to: win.to,
      rows,
      dated: out?.dated?.[0]?.n ?? 0,
      undated: out?.undated?.[0]?.n ?? 0,
      totals: { leads: t.leads ?? 0, open: t.open ?? 0, hot: t.hot ?? 0, converted: t.converted ?? 0, lost: t.lost ?? 0, works: worksInWindow },
      trend: (out?.trend ?? []).map((x) => ({ key: String(x._id), leads: x.leads })),
      ...(by === 'place' ? { noPlace: out?.noPlace?.[0]?.n ?? 0 } : {}),
    });
  } catch (err) {
    console.error('[leads] demand failed:', err?.message ?? err);
    res.status(500).json({ message: 'Could not work out the most demanded dates.' });
  }
};

export const getLeadClusters = async (req, res) => {
  try {
    const threshold = Math.max(2, parseInt(req.query.threshold, 10) || 25);

    // Same scope query getLeads builds. regionScopedMatch is aggregate-safe
    // (already used in getLeads' statsAgg); the sales assignedTo is an ObjectId.
    const match = {};
    if (req.user && req.user.role === 'sales') {
      match.assignedTo = req.user._id;
    }
    Object.assign(match, await regionScopedMatch(req.user));

    const clusters = await Lead.aggregate([
      { $match: match },
      {
        $addFields: {
          // Group by the client's requested event date (fallback to createdAt),
          // as a UTC day string — mirrors the month bucketing in getLeads.
          _day: {
            $dateToString: {
              format: '%Y-%m-%d',
              date: { $ifNull: ['$enquiryDate', '$createdAt'] },
            },
          },
          _place: { $toLower: { $trim: { input: { $ifNull: ['$location', ''] } } } },
        },
      },
      { $match: { _place: { $ne: '' } } }, // a lead with no place can't cluster
      {
        $group: {
          _id: { day: '$_day', place: '$_place' },
          count: { $sum: 1 },
          placeLabel: { $first: '$location' }, // original casing for display
          leads: {
            $push: {
              _id: '$_id',
              name: '$name',
              phone: '$phone',
              status: '$status',
              priority: '$priority',
              enquiryDate: '$enquiryDate',
              location: '$location',
              assignedTo: '$assignedTo',
            },
          },
        },
      },
      { $match: { count: { $gte: threshold } } },
      { $sort: { count: -1, '_id.day': 1 } },
    ]);

    res.json({
      threshold,
      clusters: clusters.map((c) => ({
        date: c._id.day,
        place: c.placeLabel,
        count: c.count,
        leads: c.leads,
      })),
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// GET /api/leads/report?period=day|week|month&date=YYYY-MM-DD
// Lead performance for a single day, the week (Mon–Sun) or the calendar month
// around `date`, with a like-for-like previous-period comparison — the marketing
// team's end-of-day / weekly / monthly report. Day buckets use IST (the team's
// day), so "today" matches their clock. Scoped like getLeads.
export const getLeadsReport = async (req, res) => {
  try {
    const period = ['day', 'week', 'month'].includes(String(req.query.period))
      ? req.query.period
      : 'day';
    let anchor = req.query.date ? new Date(req.query.date) : new Date();
    if (Number.isNaN(anchor.getTime())) anchor = new Date();

    const DAY = 24 * 3600 * 1000;
    const IST = 5.5 * 3600 * 1000; // bucket days by IST, not UTC
    const istMidnightUTC = (d) => {
      const s = new Date(d.getTime() + IST);
      return new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate()) - IST);
    };
    const istDowMon0 = (d) => ((new Date(d.getTime() + IST).getUTCDay() + 6) % 7);

    let start, end, prevStart, prevEnd;
    if (period === 'day') {
      start = istMidnightUTC(anchor);
      end = new Date(start.getTime() + DAY);
      prevStart = new Date(start.getTime() - DAY);
      prevEnd = start;
    } else if (period === 'week') {
      start = new Date(istMidnightUTC(anchor).getTime() - istDowMon0(anchor) * DAY);
      end = new Date(start.getTime() + 7 * DAY);
      prevStart = new Date(start.getTime() - 7 * DAY);
      prevEnd = start;
    } else {
      const s = new Date(anchor.getTime() + IST);
      const y = s.getUTCFullYear();
      const m = s.getUTCMonth();
      start = new Date(Date.UTC(y, m, 1) - IST);
      end = new Date(Date.UTC(y, m + 1, 1) - IST);
      prevStart = new Date(Date.UTC(y, m - 1, 1) - IST);
      prevEnd = start;
    }

    // Same visibility rules as getLeads.
    const scope = {};
    if (req.user && req.user.role === 'sales') scope.assignedTo = req.user._id;
    Object.assign(scope, await regionScopedMatch(req.user));

    // "Received" date = leadDate, falling back to createdAt (matches getLeads'
    // month filter), compared in one range via $expr $ifNull.
    const inRange = (from, to) => ({
      ...scope,
      $expr: {
        $and: [
          { $gte: [{ $ifNull: ['$leadDate', '$createdAt'] }, from] },
          { $lt: [{ $ifNull: ['$leadDate', '$createdAt'] }, to] },
        ],
      },
    });

    const now = new Date();
    const [leads, prevLeads, followUpsOverdue] = await Promise.all([
      Lead.find(inRange(start, end))
        .select('leadDate createdAt source status priority followUpDate bookingId createdByName assignedTo')
        .populate('assignedTo', 'name')
        .lean(),
      Lead.find(inRange(prevStart, prevEnd)).select('status bookingId').lean(),
      Lead.countDocuments({ ...scope, status: 'Follow-up', followUpDate: { $lt: now } }),
    ]);

    const isConverted = (l) => l.status === 'Converted' || !!l.bookingId;
    const effMs = (l) => new Date(l.leadDate || l.createdAt).getTime();

    const tally = (arr, keyFn) => {
      const m = new Map();
      for (const x of arr) {
        const k = keyFn(x) || 'Unknown';
        m.set(k, (m.get(k) || 0) + 1);
      }
      return [...m.entries()]
        .map(([key, count]) => ({ key, count }))
        .sort((a, b) => b.count - a.count);
    };
    // the four lead sources (older spellings counted in theirs — utils/marketingLeadStages.js)
    const sourceKey = (l) => leadSourceGroup(l.source).label;

    // Daily series (IST days) across the period.
    const series = [];
    for (let t = start.getTime(); t < end.getTime(); t += DAY) {
      const count = leads.filter((l) => effMs(l) >= t && effMs(l) < t + DAY).length;
      series.push({ date: new Date(t + IST).toISOString().slice(0, 10), count });
    }

    const converted = leads.filter(isConverted).length;

    res.json({
      period,
      from: start,
      to: end,
      prevFrom: prevStart,
      prevTo: prevEnd,
      total: leads.length,
      prevTotal: prevLeads.length,
      converted,
      prevConverted: prevLeads.filter(isConverted).length,
      conversionRate: leads.length ? Math.round((converted / leads.length) * 100) : 0,
      lost: leads.filter((l) => l.status === 'Lost').length,
      bySource: tally(leads, sourceKey),
      byStatus: tally(leads, (l) => l.status || 'New'),
      byPriority: tally(leads, (l) => l.priority || 'Warm'),
      byAddedBy: tally(leads, (l) => (l.createdByName || '').trim() || 'Earlier / unknown'),
      byAssignee: tally(leads, (l) => l.assignedTo?.name || 'Unassigned'),
      followUpsDue: leads.filter(
        (l) => l.status === 'Follow-up' && l.followUpDate &&
          new Date(l.followUpDate) >= start && new Date(l.followUpDate) < end,
      ).length,
      followUpsOverdue,
      series,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const createLead = async (req, res) => {
  try {
    // Store current UTC time — Flutter's .toLocal() converts to IST on the device.
    // Do NOT add a manual IST offset (that would cause double-counting: stored as UTC+5:30,
    // then Flutter adds another +5:30 = displayed as UTC+11).
    const leadData = stripServerOwned({ ...req.body });
    // Old app versions may still send this; duplicates are no longer allowed.
    delete leadData.allowDuplicate;
    // One of the four lead sources only (2026-12-08) — an older spelling an old app sends is saved as its group.
    leadData.source = normalizeLeadSource(leadData.source);
    // Pincode / district → consistent stored geography (the region and names are derived). Country / city and the other
    // marketing details (WhatsApp, e-mail, budget, language, referral, creative) are checked the same way.
    try {
      await applyLeadGeography(leadData);
      await applyLeadMarkets(leadData);
    } catch (err) {
      return res.status(err.status || 500).json({ message: err.message });
    }
    if (req.user && req.user.role === 'sales') {
      leadData.assignedTo = req.user._id;
    }
    // Stamp who entered the lead (server-owned; distinct from assignedTo).
    leadData.createdBy = req.user?._id ?? null;
    leadData.createdByName = req.user?.name ?? '';

    // One mobile number = one lead. Checks BOTH the primary and the alternate
    // number, on either side (a new lead's primary might already exist as
    // someone's alternate), on the last 10 digits whatever the formatting.
    // Checked across ALL leads, not just the caller's.
    const keys = [...new Set([last10(leadData.phone), last10(leadData.alternateNumber)]
      .filter((k) => k.length === 10))];
    if (keys.some((k) => savingNumbers.has(k))) {
      return res.status(409).json({ message: 'This number is already being saved. Please wait a moment.' });
    }
    keys.forEach((k) => savingNumbers.add(k));
    let lead;
    try {
      const dupe = await findDuplicateLead(keys);
      if (dupe) return duplicateResponse(res, dupe);
      lead = await Lead.create({ ...leadData, leadDate: new Date() });
    } finally {
      keys.forEach((k) => savingNumbers.delete(k));
    }

    // Notify managers + admins that a new lead arrived (matrix: New Lead).
    const managerAdminIds = await getSalesLeadIds();
    await notify({
      recipients: managerAdminIds,
      type: NOTIFICATION_TYPES.NEW_LEAD,
      title: 'New lead',
      body: `${lead.name} was added${lead.source ? ` via ${lead.source}` : ''}${req.user?.name ? ` by ${req.user.name}` : ''}.`,
      leadId: lead._id,
      createdBy: req.user?._id ?? null,
      excludeUserId: req.user?._id ?? null,
    });
    // (2026-11-26) Stylists are no longer told about every new enquiry — a
    // sales enquiry is for the sales team. Stylists hear about calls assigned
    // to them and see Royal package bookings in Stylist → Royal Clients.

    res.status(201).json(lead);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const updateLead = async (req, res) => {
  try {
    const leadData = stripServerOwned({ ...req.body });
    if (req.user && req.user.role === 'sales') {
      leadData.assignedTo = req.user._id;
    }

    const existing = await Lead.findById(req.params.id);
    if (!existing) {
      return res.status(404).json({ message: 'Lead not found' });
    }
    // A changed source is one of the four (2026-12-08); an older lead's own source, sent back unchanged, is kept as it was.
    if (leadData.source !== undefined && leadData.source !== existing.source) leadData.source = normalizeLeadSource(leadData.source);

    // Changing a number to one another lead already uses would create a
    // duplicate — refuse it like createLead does.
    const changedNumbers = ['phone', 'alternateNumber']
      .filter((k) => leadData[k] !== undefined && last10(leadData[k]) !== last10(existing[k]))
      .map((k) => leadData[k]);
    if (changedNumbers.length) {
      const dupe = await findDuplicateLead(changedNumbers, existing._id);
      if (dupe) return duplicateResponse(res, dupe);
    }

    // Closing a lead as Lost (or putting it into pending review) must go through
    // the approval workflow so the reason/remarks are captured and audited — a
    // plain edit can't set these states directly.
    if (
      (leadData.status === 'Lost' || leadData.status === 'Pending Lost Approval') &&
      existing.status !== leadData.status
    ) {
      return res.status(400).json({
        message: 'Use the lost-approval workflow to mark a lead Lost.',
      });
    }

    // Once linked to a booking, the booking owns these dates (kept in step by
    // bookingController). A lead-form save re-sends its cached copy, which
    // drifted a day when re-serialised without a timezone — never let that
    // overwrite the booking's values.
    // The booked-on date CAN be corrected from the lead: it is pushed to the
    // booking (whose createdAt it mirrors) after the lead update below. Only a
    // change of IST calendar day counts, so the drifted cached copy is ignored.
    let newBookedDay = null;
    // A link to a booking that was deleted (before deletes unlinked leads) is
    // stale: drop it and its booking-derived event date so the form's dates
    // save like any unconverted lead.
    if (existing.bookingId && !(await Booking.exists({ _id: existing.bookingId }))) {
      leadData.bookingId = null;
      leadData.eventDate = null;
    } else if (existing.bookingId) {
      if (leadData.bookedDate) {
        const d = new Date(leadData.bookedDate);
        if (!Number.isNaN(d.getTime()) && istDay(d) !== istDay(existing.bookedDate)) {
          newBookedDay = istDay(d);
        }
      }
      delete leadData.bookedDate;
      delete leadData.eventDate;
    }

    // A lead linked to a booking takes its address / geography from that booking (kept in step by
    // bookingController), so a lead-form save never rewrites them. An unlinked lead's pincode and
    // district become consistent geography.
    if (existing.bookingId && leadData.bookingId !== null) {
      for (const key of ['pincode', 'districtId', 'geo', ...DERIVED_KEYS]) delete leadData[key];
    } else {
      try {
        await applyLeadGeography(leadData);
      } catch (err) {
        return res.status(err.status || 500).json({ message: err.message });
      }
    }

    // Marketing details belong to the lead whether or not it has a booking: country / city, WhatsApp, e-mail, budget, …
    try {
      await applyLeadMarkets(leadData, existing);
    } catch (err) {
      return res.status(err.status || 500).json({ message: err.message });
    }

    // A lead-form save sends campaignId: null whenever the user couldn't load
    // the campaign list (older app builds, filtered list) — that silently wiped
    // existing attribution. Only clear a tag when the client says so explicitly.
    const clearCampaign = leadData.campaignCleared === true;
    delete leadData.campaignCleared;
    if (!leadData.campaignId && existing.campaignId && !clearCampaign) {
      delete leadData.campaignId;
    }

    // followUpCount / followUpCompletedCount are server-owned — ignore whatever
    // the client sent and derive them from the actual transition.
    delete leadData.followUpCount;
    delete leadData.followUpCompletedCount;

    let followUpScheduled = false; // a new/rescheduled follow-up was saved
    if (leadData.status === 'Follow-up' && leadData.followUpDate) {
      const incoming = new Date(leadData.followUpDate).getTime();
      const previous = existing.followUpDate
        ? new Date(existing.followUpDate).getTime()
        : null;
      if (incoming !== previous) {
        leadData.followUpCount = (existing.followUpCount || 0) + 1;
        followUpScheduled = true;
      }
    }

    // A pending follow-up was actioned when the lead leaves the Follow-up stage
    // while a follow-up date was set on it.
    const followUpCompleted =
      existing.status === 'Follow-up' &&
      !!existing.followUpDate &&
      typeof leadData.status === 'string' &&
      leadData.status !== 'Follow-up';
    if (followUpCompleted) {
      leadData.followUpCompletedCount = (existing.followUpCompletedCount || 0) + 1;
    }

    let lead = await Lead.findByIdAndUpdate(req.params.id, leadData, {
      new: true,
      runValidators: true,
    });
    // Deleted between the existence check above and this update.
    if (!lead) {
      return res.status(404).json({ message: 'Lead not found' });
    }

    // speed to lead: moving a lead out of New is a first contact (stamped once; a lost request is not one)
    if (existing.status === 'New' && typeof leadData.status === 'string' && !['New', 'Lost', 'Pending Lost Approval'].includes(leadData.status)) {
      await stampFirstContact(lead._id, { user: req.user, via: 'status' });
    }

    if (newBookedDay) {
      const synced = await moveBookedDate(existing.bookingId, newBookedDay, req.user?._id || null);
      if (synced) lead = (await Lead.findById(lead._id)) ?? lead;
    }

    // ── Follow-up notifications (matrix: assigned / rescheduled / completed) ──
    if (followUpScheduled && lead.assignedTo) {
      await notify({
        recipients: [lead.assignedTo],
        type: NOTIFICATION_TYPES.FOLLOWUP_ASSIGNED,
        title: 'Follow-up scheduled',
        body: `A follow-up for ${lead.name} is set. Check the lead for details.`,
        leadId: lead._id,
        createdBy: req.user?._id ?? null,
        excludeUserId: req.user?._id ?? null,
      });
    }
    if (followUpCompleted) {
      const managerAdminIds = await getSalesLeadIds();
      await notify({
        recipients: managerAdminIds,
        type: NOTIFICATION_TYPES.FOLLOWUP_COMPLETED,
        title: 'Follow-up completed',
        body: `${lead.name}'s follow-up was actioned (now ${lead.status}).`,
        leadId: lead._id,
        createdBy: req.user?._id ?? null,
        excludeUserId: req.user?._id ?? null,
      });
    }

    res.json(lead);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const deleteLead = async (req, res) => {
  try {
    // A client with consultations (and their notes) is not deleted from under
    // the stylists' calendars — retention rules for that data are still to be
    // agreed, so it is kept until IT removes it deliberately.
    const consultationCount = await Consultation.countDocuments({ leadId: req.params.id });
    if (consultationCount > 0) {
      return res.status(409).json({
        message: `This enquiry has ${consultationCount} consultation record${consultationCount === 1 ? '' : 's'} and cannot be deleted. Cancel the consultations instead, or ask IT to remove the records.`,
      });
    }
    // Nor while a stylist keeps a client file on them.
    if (await StylistClient.exists({ leadId: req.params.id })) {
      return res.status(409).json({
        message: 'This enquiry has a stylist client file and cannot be deleted. Ask IT to remove the client file first.',
      });
    }
    const lead = await Lead.findByIdAndDelete(req.params.id);
    if (!lead) {
      return res.status(404).json({ message: 'Lead not found' });
    }
    res.json({ message: 'Lead deleted successfully' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// Assign all leads that have no assignedTo → a specific user
export const bulkAssignLeads = async (req, res) => {
  try {
    const { userId } = req.body;
    if (!userId) {
      return res.status(400).json({ message: 'userId is required' });
    }
    const result = await Lead.updateMany(
      { $or: [{ assignedTo: null }, { assignedTo: { $exists: false } }] },
      { $set: { assignedTo: userId } }
    );
    res.json({
      message: `${result.modifiedCount} unassigned lead(s) assigned successfully.`,
      modifiedCount: result.modifiedCount,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// A Sales Executive requests marking a lead Lost. Reason + remarks are
// mandatory; competitor + attachment are optional. Executives put the lead into
// 'Pending Lost Approval'; reviewers (managers/admin) close it as Lost outright.
export const requestLostApproval = async (req, res) => {
  try {
    const { reason, remarks, competitorName = '', lostAttachment = '' } = req.body;
    if (!reason || !String(reason).trim()) {
      return res.status(400).json({ message: 'A Lost reason is required.' });
    }
    if (!remarks || !String(remarks).trim()) {
      return res.status(400).json({ message: 'Remarks are required.' });
    }

    // The reason CODE (AI agent step 3): accepted and stored; REQUIRED only while the agent setting requireNotBookedReason is true
    // (default false, so the existing CRM app keeps working). A code that is sent must be a known one.
    const lostReason = await checkLostReason(req.body);
    if (!lostReason.ok) {
      return res.status(400).json({ message: lostReason.errors[0] ?? 'A reason code is required.', errors: lostReason.errors });
    }

    const lead = await Lead.findById(req.params.id);
    if (!lead) {
      return res.status(404).json({ message: 'Lead not found' });
    }
    if (lead.status === 'Lost') {
      return res.status(400).json({ message: 'Lead is already Lost.' });
    }

    await applyLostRequest(lead, req, { reason, remarks, competitorName, lostAttachment, reasonCode: lostReason.value });
    res.json(lead);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// Shared by the outcome dialog (requestLostApproval) and the Lead Details
// activity log (leadActivityController), so every "mark Lost" goes through the
// same approval + notification path. Executives → 'Pending Lost Approval' and
// managers/admins are asked to accept or decline; reviewers close it directly.
export const applyLostRequest = async (
  lead,
  req,
  { reason, remarks, competitorName = '', lostAttachment = '', reasonCode = null },
) => {
  // Remember where the lead was so a rejection can restore it. Don't overwrite
  // it if a request is already pending (keeps the original stage).
  if (lead.status !== 'Pending Lost Approval') {
    lead.previousStatus = lead.status;
  }
  lead.reason = String(reason).trim();
  lead.remarks = String(remarks).trim();
  lead.competitorName = String(competitorName ?? '').trim();
  lead.lostAttachment = String(lostAttachment ?? '').trim();
  lead.lostRequestedBy = req.user?._id ?? null;
  lead.lostRequestedAt = new Date();
  lead.lostDecision = '';
  lead.lostReviewNote = '';
  lead.lostReviewedBy = null;
  lead.lostReviewedAt = null;
  // reasonCode: { code, text } already checked by checkLostReason (null when the caller sent none); the free text stays in `reason`.
  if (reasonCode?.code) {
    applyNotBookedReason(lead, { code: reasonCode.code, text: reasonCode.text || lead.reason }, 'sales', req.user?._id ?? '', req.user?.name ?? '');
  }

  const reviewer = isLostReviewer(req.user?.role);
  if (reviewer) {
    // Managers/admins close it immediately and self-approve for the record.
    lead.status = 'Lost';
    lead.lostDecision = 'approved';
    lead.lostReviewedBy = req.user?._id ?? null;
    lead.lostReviewedAt = new Date();
    lead.auditLog.push(auditEntry(req, 'lost_marked', lead.reason));
  } else {
    lead.status = 'Pending Lost Approval';
    lead.auditLog.push(auditEntry(req, 'lost_requested', lead.reason));
  }

  await lead.save();

  // Matrix: Lost Approval. A pending request pings the reviewers; a direct
  // close by a reviewer is an FYI to the other managers/admins.
  const managerAdminIds = await getSalesLeadIds();
  await notify({
    recipients: managerAdminIds,
    type: NOTIFICATION_TYPES.LOST_REQUESTED,
    title: reviewer ? 'Lead marked Lost' : 'Lost approval requested',
    body: reviewer
      ? `${lead.name} was closed as Lost by ${req.user?.name ?? 'a manager'}.`
      : `${req.user?.name ?? 'A sales executive'} requested to mark ${lead.name} as Lost.`,
    leadId: lead._id,
    createdBy: req.user?._id ?? null,
    excludeUserId: req.user?._id ?? null,
  });

  return lead;
};

// A reviewer approves (→ Lost) or rejects (→ restore previous stage) a pending
// lost request.
export const reviewLostApproval = async (req, res) => {
  try {
    if (!isLostReviewer(req.user?.role)) {
      return res.status(403).json({ message: 'Not authorised to review lost requests.' });
    }
    const { decision, note = '' } = req.body;
    if (!['approved', 'rejected'].includes(decision)) {
      return res.status(400).json({ message: 'decision must be "approved" or "rejected".' });
    }

    const lead = await Lead.findById(req.params.id);
    if (!lead) {
      return res.status(404).json({ message: 'Lead not found' });
    }
    if (lead.status !== 'Pending Lost Approval') {
      return res.status(400).json({ message: 'This lead has no pending lost request.' });
    }

    lead.lostDecision = decision;
    lead.lostReviewNote = String(note ?? '').trim();
    lead.lostReviewedBy = req.user?._id ?? null;
    lead.lostReviewedAt = new Date();

    if (decision === 'approved') {
      lead.status = 'Lost';
      lead.auditLog.push(auditEntry(req, 'lost_approved', lead.lostReviewNote));
    } else {
      // Restore the stage the lead was in before the request (fallback: Contacted).
      lead.status = lead.previousStatus && lead.previousStatus !== 'Pending Lost Approval'
        ? lead.previousStatus
        : 'Contacted';
      lead.auditLog.push(auditEntry(req, 'lost_rejected', lead.lostReviewNote));
    }

    await lead.save();

    // Matrix: Lost Approval Result. Tell the executive who requested it (and
    // keep the other managers/admins informed).
    const managerAdminIds = await getSalesLeadIds();
    const approved = decision === 'approved';
    await notify({
      recipients: [lead.lostRequestedBy, ...managerAdminIds],
      type: NOTIFICATION_TYPES.LOST_RESULT,
      title: approved ? 'Lost request approved' : 'Lost request rejected',
      body: approved
        ? `${lead.name} was approved as Lost and closed.`
        : `The Lost request for ${lead.name} was rejected — it is back to ${lead.status}.`,
      leadId: lead._id,
      createdBy: req.user?._id ?? null,
      excludeUserId: req.user?._id ?? null,
    });

    res.json(lead);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

