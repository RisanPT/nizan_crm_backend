// THE DAY-OF-WORK FLOW (2026-12-22, pure — tests/workVisit.test.js). One "visit" = one lead artist's work day on a booking:
//
//   not_started → Start Trip          → on_the_way   (client gets a 4-digit ARRIVAL code by email; WhatsApp button = fallback)
//               → arrival code / bypass → working      (the timer counts up from here — on the server, not the phone)
//               → Complete Work       → review_pending (client gets the INSTANT REVIEW link; on submit the page shows a
//                                                        4-digit COMPLETION code that she tells the artist)
//               → completion code / bypass → done
//
// • Only the lead of a package on that day acts (several packages with different leads that day = one visit each). A day with no
//   lead marked: the first artist of the package counts as its lead.
// • Bypass (either code) needs a reason; it goes through at once and the managers are told.
// • A non-paying work (complimentary / influencer / marketing shoot) has no codes and no review: Start = working, Complete = done.
// • The codes are never sent back to staff screens (the artist must get them from the client).
import crypto from 'crypto';
import { packagesOf, workDaysOf } from './galleryWorks.js';
import { addDays } from './istDate.js';

export const STAGES = ['not_started', 'on_the_way', 'working', 'review_pending', 'done'];

export const BYPASS_REASONS = {
  no_mobile: 'Mobile not with client',
  no_share: "Client doesn't want to share the OTP",
  trust: 'Trust issue',
  other: 'Other',
};

export const PAYMENT_MODES = {
  cash: 'Cash',
  upi: 'UPI',
  later: 'Pay later (after the marriage)',
  none: 'Nothing due',
};

export const OTP_MAX_ATTEMPTS = 5;
export const OTP_LOCK_MS = 10 * 60 * 1000;
export const ARRIVAL_OTP_TTL_MS = 24 * 60 * 60 * 1000;
export const WHATSAPP_COOLDOWN_MS = 2 * 60 * 1000;
export const LOW_RATING = 3; // an instant review at or under this (artist or makeup) alerts the managers at once
export const NOTE_MAX = 1000;

const DEAD = new Set(['cancelled', 'canceled', 'rejected', 'lost', 'postponed']);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const newOtp = () => String(crypto.randomInt(0, 10000)).padStart(4, '0');
export const newToken = () => crypto.randomBytes(24).toString('hex');

const idOf = (s) => (s?.employeeId ? String(s.employeeId._id ?? s.employeeId) : '');
const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

/**
 * The leads who run [day] of [booking]: [{ employeeId, name, packages: [label] }], one per person (a lead on two packages that day
 * runs one visit). Per package: the staff marked 'lead', else its first artist (no drivers). Staff with no staff profile are skipped.
 */
export const dayLeads = (booking, day) => {
  const out = new Map();
  for (const p of packagesOf(booking)) {
    if (!p.days.includes(day)) continue;
    const artists = (p.staff ?? []).filter((s) => s && s.roleType !== 'driver' && idOf(s));
    const lead = artists.find((s) => s.roleType === 'lead') ?? artists[0];
    if (!lead) continue;
    const id = idOf(lead);
    const cur = out.get(id) ?? { employeeId: id, name: clean(lead.artistName) || 'Artist', packages: [] };
    if (p.label && !cur.packages.includes(p.label)) cur.packages.push(p.label);
    out.set(id, cur);
  }
  return [...out.values()];
};

/** Is [employeeId] on the team of [day] at all (to let an assistant see the lead's progress). */
export const onDayTeam = (booking, day, employeeId) => {
  const id = String(employeeId ?? '');
  return Boolean(id) && packagesOf(booking).some((p) => p.days.includes(day) && (p.staff ?? []).some((s) => s && s.roleType !== 'driver' && idOf(s) === id));
};

/** Why [booking] / [day] cannot be worked now ('' = fine). A trip may start from the evening before (day − 1) to the day after. */
export const startBlock = (booking, day, today) => {
  if (!booking) return 'Booking not found.';
  if (DEAD.has(String(booking.status ?? '').trim().toLowerCase())) return `This booking is ${String(booking.status).toLowerCase()}.`;
  if (!DAY.test(String(day ?? ''))) return 'Pick the work day.';
  if (!workDaysOf(booking).includes(day)) return 'That day is not a day of this work.';
  if (today < addDays(day, -1)) return 'You can start the trip from the day before the work.';
  if (today > addDays(day, 1)) return 'This work day is over.';
  return '';
};

export const stageOf = (v) => {
  if (!v) return 'not_started';
  if (v.closedAt) return 'done';
  if (v.completeRequestedAt) return 'review_pending';
  if (v.arrivedAt) return 'working';
  return 'on_the_way';
};

