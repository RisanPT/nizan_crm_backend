// HAND-IN REMINDERS for the artists' portfolio. Every day at 10:00 (IST), for each work day of the last 3 days whose photos and videos
// are not in Dropbox yet (utils/artistPortfolio.js photosDue — nothing uploaded, no folder files, no link handed in), its artists are
// told once (ARTIST_CONTENT_DUE, opening their portfolio), and the Artist Head gets one digest of what is still owed.
// Each reminder is claimed first (models/PortfolioReminder.js), so a restart or a second server never sends it twice.
// The same run reminds about STUCK VIDEOS (runStuckVideoReminders, 2026-12-10): one waiting for the Creative Director WAITING_REMIND_DAYS+
// → the CDs (one digest), one sent back SENT_BACK_REMIND_DAYS+ with no new version → its artists — once per video and round.
// Off with PORTFOLIO_REMINDERS=off.
import Booking from '../models/Booking.js';
import PortfolioItem from '../models/PortfolioItem.js';
import User from '../models/User.js';
import WorkFootage from '../models/WorkFootage.js';
import PortfolioReminder from '../models/PortfolioReminder.js';
import PortfolioUpload from '../models/PortfolioUpload.js';
import { dropboxEnabled, revokeSharedLink } from './dropbox.js';
import { isPortfolioWork, photosDue, PHOTOS_DUE_DAYS } from '../utils/artistPortfolio.js';
import { teamOfBooking } from '../utils/workReview.js';
import { eventDaysOf } from '../utils/crmCare.js';
import { addDays, istDayKey } from '../utils/istDate.js';
import { ADMIN_ROLES, getUserIdsByRoles, notify, NOTIFICATION_TYPES } from '../utils/notify.js';
import { REELS_LINK, SENT_BACK_REMIND_DAYS, SUBMISSIONS_LINK, WAITING_REMIND_DAYS, sentBackReminderNotice, waitingDigestNotice } from '../utils/portfolioSubmission.js';
import { creativeDirectorIds, creditedUserIds } from './portfolioSubmission.js';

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

const DAY_MS = 86400e3;
const STUCK_LIST_MAX = 200;
const timeKey = (at) => (at ? new Date(at).getTime() : 0);

/**
 * Stuck videos on [now] → { waiting, cdTold, sentBack, artistsTold }. A video waiting for the Creative Director WAITING_REMIND_DAYS+
 * days: the CDs get one notice listing every video waiting that long (admin when there is no CD) — sent when at least one of them was
 * not in a reminder yet. A video sent back SENT_BACK_REMIND_DAYS+ days with no new version: its artists are told. Once per video and
 * round (the key is its sent / sent-back moment: a new version, sent back again, is a new round).
 */
