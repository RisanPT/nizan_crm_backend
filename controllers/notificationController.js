import Notification from '../models/Notification.js';
import Lead from '../models/Lead.js';
import Booking from '../models/Booking.js';
import Collection from '../models/Collection.js';
import Expense from '../models/Expense.js';
import Employee from '../models/Employee.js';
import { LEADERSHIP_ROLES } from '../utils/leadership.js';
import { makeCountsTowardSales } from '../utils/salesRules.js';
import { sweepSalesTargetMidMonth } from '../utils/salesTargetAlerts.js';
import { loadCeoInbox, digestText } from '../services/ceoInbox.js';
import { runMonthlyObjectiveReminders } from '../services/monthlyObjectiveReminders.js';
import { istStart, todayIst } from '../utils/istDate.js';
import { sweepConsultationReminders } from '../utils/consultationNotify.js';
import { sweepClientMedia } from './clientMediaController.js';
import { sweepUploadPages } from './workFootageController.js';
import {
  notify,
  getUserIdsByRoles,
  getSalesLeadIds,
  ADMIN_ROLES,
  NOTIFICATION_TYPES,
} from '../utils/notify.js';

// Admins now see every notification (notify() copies them on all of them), so
// their inbox is no longer narrowed to the month-end summary.

// Cleared notifications are hidden from every inbox query and badge count.
const NOT_CLEARED = { cleared: { $ne: true } };

// Format a stored (UTC) date as IST text for notification bodies, matching how
// the rest of the app renders times to the user.
const fmt = (d) => {
  const ist = new Date(new Date(d).getTime() + 5.5 * 60 * 60 * 1000);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  let h = ist.getUTCHours();
  const m = ist.getUTCMinutes();
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12;
  if (h === 0) h = 12;
  return `${ist.getUTCDate()} ${months[ist.getUTCMonth()]}, ${h}:${String(m).padStart(2, '0')} ${ap}`;
};

// Time-based follow-up notifications (due today / missed) have no user action to
// hang off, so we generate them lazily whenever notifications are fetched. The
// sweep is global and throttled in-memory so many polling clients don't each pay
// for it, and `dedupe` guarantees the same scheduled follow-up is never
// announced twice.
let lastSweepAt = 0;
const SWEEP_INTERVAL_MS = 60 * 1000;

const sweepFollowUps = async () => {
  const nowMs = Date.now();
  if (nowMs - lastSweepAt < SWEEP_INTERVAL_MS) return;
  lastSweepAt = nowMs;

  try {
    const now = new Date();
    const startToday = new Date(now);
    startToday.setHours(0, 0, 0, 0);
    const endToday = new Date(now);
    endToday.setHours(23, 59, 59, 999);
    // Don't resurface follow-ups older than 30 days — keeps the inbox relevant.
    const windowStart = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const leads = await Lead.find({
      status: 'Follow-up',
      followUpDate: { $gte: windowStart, $lte: endToday },
    })
      .select('_id name assignedTo followUpDate')
      .limit(500);

    if (leads.length === 0) return;
    const managerAdminIds = await getSalesLeadIds();

    for (const lead of leads) {
      const fu = lead.followUpDate;
      if (!fu) continue;
      const assigned = lead.assignedTo ? [lead.assignedTo] : [];

      if (fu < now) {
        // Missed: notify the assigned executive AND managers/admins.
        await notify({
          recipients: [...assigned, ...managerAdminIds],
          type: NOTIFICATION_TYPES.FOLLOWUP_MISSED,
          title: 'Missed follow-up',
          body: `Follow-up for ${lead.name} was missed (was due ${fmt(fu)}).`,
          leadId: lead._id,
          forDate: fu,
          dedupe: true,
        });
      } else if (fu >= startToday) {
        // Due later today: remind the assigned executive.
        await notify({
          recipients: assigned,
          type: NOTIFICATION_TYPES.FOLLOWUP_DUE,
          title: 'Follow-up due today',
          body: `You have a follow-up for ${lead.name} today at ${fmt(fu)}.`,
          leadId: lead._id,
          forDate: fu,
          dedupe: true,
        });
      }
    }
  } catch (err) {
    console.error('sweepFollowUps failed:', err.message);
  }
};

// ── Month-end summary for stakeholders (admins) ─────────────────────────────
// Admins (who also get every operational notification) and the CEO receive,
// once a calendar month closes we post them a single
// summary of the month just ended — deduped by period so it's created exactly
// once. Generated lazily on notification fetch and throttled so many polling
// clients don't each recompute it.
let lastMonthEndCheckAt = 0;
const MONTH_END_CHECK_MS = 60 * 60 * 1000; // hourly is more than enough

const _inr = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;