/**
 * Checks a typed code against a gate { otp, expiresAt, attempts, lockedUntil }. Pure: returns { ok, error, set } where set = the
 * gate fields to save (attempts / lock).
 */
export const checkOtp = (gate, typed, now = new Date()) => {
  const t = now.getTime();
  if (!gate?.otp) return { ok: false, error: 'No code was sent yet.', set: {} };
  if (gate.lockedUntil && new Date(gate.lockedUntil).getTime() > t) {
    const mins = Math.ceil((new Date(gate.lockedUntil).getTime() - t) / 60000);
    return { ok: false, error: `Too many wrong codes. Try again in ${mins} min, or use Bypass.`, set: {} };
  }
  if (gate.expiresAt && new Date(gate.expiresAt).getTime() < t) return { ok: false, error: 'The code has expired. Use Bypass.', set: {} };
  const code = String(typed ?? '').replace(/\D/g, '');
  if (code.length !== 4) return { ok: false, error: 'Enter the 4-digit code.', set: {} };
  const a = Buffer.from(code);
  const b = Buffer.from(String(gate.otp));
  if (a.length === b.length && crypto.timingSafeEqual(a, b)) return { ok: true, error: '', set: { attempts: 0, lockedUntil: null } };
  const attempts = (Number(gate.attempts) || 0) + 1;
  if (attempts >= OTP_MAX_ATTEMPTS) {
    return { ok: false, locked: true, error: 'Wrong code 5 times — locked for 10 min. The manager has been told.', set: { attempts: 0, lockedUntil: new Date(t + OTP_LOCK_MS) } };
  }
  return { ok: false, error: `Wrong code. ${OTP_MAX_ATTEMPTS - attempts} tries left.`, set: { attempts } };
};

/** A bypass request → { reason, note } or { error }. */
export const parseBypass = (body) => {
  const reason = String(body?.reason ?? '').trim();
  const note = clean(body?.note).slice(0, 300);
  if (!BYPASS_REASONS[reason]) return { error: 'Pick a reason.' };
  if (reason === 'other' && !note) return { error: 'Type the reason.' };
  return { reason, note };
};

export const parsePaymentMode = (v) => (PAYMENT_MODES[String(v ?? '').trim()] ? String(v).trim() : '');

/** The instant review's answers → { artistRating, makeupRating, note } or { error }. */
export const parseInstantReview = (body) => {
  const star = (v) => {
    const n = Number(v);
    return Number.isInteger(n) && n >= 1 && n <= 5 ? n : 0;
  };
  const artistRating = star(body?.artistRating);
  const makeupRating = star(body?.makeupRating);
  if (!artistRating || !makeupRating) return { error: 'Please give both star ratings.' };
  return { artistRating, makeupRating, note: String(body?.note ?? '').trim().slice(0, NOTE_MAX) };
};

export const isLowRating = (r) => Boolean(r) && (r.artistRating <= LOW_RATING || r.makeupRating <= LOW_RATING);

/** The visit's times in ms: travel (trip → arrival), work (arrival → Complete), closing (Complete → done). null = not known. */
export const durationsOf = (v) => {
  const ms = (a, b) => (a && b ? Math.max(0, new Date(b).getTime() - new Date(a).getTime()) : null);
  return {
    travelMs: v?.startedAtVenue ? null : ms(v?.tripStartedAt, v?.arrivedAt),
    workMs: ms(v?.arrivedAt, v?.completeRequestedAt),
    closingMs: ms(v?.completeRequestedAt, v?.closedAt),
  };
};

/** Seconds left before the WhatsApp button may be pressed again (0 = now). */
export const whatsAppWait = (lastAt, now = new Date()) =>
  lastAt ? Math.max(0, Math.ceil((new Date(lastAt).getTime() + WHATSAPP_COOLDOWN_MS - now.getTime()) / 1000)) : 0;

export const isPlaceholderEmail = (v) => String(v ?? '').trim().toLowerCase().endsWith('@placeholder.local');
export const usableEmail = (v) => {
  const e = String(v ?? '').trim();
  return e && !isPlaceholderEmail(e) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : '';
};

/** Is [day] the booking's last work day, and every lead of it done → the booking itself can be marked completed. */
export const bookingCanComplete = (booking, day, visits) => {
  const days = workDaysOf(booking);
  if (!days.length || days[days.length - 1] !== day) return false;
  const leads = dayLeads(booking, day);
  if (!leads.length) return false;
  return leads.every((l) => (visits ?? []).some((v) => String(v.leadId) === l.employeeId && v.day === day && v.closedAt));
};

