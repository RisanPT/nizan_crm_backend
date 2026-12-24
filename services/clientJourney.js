// Sends the client's journey messages (rules: utils/clientJourney.js): the scheduled verification + greeting (an hourly run) and the
// live "on the way / work started / work completed" updates (from the day-of flow). Each message is claimed atomically in
// ClientMessage before it goes, so two runs (or two servers) never send it twice; a failed one is retried up to 3 times, an hour apart.
//
// Switches (.env):
//   CLIENT_JOURNEY_FROM=YYYY-MM-DD    turns the scheduler on; nothing that became due before that day is sent
//   All of them go by WhatsApp ONLY (no email — user 2026-12-22): a message whose template is not switched on is not sent at all.
//   CJ_WHATSAPP_VERIFICATION=true     \
//   CJ_WHATSAPP_DETAILS_REMINDER=true  |
//   CJ_WHATSAPP_GREETING=true          |  each WhatsApp template, once TeamN Chat says Meta approved it
//   CJ_WHATSAPP_ON_THE_WAY=true        |  (template names: CJ_TEMPLATE_<KIND>, defaults below; number: CJ_WHATSAPP_CHANNEL, default crm)
//   CJ_WHATSAPP_WORK_STARTED=true      |
//   CJ_WHATSAPP_WORK_COMPLETED=true   /
import Booking from '../models/Booking.js';
import BridalDetails from '../models/BridalDetails.js';
import ClientMessage from '../models/ClientMessage.js';
import WhatsAppSend from '../models/WhatsAppSend.js';
import { isDay, IST_OFFSET_MS } from '../utils/istDate.js';
import { workRangeFilter } from '../utils/galleryWorks.js';
import { isTeamnChatConfigured, sendTeamnChatTemplate, toWhatsAppPhone } from '../utils/teamnChat.js';
import { missingOf, shortMissing } from '../utils/bridalDetails.js';
import { newToken } from '../utils/workVisit.js';
import {
  bookingFacts,
  greetingDue,
  inSendingHours,
  journeyEligible,
  reminderDue,
  scanWindow,
  templateParams,
  verificationDue,
} from '../utils/clientJourney.js';

export const MAX_ATTEMPTS = 3;
const RETRY_GAP_MS = 60 * 60 * 1000;
const STUCK_MS = 30 * 60 * 1000;
const GAP_MS = 1500; // between clients of one run
const BATCH_LIMIT = 1000;

const DEFAULT_TEMPLATES = {
  verification: 'booking_verification',
  details_reminder: 'booking_details_reminder',
  greeting: 'event_greeting',
  on_the_way: 'team_on_the_way',
  work_started: 'work_started',
  work_completed: 'work_completed',
};

const flag = (name) => String(process.env[name] || '').trim().toLowerCase() === 'true';

export const journeyConfig = () => {
  const from = String(process.env.CLIENT_JOURNEY_FROM || '').trim();
  const wa = {};
  for (const kind of Object.keys(DEFAULT_TEMPLATES)) {
    const K = kind.toUpperCase();
    wa[kind] = { enabled: flag(`CJ_WHATSAPP_${K}`), template: String(process.env[`CJ_TEMPLATE_${K}`] || '').trim() || DEFAULT_TEMPLATES[kind] };
  }
  return { goLive: isDay(from) ? from : '', whatsapp: wa, channel: String(process.env.CJ_WHATSAPP_CHANNEL || '').trim() || 'crm' };
};

const publicBase = () => (process.env.PUBLIC_API_URL || 'https://api.teamnmakeovers.com').replace(/\/+$/, '');
export const confirmUrl = (token) => `${publicBase()}/api/client-journey/confirm/${token}`;

/**
 * Claims the message (booking, kind, key) for sending now → the ClientMessage, or null when it is sent already, being sent, or failed
 * too often / too recently. [insert] = fields a new one starts with.
 */
export const claimMessage = async ({ bookingId, kind, key, insert = {}, now = new Date(), force = false }) => {
  let doc;
  try {
    doc = await ClientMessage.findOneAndUpdate(
      { booking: bookingId, kind, key },
      { $setOnInsert: { booking: bookingId, kind, key, status: 'failed', attempts: 0, lastTriedAt: null, ...insert } },
      { upsert: true, new: true }
    ).select('+token');
  } catch (e) {
    if (e?.code !== 11000) throw e;
    doc = await ClientMessage.findOne({ booking: bookingId, kind, key }).select('+token');
  }
  if (!doc) return null;
  const t = now.getTime();
  const last = doc.lastTriedAt ? new Date(doc.lastTriedAt).getTime() : 0;
  if (!force) {
    if (doc.status === 'sent') return null;
    if (doc.status === 'sending' && t - last < STUCK_MS) return null;
    if (doc.status === 'failed' && (doc.attempts >= MAX_ATTEMPTS || (last && t - last < RETRY_GAP_MS))) return null;
  }
  const won = await ClientMessage.updateOne(
    { _id: doc._id, status: doc.status, lastTriedAt: doc.lastTriedAt },
    { $set: { status: 'sending', lastTriedAt: now }, $inc: { attempts: 1 } }
  );
  return won.modifiedCount ? doc : null;
};