// ({ force: true } skips the hourly throttle — for tests)
export const sweepMonthEndSummary = async ({ force = false } = {}) => {
  const nowMs = Date.now();
  if (!force && nowMs - lastMonthEndCheckAt < MONTH_END_CHECK_MS) return;
  lastMonthEndCheckAt = nowMs;

  try {
    // the CEO and the Executive Director get it too — on top of their own daily digest, not instead of it
    const admins = await getUserIdsByRoles([...ADMIN_ROLES, ...LEADERSHIP_ROLES]);
    if (admins.length === 0) return;

    // The calendar month that just ended.
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0, 0);
    const end = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);
    const periodKey = new Date(Date.UTC(start.getFullYear(), start.getMonth(), 1));

    // One summary per month PER PERSON: someone added later (a second leader, a new admin) still gets this month's, and nobody
    // gets it twice. Bail before the heavy sums when everybody already has it.
    const already = new Set(
      (await Notification.distinct('recipient', { type: NOTIFICATION_TYPES.MONTH_END_SUMMARY, forDate: periodKey })).map(String),
    );
    const missing = admins.filter((id) => !already.has(String(id)));
    if (missing.length === 0) return;

    const [bookings, collections, expenses] = await Promise.all([
      Booking.find({ bookingDate: { $gte: start, $lte: end } }).select('totalPrice status createdBy').lean(),
      Collection.find({ date: { $gte: start, $lte: end } }).select('amount').lean(),
      Expense.find({ date: { $gte: start, $lte: end } }).select('amount').lean(),
    ]);

    const cancelled = new Set(['cancelled', 'rejected']);
    const active = bookings.filter((b) => !cancelled.has(String(b.status || '').toLowerCase()));
    // Bookings entered by users excluded from sales totals add no sales.
    const countsTowardSales = await makeCountsTowardSales();
    const revenue = active.reduce((s, b) => s + (countsTowardSales(b) ? b.totalPrice || 0 : 0), 0);
    const collected = collections.reduce((s, c) => s + (c.amount || 0), 0);
    const spent = expenses.reduce((s, e) => s + (e.amount || 0), 0);

    const months = ['January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December'];
    const label = `${months[start.getMonth()]} ${start.getFullYear()}`;

    await notify({
      recipients: missing,
      type: NOTIFICATION_TYPES.MONTH_END_SUMMARY,
      title: `${label} month-end summary`,
      body: `Sales ${_inr(revenue)} across ${active.length} works · Collected ${_inr(collected)} · Expenses ${_inr(spent)}.`,
      link: '/reports/analyst',
      forDate: periodKey,
      dedupe: true,
    });
  } catch (err) {
    console.error('sweepMonthEndSummary failed:', err.message);
  }
};

// ── The leadership's daily digest ────────────────────────────────────────────
// Once a day per person (the first fetch of the day creates it, like the month-end summary): how many things need the CEO's /
// Executive Director's decision and how many approvals are waiting with the team, the oldest for how long. Nothing to report = no
// notification. A leader added later in the day still gets that day's; nobody gets it twice.
let lastCeoDigestCheckAt = 0;
const CEO_DIGEST_CHECK_MS = 30 * 60 * 1000;

// ({ force: true } skips the 30-minute throttle — for tests)
export const sweepCeoDigest = async ({ force = false } = {}) => {
  const nowMs = Date.now();
  if (!force && nowMs - lastCeoDigestCheckAt < CEO_DIGEST_CHECK_MS) return;
  lastCeoDigestCheckAt = nowMs;

  try {
    const leaders = await getUserIdsByRoles(LEADERSHIP_ROLES);
    if (leaders.length === 0) return;

    const day = istStart(todayIst());
    const already = new Set((await Notification.distinct('recipient', { type: NOTIFICATION_TYPES.CEO_DIGEST, forDate: day })).map(String));
    const missing = leaders.filter((id) => !already.has(String(id)));
    if (missing.length === 0) return;

    const body = digestText(await loadCeoInbox());
    if (!body) return;
    await notify({
      recipients: missing,
      type: NOTIFICATION_TYPES.CEO_DIGEST,
      title: 'Your day at a glance',
      body,
      link: '/ceo',
      forDate: day,
      dedupe: true,
    });
  } catch (err) {
    console.error('sweepCeoDigest failed:', err.message);
  }
};

// ── Monthly objectives: "set this month's" and "close out last month" for department heads ─────────────────
let lastMonthlyObjectivesAt = 0;
const MONTHLY_OBJECTIVES_CHECK_MS = 60 * 60 * 1000; // hourly is plenty; each head gets at most one of each a month (deduped in the DB)

const sweepMonthlyObjectives = async () => {
  const nowMs = Date.now();
  if (nowMs - lastMonthlyObjectivesAt < MONTHLY_OBJECTIVES_CHECK_MS) return;
  lastMonthlyObjectivesAt = nowMs;
  try {
    await runMonthlyObjectiveReminders();
  } catch (err) {
    console.error('sweepMonthlyObjectives failed:', err.message);
  }
};