/** What staff screens get — never the codes, never the review token. */
export const staffView = (v, { now = new Date(), lead = null } = {}) => {
  const stage = stageOf(v);
  return {
    id: v?._id ? String(v._id) : '',
    stage,
    day: v?.day ?? '',
    leadId: v?.leadId ? String(v.leadId) : lead?.employeeId ?? '',
    leadName: v?.leadName || lead?.name || '',
    packages: v?.packages ?? lead?.packages ?? [],
    noCodes: Boolean(v?.noCodes),
    tripStartedAt: v?.tripStartedAt ?? null,
    startedAtVenue: Boolean(v?.startedAtVenue),
    arrivedAt: v?.arrivedAt ?? null,
    arrivalBy: v?.arrivalBypass?.reason ? 'bypass' : v?.arrivedAt ? (v?.noCodes ? 'not_needed' : 'otp') : '',
    arrivalBypass: v?.arrivalBypass?.reason ? { reason: v.arrivalBypass.reason, label: BYPASS_REASONS[v.arrivalBypass.reason], note: v.arrivalBypass.note ?? '' } : null,
    arrivalSent: (v?.arrivalSends ?? []).map((s) => ({ via: s.via, ok: s.ok, at: s.at, error: s.ok ? '' : s.error ?? '' })),
    arrivalLocked: Boolean(v?.arrivalGate?.lockedUntil && new Date(v.arrivalGate.lockedUntil) > now),
    completeRequestedAt: v?.completeRequestedAt ?? null,
    paymentMode: v?.paymentMode ?? '',
    paymentLabel: PAYMENT_MODES[v?.paymentMode] ?? '',
    reviewSent: (v?.reviewSends ?? []).map((s) => ({ via: s.via, ok: s.ok, at: s.at, error: s.ok ? '' : s.error ?? '' })),
    review: v?.review?.submittedAt ? { artistRating: v.review.artistRating, makeupRating: v.review.makeupRating, note: v.review.note ?? '', submittedAt: v.review.submittedAt } : null,
    completionLocked: Boolean(v?.completionGate?.lockedUntil && new Date(v.completionGate.lockedUntil) > now),
    closedAt: v?.closedAt ?? null,
    closedBy: v?.completionBypass?.reason ? 'bypass' : v?.closedAt ? (v?.noCodes ? 'not_needed' : 'otp') : '',
    completionBypass: v?.completionBypass?.reason ? { reason: v.completionBypass.reason, label: BYPASS_REASONS[v.completionBypass.reason], note: v.completionBypass.note ?? '' } : null,
    whatsAppWaitSeconds: whatsAppWait(stage === 'review_pending' ? v?.lastReviewWhatsAppAt : v?.lastArrivalWhatsAppAt, now),
    ...durationsOf(v),
  };
};

// ── what the client gets ─────────────────────────────────────────────────────────────────────────────────────────────────────

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const firstName = (name) => clean(name).split(' ')[0] || 'there';

const shell = (inner) => `<div style="font-family:Arial,Helvetica,sans-serif;max-width:520px;margin:0 auto;color:#2a1d20">
<div style="background:#7A1220;color:#fff;padding:18px 20px;border-radius:12px 12px 0 0;font-size:18px;font-weight:bold">Team N Makeovers</div>
<div style="border:1px solid #ebe1e3;border-top:0;border-radius:0 0 12px 12px;padding:20px">${inner}</div></div>`;

/** Email: the team is on the way + the arrival code (this mail is also the client's "live update"). */
export const arrivalEmail = ({ customerName, artistName, otp }) => ({
  subject: `Your Team N artist is on the way — arrival code ${otp}`,
  html: shell(`<p>Dear ${esc(firstName(customerName))},</p>
<p>Your artist <b>${esc(artistName)}</b> and team have started their trip to you.</p>
<p>When the team reaches you, please give this code to the artist:</p>
<p style="font-size:34px;letter-spacing:10px;font-weight:bold;color:#7A1220;text-align:center;margin:18px 0">${esc(otp)}</p>
<p style="color:#85777b;font-size:13px">Please share it only after the team has arrived. It confirms that our team reached you.</p>
<p>Warm wishes,<br>Team N Makeovers</p>`),
});

/** Email: the work is done + the instant review link. */
export const reviewEmail = ({ customerName, artistName, url }) => ({
  subject: 'Your makeup is done — a quick 2-tap review',
  html: shell(`<p>Dear ${esc(firstName(customerName))},</p>
<p>Your artist <b>${esc(artistName)}</b> has finished. Please tell us how it went — it takes a few seconds.</p>
<p style="text-align:center;margin:22px 0"><a href="${esc(url)}" style="background:#7A1220;color:#fff;padding:12px 26px;border-radius:999px;text-decoration:none;font-weight:bold">Rate your makeup</a></p>
<p style="color:#85777b;font-size:13px">After you submit, the page shows a 4-digit code. Please give it to your artist to close the work.</p>
<p>Warm wishes,<br>Team N Makeovers</p>`),
});
