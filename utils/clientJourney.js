// THE CLIENT'S JOURNEY MESSAGES (Phase 3, 2026-12-22 — pure; tests/clientJourney.test.js). What goes out, when, and what it says:
//
//   verification  T-30 days (or at once when booked closer) — details + link to "Details correct / Need a change"   WhatsApp
//   details_reminder  T-7 .. T-2 days, 3+ days after the verification, only while her page still misses something             WhatsApp
//   greeting      48 h before the first event start — "your special day is arriving … our team will be on time"   WhatsApp
//   on_the_way    the lead pressed Start Trip  (the arrival code itself goes by its own email / WhatsApp)          WhatsApp
//   work_started  the arrival code was entered / bypassed                                                         WhatsApp
//   work_completed the completion code was entered / bypassed                                                     WhatsApp
//
// Only confirmed, paying bookings ("old booking without a client email" ones too: these go by WhatsApp). A date change makes a new verification / greeting for the new first day (marked
// "updated"); cancelled / postponed bookings get nothing more. Scheduled messages go out between SEND_FROM_HOUR and SEND_TO_HOUR IST
// only, and only those whose moment is on or after the go-live day — so switching it on never messages old clients in bulk.
import { packagesOf, workDaysOf } from './galleryWorks.js';
import { IST_OFFSET_MS, addDays, istDayKey, istStart } from './istDate.js';
import { isNonPayingWork } from './workType.js';

export const KINDS = ['verification', 'details_reminder', 'greeting', 'on_the_way', 'work_started', 'work_completed'];
export const LIVE_KINDS = ['on_the_way', 'work_started', 'work_completed'];
export const VERIFY_DAYS = 30;
export const REMIND_DAYS = 7;
export const REMIND_LAST_DAYS = 2;
export const REMIND_GAP_DAYS = 3; // since the verification went out
export const GREETING_HOURS = 48;
export const GREETING_MIN_HOURS = 6; // closer than this to the start: no greeting (the team is about to leave)
export const SEND_FROM_HOUR = 9; // IST — no client is messaged at night
export const SEND_TO_HOUR = 21;
const DEFAULT_START = '09:00'; // when no time is fixed yet, for the 48 h count only

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

export const firstName = (name) => clean(name).split(' ')[0] || 'there';

/** Is [booking] one the journey messages are for. */
export const journeyEligible = (booking) =>
  Boolean(booking) &&
  String(booking.status ?? '').trim().toLowerCase() === 'confirmed' &&
  !isNonPayingWork(booking) &&
  workDaysOf(booking).length > 0;

export const firstEventDay = (booking) => workDaysOf(booking)[0] ?? '';

const istHhmm = (d) => {
  if (!d) return '';
  const t = new Date(d).getTime();
  return Number.isNaN(t) ? '' : new Date(t + IST_OFFSET_MS).toISOString().slice(11, 16);
};

/** The earliest fixed start time ('HH:MM' IST) on [day], from the packages on it, else the booking's own start on that day; '' = not fixed. */
export const startTimeOn = (booking, day) => {
  const items = Array.isArray(booking?.bookingItems) ? booking.bookingItems : [];
  const pk = packagesOf(booking);
  let best = '';
  pk.forEach((p, i) => {
    if (!p.days.includes(day)) return;
    const it = items[i];
    if (it?.timeNotFixed) return;
    const t = HHMM.test(String(it?.startTime ?? '')) ? String(it.startTime) : '';
    if (t && (!best || t < best)) best = t;
  });
  if (best) return best;
  if (booking?.serviceStart && istDayKey(new Date(booking.serviceStart)) === day) return istHhmm(booking.serviceStart);
  return '';
};

/** The first event's start as an instant (an unfixed time counts as 09:00 IST). */
export const eventStartAt = (booking) => {
  const day = firstEventDay(booking);
  if (!day) return null;
  const t = startTimeOn(booking, day) || DEFAULT_START;
  return new Date(`${day}T${t}:00+05:30`);
};

/** IST hour of [now] is inside the sending hours. */
export const inSendingHours = (now) => {
  const h = new Date(now.getTime() + IST_OFFSET_MS).getUTCHours();
  return h >= SEND_FROM_HOUR && h < SEND_TO_HOUR;
};

/**
 * Is the verification for [booking] due at [now]? → { due, key, reason }. key = the first event day (a new day = a new message).
 * Due from 30 days before the first day (or the booking's own creation, if later) until the day before it. [goLive] 'YYYY-MM-DD':
 * the moment it became due (T-30, or the booking's creation) must be on or after it.
 */
export const verificationDue = (booking, now, goLive) => {
  if (!journeyEligible(booking)) return { due: false, reason: 'not eligible' };
  const day = firstEventDay(booking);
  const today = istDayKey(now);
  if (day <= today) return { due: false, key: day, reason: 'event today or past' };
  const from = addDays(day, -VERIFY_DAYS);
  if (today < from) return { due: false, key: day, reason: 'too early' };
  const created = booking.createdAt ? istDayKey(new Date(booking.createdAt)) : from;
  const becameDue = created > from ? created : from;
  if (goLive && becameDue < goLive) return { due: false, key: day, reason: 'before go-live' };
  return { due: true, key: day, reason: '' };
};

/** May the "fill in your details" reminder go at [now]? [sentAt] = when the verification for this first day went out. → { due, key, reason } */
export const reminderDue = (booking, now, sentAt) => {
  if (!journeyEligible(booking)) return { due: false, reason: 'not eligible' };
  const day = firstEventDay(booking);
  const today = istDayKey(now);
  if (today < addDays(day, -REMIND_DAYS)) return { due: false, key: day, reason: 'too early' };
  if (today > addDays(day, -REMIND_LAST_DAYS)) return { due: false, key: day, reason: 'too close' };
  if (!sentAt) return { due: false, key: day, reason: 'verification not sent' };
  if (today < addDays(istDayKey(new Date(sentAt)), REMIND_GAP_DAYS)) return { due: false, key: day, reason: 'just sent' };
  return { due: true, key: day, reason: '' };
};

