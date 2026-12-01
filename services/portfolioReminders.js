// HAND-IN REMINDERS for the artists' portfolio. Every day at 10:00 (IST), for each work day of the last 3 days whose photos and videos
// are not in Dropbox yet (utils/artistPortfolio.js photosDue — nothing uploaded, no folder files, no link handed in), its artists are
// told once (ARTIST_CONTENT_DUE, opening their portfolio), and the Artist Head gets one digest of what is still owed.
// Each reminder is claimed first (models/PortfolioReminder.js), so a restart or a second server never sends it twice.
// Off with PORTFOLIO_REMINDERS=off.
import Booking from '../models/Booking.js';
import User from '../models/User.js';
import WorkFootage from '../models/WorkFootage.js';
import PortfolioReminder from '../models/PortfolioReminder.js';
import { isPortfolioWork, photosDue, PHOTOS_DUE_DAYS } from '../utils/artistPortfolio.js';
import { teamOfBooking } from '../utils/workReview.js';
import { eventDaysOf } from '../utils/crmCare.js';
import { addDays, istDayKey } from '../utils/istDate.js';
import { notify, NOTIFICATION_TYPES } from '../utils/notify.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
export const REMINDER_TIME_MIN = 10 * 60; // 10:00 IST

/** Claim [key] → true the first time only. */
const claim = async (key) => {
  try {
    await PortfolioReminder.create({ key });
    return true;
  } catch (e) {
    if (e?.code === 11000) return false;
    throw e;
  }
};

const dayLabel = (day) => new Date(`${day}T12:00:00+05:30`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });

/**
 * The work days owing their photos and videos on [today]: [{ booking, day, artistIds }] (artists with an employee, no drivers), oldest
 * first.
 */
export const dueWorkDays = async (today) => {
  const from = addDays(today, -PHOTOS_DUE_DAYS);
  const to = addDays(today, -1);
  const bookings = await Booking.find({
    $or: [{ selectedDates: { $elemMatch: { $gte: from, $lte: `${to}￿` } } }, { 'bookingItems.selectedDates': { $elemMatch: { $gte: from, $lte: `${to}￿` } } }],
  })
    .select('customerName service status selectedDates bookingDate serviceStart assignedStaff bookingItems.selectedDates bookingItems.assignedStaff')
    .limit(2000)
    .lean();
  const live = bookings.filter(isPortfolioWork);
  if (!live.length) return [];
  const footage = await WorkFootage.find({ bookingId: { $in: live.map((b) => b._id) } }).select('bookingId day links files').lean();
  const recOf = (b, d) => footage.find((f) => idOf(f.bookingId) === idOf(b) && f.day === d) ?? null;
  const out = [];
  for (const b of live) {
    const artistIds = teamOfBooking(b).map((m) => m.id).filter(Boolean);
    if (!artistIds.length) continue;
    for (const day of eventDaysOf(b)) if (photosDue({ day, today, rec: recOf(b, day) })) out.push({ booking: b, day, artistIds });
  }
  return out.sort((x, y) => x.day.localeCompare(y.day));
};

/** One day's reminders → { workDays, told, digest }. */
export const runPortfolioReminders = async (now = new Date()) => {
  const today = istDayKey(now);
  const due = await dueWorkDays(today);
  let told = 0;
  for (const w of due) {
    if (!(await claim(`${idOf(w.booking)}|${w.day}`))) continue;
    const users = await User.find({ employeeId: { $in: w.artistIds }, role: 'artist', active: { $ne: false } }).select('_id').lean();
    if (!users.length) continue;
    for (const u of users) {
      await notify({
        recipients: [u._id],
        type: NOTIFICATION_TYPES.ARTIST_CONTENT_DUE,
        title: 'Photos and videos due',
        body: `Put the photos and videos of ${w.booking.customerName || 'your work'} (${dayLabel(w.day)}) in Dropbox — open the work in your Portfolio.`,
        bookingId: w.booking._id,
        link: '/portfolio',
        copyAdmins: false, // a personal reminder sent to many: admins are not copied (utils/notify.js)
      });
      told += 1;
    }
  }
  let digest = false;
  if (due.length && (await claim(`head|${today}`))) {
    const heads = await User.find({ active: { $ne: false }, $or: [{ role: 'artist_head' }, { artistHead: true }] }).select('_id').lean();
    if (heads.length) {
      const names = due.slice(0, 5).map((w) => `${w.booking.customerName || 'a work'} (${dayLabel(w.day)})`).join(', ');
      await notify({
        recipients: heads.map((h) => h._id),
        type: NOTIFICATION_TYPES.ARTIST_CONTENT_DUE,
        title: `${due.length} work day${due.length === 1 ? '' : 's'} still owe photos and videos`,
        body: `Not in Dropbox yet: ${names}${due.length > 5 ? ` and ${due.length - 5} more` : ''}. The artists were reminded.`,
        link: '/artist-head/reviews',
      });
      digest = true;
    }
  }
  return { workDays: due.length, told, digest };
};

/** Starts the daily run (10:00 IST, checked every 10 minutes). Safe to call once at boot. */
export const startPortfolioReminders = () => {
  if (String(process.env.PORTFOLIO_REMINDERS || '').toLowerCase() === 'off') {
    console.log('[Portfolio] Hand-in reminders disabled (PORTFOLIO_REMINDERS=off).');
    return null;
  }
  let lastDay = '';
  const tick = async () => {
    try {
      const now = new Date();
      const ist = new Date(now.getTime() + 5.5 * 3600e3);
      const today = ist.toISOString().slice(0, 10);
      const minutes = ist.getUTCHours() * 60 + ist.getUTCMinutes();
      if (lastDay === today || minutes < REMINDER_TIME_MIN) return;
      lastDay = today;
      const r = await runPortfolioReminders(now);
      if (r.workDays) console.log('[Portfolio] Hand-in reminders:', JSON.stringify(r));
    } catch (err) {
      console.error('[Portfolio] Hand-in reminders failed:', err?.message || err);
    }
  };
  const handle = setInterval(tick, 10 * 60 * 1000);
  handle.unref?.();
  return handle;
};