/** One WhatsApp template → { via, ok, error }; logged in WhatsAppSend. */
const sendWhatsApp = async ({ kind, booking, params, reference, user = null }) => {
  const cfg = journeyConfig();
  const c = cfg.whatsapp[kind];
  if (!isTeamnChatConfigured()) return { via: 'whatsapp', ok: false, error: 'WhatsApp is not connected on the server.' };
  const phone = toWhatsAppPhone(booking?.phone);
  if (phone.length < 11) return { via: 'whatsapp', ok: false, error: 'No valid phone number on the booking.' };
  const result = await sendTeamnChatTemplate({
    template: c.template,
    phone,
    ...params,
    reference,
    channel: cfg.channel,
    customerName: booking.customerName,
    sentBy: user?.name || 'CRM auto',
  });
  const ok = result?.body?.ok === true;
  const error = ok ? '' : String(result?.body?.detail || result?.body?.error || `TeamN Chat answered HTTP ${result?.status}.`).slice(0, 300);
  try {
    await WhatsAppSend.create({
      mode: 'template',
      kind: 'client_journey',
      sentAs: 'template',
      reference,
      bookingId: booking._id,
      customerName: booking.customerName ?? '',
      phone,
      ok,
      httpStatus: Number(result?.status) || 0,
      error,
      documentId: String(result?.body?.message_id ?? result?.body?.id ?? ''),
      sentBy: user?._id ?? null,
      sentByName: user?.name ?? 'CRM auto',
    });
  } catch (err) {
    console.error('WhatsAppSend log failed:', err?.message || err);
  }
  return { via: 'whatsapp', ok, error };
};

/** Sends a claimed scheduled message (verification / greeting) by its WhatsApp template; saves how it went. */
const deliverScheduled = async (msg, booking, { user = null, token = msg.token, missing = [] } = {}) => {
  const facts = bookingFacts(booking);
  const params = templateParams(msg.kind, { booking, facts, token, updated: msg.updated, missing });
  // a resend needs its own reference (TeamN Chat drops a repeated template + phone + reference)
  const reference = `cj-${msg._id}-${msg.attempts + 1}`;
  const sends = [{ ...(await sendWhatsApp({ kind: msg.kind, booking, params, reference, user })), by: user?._id ?? null }];
  const ok = sends.some((s) => s.ok);
  await ClientMessage.updateOne({ _id: msg._id }, { $set: { status: ok ? 'sent' : 'failed' }, $push: { sends: { $each: sends } } });
  return ok;
};

const bookingFields =
  'bookingNumber customerName email phone status legacyBooking workType createdAt selectedDates serviceStart serviceEnd bookingDate service bookingItems assignedStaff addons address district mapUrl totalPrice advanceAmount discountAmount';

/** The reminder for [booking], when it is due and her page still misses something → { due, key, extra: { token, missing } }. */
const reminderFor = async (booking, now) => {
  const early = reminderDue(booking, now, new Date(0)); // the dates alone, before asking the database
  if (!early.due) return early;
  const sent = await ClientMessage.findOne({ booking: booking._id, kind: 'verification', key: early.key, status: 'sent' }).select('+token').lean();
  const due = reminderDue(booking, now, sent?.lastTriedAt);
  if (!due.due || !sent?.token) return { ...due, due: false };
  const missing = missingOf(await BridalDetails.findOne({ booking: booking._id }).lean(), booking);
  return missing.length ? { ...due, extra: { token: sent.token, missing: [shortMissing(missing)] } } : { due: false, key: due.key, reason: 'all filled in' };
};