/** Is the 48 h greeting due at [now]? → { due, key, reason }. */
export const greetingDue = (booking, now, goLive) => {
  if (!journeyEligible(booking)) return { due: false, reason: 'not eligible' };
  const day = firstEventDay(booking);
  const start = eventStartAt(booking);
  const left = start.getTime() - now.getTime();
  if (left > GREETING_HOURS * 3600e3) return { due: false, key: day, reason: 'too early' };
  if (left < GREETING_MIN_HOURS * 3600e3) return { due: false, key: day, reason: 'too close' };
  const becameDue = new Date(Math.max(start.getTime() - GREETING_HOURS * 3600e3, booking.createdAt ? new Date(booking.createdAt).getTime() : 0));
  if (goLive && becameDue < istStart(goLive)) return { due: false, key: day, reason: 'before go-live' };
  return { due: true, key: day, reason: '' };
};

/** The query window for the scheduler: bookings with a work day from today to 31 days ahead. */
export const scanWindow = (now) => {
  const today = istDayKey(now);
  return { from: today, to: addDays(today, VERIFY_DAYS + 1) };
};

// ── what the messages say ─────────────────────────────────────────────────────────────────────────────────────────────────────

const DATE_FMT = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
export const fmtDay = (day) => DATE_FMT.format(istStart(day)).replace(/,/g, '');
export const fmtTime = (hhmm) => {
  const m = HHMM.exec(String(hhmm ?? ''));
  if (!m) return '';
  const h = Number(hhmm.slice(0, 2));
  return `${h % 12 || 12}:${hhmm.slice(3)} ${h < 12 ? 'AM' : 'PM'}`;
};
const money = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;

/** Everything the client is told about her booking — the verification page, email and WhatsApp values. */
export const bookingFacts = (booking) => {
  const days = workDaysOf(booking);
  const items = Array.isArray(booking?.bookingItems) ? booking.bookingItems : [];
  const pk = packagesOf(booking);
  const schedule = days.map((day) => {
    const start = startTimeOn(booking, day);
    return {
      day,
      label: fmtDay(day),
      time: start ? fmtTime(start) : 'time to be confirmed',
      packages: pk.filter((p) => p.days.includes(day)).map((p) => p.label),
    };
  });
  const leads = [];
  const team = [];
  pk.forEach((p) => {
    const artists = (p.staff ?? []).filter((s) => s && s.roleType !== 'driver');
    const lead = artists.find((s) => s.roleType === 'lead') ?? artists[0];
    for (const s of artists) {
      const name = clean(s.artistName);
      if (!name) continue;
      if (s === lead && !leads.includes(name)) leads.push(name);
      if (!team.includes(name)) team.push(name);
    }
  });
  const addons = [
    ...(booking?.addons ?? []),
    ...items.flatMap((it) => it?.addons ?? []),
  ].map((a) => `${clean(a.service)}${Number(a.persons) > 1 ? ` × ${a.persons}` : ''}`).filter(Boolean);
  const total = Number(booking?.totalPrice) || 0;
  const advance = Number(booking?.advanceAmount) || 0;
  const discount = Number(booking?.discountAmount) || 0;
  const balance = Math.max(0, total - advance - discount);
  return {
    customerName: clean(booking?.customerName),
    bookingNumber: clean(booking?.bookingNumber),
    schedule,
    datesText: schedule.map((s) => s.label).join(', ') || '-',
    packagesText: [...new Set(pk.map((p) => p.label))].join(', ') || clean(booking?.service) || '-',
    addons,
    venue: [clean(booking?.address), clean(booking?.district)].filter(Boolean).join(', ') || 'to be confirmed',
    mapUrl: clean(booking?.mapUrl),
    leadsText: leads.join(', ') || 'will be confirmed soon',
    teamText: team.join(', ') || 'our team',
    artistsAssigned: leads.length > 0,
    total: money(total),
    advance: money(advance),
    discount: discount > 0 ? money(discount) : '',
    balance: money(balance),
    firstStart: schedule[0]?.time ?? '',
  };
};

/** WhatsApp template values — no line breaks, never empty (Meta refuses both). */
const v = (x) => clean(x).slice(0, 200) || '-';

/** body params (+ button params) of each template, in the order the request doc gives them. */
export const templateParams = (kind, { booking, facts, token = '', artistName = '', time = '', updated = false, missing = [] }) => {
  const name = firstName(booking?.customerName);
  switch (kind) {
    case 'verification':
      return {
        bodyParams: [v(name), v(`${updated ? '(updated) ' : ''}${facts.bookingNumber ? `${facts.bookingNumber} · ` : ''}${facts.datesText}`)],
        buttonParams: [token],
      };
    case 'details_reminder':
      return { bodyParams: [v(name), v(facts.schedule[0]?.label), v(missing.join(', '))], buttonParams: [token] };
    case 'greeting':
      return { bodyParams: [v(name), v(facts.schedule[0]?.label), v(facts.firstStart), v(facts.teamText)] };
    case 'on_the_way':
      return { bodyParams: [v(name), v(artistName)] };
    case 'work_started':
      return { bodyParams: [v(name), v(artistName), v(time)] };
    case 'work_completed':
      return { bodyParams: [v(name), v(artistName)] };
    default:
      return { bodyParams: [] };
  }
};