// ── Probation ending → HR (2026-11-26) ─────────────────────────────────────
// Nothing used to move anyone out of probation or remind HR. Once a day-ish,
// every active employee still on probation whose end date is within 7 days (or
// already passed in the last 30) gets ONE reminder to the HR logins, deduped by
// (type, link to the staff record, end date).
let lastProbationCheckAt = 0;
const PROBATION_CHECK_MS = 60 * 60 * 1000;

const sweepProbationEnding = async () => {
  const nowMs = Date.now();
  if (nowMs - lastProbationCheckAt < PROBATION_CHECK_MS) return;
  lastProbationCheckAt = nowMs;
  try {
    const now = new Date();
    const soon = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const since = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const due = await Employee.find({
      status: 'active',
      employmentStatus: 'probation',
      probationEndDate: { $gte: since, $lte: soon },
    }).select('name department probationEndDate').limit(200).lean();
    if (due.length === 0) return;
    const hr = await getUserIdsByRoles(['hr']);
    if (hr.length === 0) return;
    for (const e of due) {
      const link = `/staff/${e._id}`;
      if (await Notification.exists({ type: NOTIFICATION_TYPES.PROBATION_ENDING, link, forDate: e.probationEndDate })) continue;
      const ended = e.probationEndDate < now;
      await notify({
        recipients: hr,
        type: NOTIFICATION_TYPES.PROBATION_ENDING,
        title: ended ? `Probation over: ${e.name}` : `Probation ending: ${e.name}`,
        body: `${e.department ? `${e.department} · ` : ''}${ended ? 'ended' : 'ends'} ${fmt(e.probationEndDate).split(',')[0]}. Confirm the employee or extend probation.`,
        link,
        forDate: e.probationEndDate,
      });
    }
  } catch (err) {
    console.error('sweepProbationEnding failed:', err.message);
  }
};

export const getNotifications = async (req, res) => {
  try {
    await sweepFollowUps();
    await sweepProbationEnding();
    await sweepMonthEndSummary();
    await sweepCeoDigest();
    await sweepMonthlyObjectives();
    await sweepSalesTargetMidMonth();
    await sweepConsultationReminders();
    // the brides' own photos / videos: their folders read now and then, Marketing told (not waited for — Dropbox can be slow)
    sweepClientMedia().catch(() => {});
    sweepUploadPages().catch(() => {});

    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 30;
    const skip = (page - 1) * limit;

    const filter = { recipient: req.user._id, ...NOT_CLEARED };
    if (req.query.unread === 'true') filter.read = false;

    const [items, totalItems, unreadCount] = await Promise.all([
      Notification.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('leadId', 'name')
        .populate('createdBy', 'name'),
      Notification.countDocuments(filter),
      Notification.countDocuments({
        recipient: req.user._id,
        read: false,
        ...NOT_CLEARED,
      }),
    ]);

    res.json({
      items,
      totalItems,
      totalPages: Math.ceil(totalItems / limit),
      page,
      limit,
      unreadCount,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const getUnreadCount = async (req, res) => {
  try {
    const count = await Notification.countDocuments({
      recipient: req.user._id,
      read: false,
      ...NOT_CLEARED,
    });
    res.json({ count });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const markRead = async (req, res) => {
  try {
    const n = await Notification.findOneAndUpdate(
      { _id: req.params.id, recipient: req.user._id },
      { read: true, readAt: new Date() },
      { new: true }
    );
    if (!n) return res.status(404).json({ message: 'Notification not found' });
    res.json(n);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const markAllRead = async (req, res) => {
  try {
    const result = await Notification.updateMany(
      { recipient: req.user._id, read: false },
      { read: true, readAt: new Date() }
    );
    res.json({
      message: 'All notifications marked as read',
      modifiedCount: result.modifiedCount,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// Clear (dismiss) one notification from the caller's inbox. Also marks it read
// so it can never count towards a badge again.
export const clearOne = async (req, res) => {
  try {
    const now = new Date();
    const n = await Notification.findOneAndUpdate(
      { _id: req.params.id, recipient: req.user._id },
      { cleared: true, clearedAt: now, read: true, readAt: now },
      { new: true }
    );
    if (!n) return res.status(404).json({ message: 'Notification not found' });
    res.json({ message: 'Notification cleared' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// Clear every notification in the caller's inbox. Soft-clears (see the
// `cleared` field on the model) so time-based sweeps don't re-create them.
export const clearAll = async (req, res) => {
  try {
    const now = new Date();
    // Stamp readAt only on the ones that were still unread.
    await Notification.updateMany(
      { recipient: req.user._id, read: false },
      { read: true, readAt: now }
    );
    const result = await Notification.updateMany(
      { recipient: req.user._id, ...NOT_CLEARED },
      { cleared: true, clearedAt: now }
    );
    res.json({
      message: 'All notifications cleared',
      clearedCount: result.modifiedCount,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};