/** One pass: every confirmed booking with a work day in the next 31 days gets what is due. → counts. */
export const runClientJourney = async ({ now = new Date(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) => {
  const cfg = journeyConfig();
  const out = { checked: 0, verification: 0, details_reminder: 0, greeting: 0, failed: 0, skippedHours: false };
  if (!cfg.goLive) return out;
  if (!inSendingHours(now)) return { ...out, skippedHours: true };
  const { from, to } = scanWindow(now);
  const bookings = await Booking.find({ $and: [{ status: { $regex: /^confirmed$/i } }, workRangeFilter(from, to)] })
    .select(bookingFields)
    .limit(BATCH_LIMIT)
    .lean();
  for (const booking of bookings) {
    out.checked += 1;
    if (!journeyEligible(booking)) continue;
    for (const [kind, due] of [
      ['verification', verificationDue(booking, now, cfg.goLive)],
      ['details_reminder', cfg.whatsapp.details_reminder.enabled ? await reminderFor(booking, now) : { due: false }],
      ['greeting', greetingDue(booking, now, cfg.goLive)],
    ]) {
      // WhatsApp only: a template not switched on yet = nothing sent (and nothing marked, so it goes once it is on, if still due)
      if (!due.due || !cfg.whatsapp[kind]?.enabled) continue;
      // a verification for a new first day after one went out for an older day = "updated details"
      const insert =
        kind === 'verification'
          ? { token: newToken(), updated: Boolean(await ClientMessage.exists({ booking: booking._id, kind, key: { $ne: due.key }, status: 'sent' })) }
          : {};
      const msg = await claimMessage({ bookingId: booking._id, kind, key: due.key, insert, now });
      if (!msg) continue;
      try {
        const ok = await deliverScheduled(msg, booking, due.extra);
        if (ok) out[kind] += 1;
        else out.failed += 1;
      } catch (err) {
        out.failed += 1;
        await ClientMessage.updateOne({ _id: msg._id }, { $set: { status: 'failed' } });
        console.error(`[ClientJourney] ${kind} for ${booking._id} failed:`, err?.message || err);
      }
      await sleep(GAP_MS);
    }
  }
  return out;
};

/** Staff "Send again": the verification for the booking's CURRENT first day, now (even when it went out before). */
export const resendVerification = async (bookingId, user) => {
  const booking = await Booking.findById(bookingId).select(bookingFields).lean();
  if (!booking) return { status: 404, message: 'Booking not found.' };
  if (!journeyEligible(booking)) return { status: 400, message: 'Only a confirmed, paying booking gets the verification.' };
  if (!journeyConfig().whatsapp.verification.enabled) return { status: 400, message: 'The WhatsApp template for the details check is not switched on yet.' };
  const due = verificationDue(booking, new Date(), '');
  if (!due.key || due.reason === 'event today or past') return { status: 400, message: 'The event has already started.' };
  const last = await ClientMessage.findOne({ booking: booking._id, kind: 'verification', key: due.key }).lean();
  if (last?.lastTriedAt && Date.now() - new Date(last.lastTriedAt).getTime() < 10 * 60 * 1000) {
    return { status: 429, message: 'Sent in the last 10 minutes — please wait before sending again.' };
  }
  const insert = { token: newToken(), updated: Boolean(await ClientMessage.exists({ booking: booking._id, kind: 'verification', key: { $ne: due.key }, status: 'sent' })) };
  const msg = await claimMessage({ bookingId: booking._id, kind: 'verification', key: due.key, insert, force: true });
  if (!msg) return { status: 409, message: 'It is being sent right now.' };
  const ok = await deliverScheduled(msg, booking, { user });
  return ok ? { status: 200, message: 'Verification sent.' } : { status: 400, message: 'Could not reach the client on WhatsApp — check her phone number on the booking.' };
};

/**
 * A live update from the day-of flow — WhatsApp only, and only when its template is switched on. Never throws, never waits on the
 * artist: call it without await. [visit] gives the key (one per visit) and the artist's name.
 */
export const sendLiveUpdate = async (kind, { booking, visit, time = '' }) => {
  try {
    const cfg = journeyConfig();
    // a non-paying work (complimentary / influencer / shoot) gets no client messages
    if (!cfg.whatsapp[kind]?.enabled || !booking || !visit?._id || visit.noCodes) return;
    if (String(booking.status ?? '').toLowerCase() === 'cancelled') return;
    const msg = await claimMessage({ bookingId: booking._id, kind, key: String(visit._id) });
    if (!msg) return;
    const params = templateParams(kind, { booking, facts: null, artistName: visit.leadName || 'your artist', time });
    const r = await sendWhatsApp({ kind, booking, params, reference: `cj-${msg._id}-${msg.attempts + 1}` });
    await ClientMessage.updateOne({ _id: msg._id }, { $set: { status: r.ok ? 'sent' : 'failed' }, $push: { sends: r } });
  } catch (err) {
    console.error(`[ClientJourney] live ${kind} failed:`, err?.message || err);
  }
};

/** The hourly scheduler (checks every 10 min, runs at most once per IST hour). Off unless CLIENT_JOURNEY_FROM is set. */
export const startClientJourney = () => {
  const cfg = journeyConfig();
  if (!cfg.goLive) {
    console.log('[ClientJourney] Off — set CLIENT_JOURNEY_FROM=YYYY-MM-DD to enable the verification + greeting messages.');
    return null;
  }
  let lastHour = '';
  let running = false;
  const tick = async () => {
    if (running) return;
    const now = new Date();
    const hour = new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 13);
    if (hour === lastHour) return;
    running = true;
    lastHour = hour;
    try {
      const r = await runClientJourney({ now });
      if (!r.skippedHours) console.log('[ClientJourney] Run:', JSON.stringify(r));
    } catch (err) {
      console.error('[ClientJourney] Run failed:', err?.message || err);
    } finally {
      running = false;
    }
  };
  const handle = setInterval(tick, 10 * 60 * 1000);
  handle.unref?.();
  setTimeout(tick, 60 * 1000).unref?.();
  console.log(`[ClientJourney] Scheduler started — hourly, ${cfg.goLive} on.`);
  return handle;
};