export const runStuckVideoReminders = async (now = new Date()) => {
  const waitingSince = new Date(now.getTime() - WAITING_REMIND_DAYS * DAY_MS);
  const sentBackSince = new Date(now.getTime() - SENT_BACK_REMIND_DAYS * DAY_MS);
  const [waiting, returned] = await Promise.all([
    PortfolioItem.find({ status: 'submitted', submittedAt: { $ne: null, $lte: waitingSince } })
      .sort({ submittedAt: 1 })
      .limit(STUCK_LIST_MAX)
      .select('bookingId title submittedAt artistIds')
      .lean(),
    PortfolioItem.find({ status: 'returned', 'sentBack.at': { $ne: null, $lte: sentBackSince } })
      .sort({ 'sentBack.at': 1 })
      .limit(STUCK_LIST_MAX)
      .select('bookingId title workDay artistIds sentBack')
      .lean(),
  ]);
  const ids = [...new Set([...waiting, ...returned].map((i) => idOf(i.bookingId)))];
  const works = new Map((ids.length ? await Booking.find({ _id: { $in: ids } }).select('bookingNumber customerName').lean() : []).map((b) => [idOf(b), b]));

  // the Creative Directors: one notice, when a video joined the ones waiting too long
  let fresh = 0;
  for (const it of waiting) if (await claim(`stuck-cd|${idOf(it)}|${timeKey(it.submittedAt)}`)) fresh += 1;
  let cdTold = 0;
  if (fresh) {
    let recipients = await creativeDirectorIds();
    if (!recipients.length) recipients = (await getUserIdsByRoles(ADMIN_ROLES)).map(idOf);
    else {
      // a video every Creative Director worked on herself: none of them decides it — admin is chased too (2026-12-17)
      const cds = (await User.find({ _id: { $in: recipients } }).select('employeeId').lean()).map((u) => idOf(u.employeeId));
      const onIt = (it, emp) => !!emp && (it.artistIds ?? []).some((a) => idOf(a) === emp);
      if (waiting.some((it) => cds.every((emp) => onIt(it, emp)))) recipients = [...new Set([...recipients, ...(await getUserIdsByRoles(ADMIN_ROLES)).map(idOf)])];
    }
    const notice = waitingDigestNotice({
      items: waiting.map((it) => ({ client: works.get(idOf(it.bookingId))?.customerName ?? '', title: it.title ?? '', since: it.submittedAt })),
      total: waiting.length,
    });
    if (recipients.length) {
      await notify({ recipients, type: NOTIFICATION_TYPES.PORTFOLIO_SUBMITTED, title: notice.title, body: notice.body, link: SUBMISSIONS_LINK, copyAdmins: false });
      cdTold = recipients.length;
    }
  }

  // the artists: each video sent back to them and still waiting for its new version
  let artistsTold = 0;
  for (const it of returned) {
    if (!(await claim(`stuck-artist|${idOf(it)}|${timeKey(it.sentBack?.at)}`))) continue;
    const recipients = await creditedUserIds(it);
    if (!recipients.length) continue;
    const notice = sentBackReminderNotice({ sentBack: it.sentBack, title: it.title ?? '', work: works.get(idOf(it.bookingId)), day: it.workDay ?? '', now });
    await notify({
      recipients,
      type: NOTIFICATION_TYPES.PORTFOLIO_SENT_BACK,
      title: notice.title,
      body: notice.body,
      link: REELS_LINK,
      bookingId: it.bookingId ?? null,
      copyAdmins: false, // a personal reminder: admins are not copied (utils/notify.js)
    });
    artistsTold += recipients.length;
  }
  return { waiting: waiting.length, cdTold, sentBack: returned.length, artistsTold };
};

/**
 * An edited video an artist sent into Dropbox but never submitted (she closed the sheet, the send was refused) has a shared link no one
 * will use: a day later its link is closed (2026-12-17). The file stays in the work's Edited folder; its upload record is let go. Never
 * throws; → how many were closed.
 */
export const closeUnsentEdits = async (now = new Date()) => {
  if (!dropboxEnabled()) return 0;
  const before = new Date(now.getTime() - DAY_MS);
  const left = await PortfolioUpload.find({ kind: 'submission', state: 'done', usedAt: null, updatedAt: { $lte: before }, 'media.link': { $gt: '' } }).select('media').limit(200).lean();
  let closed = 0;
  for (const u of left) {
    try {
      if (!(await revokeSharedLink(u.media.link))) continue;
      await PortfolioUpload.deleteOne({ _id: u._id, usedAt: null });
      closed += 1;
    } catch (err) {
      console.error('[Portfolio] Closing an unsent edit\'s link failed:', err?.message || err);
      break; // Dropbox's trouble: try again tomorrow
    }
  }
  return closed;
};

/** Starts the daily run (10:00 IST, checked every 10 minutes). Safe to call once at boot. */
export const startPortfolioReminders = () => {
  if (String(process.env.PORTFOLIO_REMINDERS || '').toLowerCase() === 'off') {
    console.log('[Portfolio] Hand-in reminders disabled (PORTFOLIO_REMINDERS=off).');
    return null;
  }
  let lastDay = '';
  let lastStuckDay = '';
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
    // its own try: a failure of one never stops the other
    try {
      if (lastStuckDay === lastDay) return;
      lastStuckDay = lastDay;
      const s = await runStuckVideoReminders(new Date());
      if (s.cdTold || s.artistsTold) console.log('[Portfolio] Stuck-video reminders:', JSON.stringify(s));
    } catch (err) {
      console.error('[Portfolio] Stuck-video reminders failed:', err?.message || err);
    }
    const closed = await closeUnsentEdits(new Date()).catch(() => 0);
    if (closed) console.log(`[Portfolio] Closed the links of ${closed} edited video(s) never sent.`);
  };
  const handle = setInterval(tick, 10 * 60 * 1000);
  handle.unref?.();
  return handle;
};
