// The day-of work flow (utils/workVisit.js has the rules): Start Trip → arrival code → timer → Complete (how the balance was paid) →
// instant review → completion code → done. Bypass with a reason at either code. Routes: routes/workVisitRoutes.js.
import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import WorkVisit from '../models/WorkVisit.js';
import { todayIst } from '../utils/istDate.js';
import { isNonPayingWork } from '../utils/workType.js';
import {
  BYPASS_REASONS,
  PAYMENT_MODES,
  dayLeads,
  onDayTeam,
  startBlock,
  stageOf,
  checkOtp,
  parseBypass,
  parsePaymentMode,
  parseInstantReview,
  isLowRating,
  newOtp,
  newToken,
  usableEmail,
  bookingCanComplete,
  staffView,
  whatsAppWait,
  ARRIVAL_OTP_TTL_MS,
} from '../utils/workVisit.js';
import { sendArrivalEmail, sendReviewEmail, sendWhatsApp, alertManagers } from '../services/workVisit.js';
import { sendLiveUpdate } from '../services/clientJourney.js';
import { completeAfterVisit } from '../services/visitCompletion.js';
import { isTemporaryArtist } from '../utils/temporaryArtist.js';
import { fmtTime } from '../utils/clientJourney.js';

// the client's live WhatsApp updates (Phase 3): sent in the background, never holding up the artist
const nowHhmm = () => new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(11, 16);
const live = (kind, booking, visit) => void sendLiveUpdate(kind, { booking, visit, time: fmtTime(nowHhmm()) });
import { instantReviewPage, instantReviewGone } from '../utils/instantReviewPage.js';
import { REPORT_HIDDEN_FIELDS, buildWorkTimeReport } from '../utils/workVisitReport.js';
import { isArtistHead } from '../utils/allocationAccess.js';
import { addDays } from '../utils/istDate.js';

// may see every lead's progress and act for a lead (e.g. a manager closing a day from the office)
const MAY_ACT_FOR = new Set(['admin', 'manager', 'artist_head']);

const myEmployeeId = (req) => (req.user?.employeeId ? String(req.user.employeeId) : '');
const canActFor = (req) => MAY_ACT_FOR.has(req.user?.role);
const bad = (res, code, message) => res.status(code).json({ message });

const publicBase = (req) => {
  const env = (process.env.PUBLIC_API_URL || '').replace(/\/+$/, '');
  return env || `${req.protocol}://${req.get('host')}`;
};
const reviewUrl = (req, token) => `${publicBase(req)}/api/work-visits/review/${token}`;

const bookingFields = 'bookingNumber customerName email phone status workType bookingType selectedDates serviceStart bookingDate service bookingItems assignedStaff';

/** The day's leads with their visits, as the screens show them. */
const dayState = async (booking, day, req) => {
  const leads = dayLeads(booking, day);
  const visits = await WorkVisit.find({ booking: booking._id, day }).lean();
  const now = new Date();
  const me = myEmployeeId(req);
  return {
    bookingId: String(booking._id),
    day,
    serverNow: now,
    noCodes: isNonPayingWork(booking),
    hasEmail: Boolean(usableEmail(booking.email)),
    mine: leads.some((l) => l.employeeId === me) ? me : '',
    canActForOthers: canActFor(req),
    leads: leads.map((l) => staffView(visits.find((v) => String(v.leadId) === l.employeeId) ?? null, { now, lead: l })),
    completeBooking: bookingCanComplete(booking, day, visits),
    bypassReasons: Object.entries(BYPASS_REASONS).map(([key, label]) => ({ key, label })),
    paymentModes: Object.entries(PAYMENT_MODES).map(([key, label]) => ({ key, label })),
  };
};

/** A visit the signed-in user may act on (her own, or a manager), with its booking. */
const loadOwnVisit = async (req, res, select = '') => {
  if (!mongoose.isValidObjectId(req.params.id)) return bad(res, 400, 'Invalid work.') && null;
  const visit = await WorkVisit.findById(req.params.id).select(select);
  if (!visit) return bad(res, 404, 'Work not found.') && null;
  if (String(visit.leadId) !== myEmployeeId(req) && !canActFor(req)) return bad(res, 403, 'Only the lead artist of this work can do this.') && null;
  const booking = await Booking.findById(visit.booking).select(bookingFields).lean();
  if (!booking) return bad(res, 404, 'Booking not found.') && null;
  return { visit, booking };
};

const answer = async (res, req, booking, day, extra = {}) => res.json({ ...(await dayState(booking, day, req)), ...extra });

/** The work day just closed. The app itself saves the booking as completed — except for a temporary artist, whose app has no prices to
 *  send back and may not save bookings: for her the server does it (services/visitCompletion.js). → the notice to show. */
const closedNotice = async (req, booking, day, notice) => {
  if (!isTemporaryArtist(req.user)) return notice;
  try {
    await completeAfterVisit({ bookingId: booking._id, day, user: req.user });
    return notice;
  } catch (e) {
    console.error('[work visit] the booking could not be completed after the work was closed:', e?.message ?? e);
    return `${notice} The booking could not be marked completed: please tell the office.`;
  }
};

// @route GET /api/work-visits/booking/:bookingId?day=YYYY-MM-DD
export const getDay = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.bookingId)) return bad(res, 400, 'Invalid booking.');
    const booking = await Booking.findById(req.params.bookingId).select(bookingFields).lean();
    if (!booking) return bad(res, 404, 'Booking not found.');
    const day = String(req.query.day ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return bad(res, 400, 'Pick the work day.');
    if (!canActFor(req) && !onDayTeam(booking, day, myEmployeeId(req))) return bad(res, 403, 'You are not on this work day.');
    return answer(res, req, booking, day);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route POST /api/work-visits/start  { bookingId, day, atVenue?, leadId? (managers) }
export const startTrip = async (req, res) => {
  try {
    const { bookingId, day } = req.body ?? {};
    if (!mongoose.isValidObjectId(bookingId)) return bad(res, 400, 'Invalid booking.');
    const booking = await Booking.findById(bookingId).select(bookingFields).lean();
    const block = startBlock(booking, String(day ?? ''), todayIst());
    if (block) return bad(res, 400, block);
    const leads = dayLeads(booking, day);
    if (!leads.length) return bad(res, 400, 'No lead artist is set for this day. Ask the office to assign one.');
    const wanted = canActFor(req) && req.body?.leadId ? String(req.body.leadId) : myEmployeeId(req);
    const lead = leads.find((l) => l.employeeId === wanted);
    if (!lead) return bad(res, 403, 'Only the lead artist of this work can start the trip.');

    const noCodes = isNonPayingWork(booking);
    const now = new Date();
    const otp = noCodes ? '' : newOtp();
    let visit;
    try {
      visit = await WorkVisit.create({
        booking: booking._id,
        bookingNumber: booking.bookingNumber ?? '',
        customerName: booking.customerName ?? '',
        day,
        leadId: lead.employeeId,
        leadName: lead.name,
        packages: lead.packages,
        noCodes,
        tripStartedAt: now,
        startedBy: req.user?._id ?? null,
        startedAtVenue: Boolean(req.body?.atVenue),
        arrivalGate: noCodes ? {} : { otp, expiresAt: new Date(now.getTime() + ARRIVAL_OTP_TTL_MS) },
        // nothing to verify on a non-paying work: the timer starts now
        arrivedAt: noCodes ? now : null,
      });
    } catch (err) {
      if (err?.code === 11000) return answer(res, req, booking, day, { notice: 'The trip was already started.' });
      throw err;
    }

    let notice = noCodes ? 'Trip started. This is a non-paying work: no client code needed, the timer has started.' : '';
    if (!noCodes) {
      // email first; no real email → straight to WhatsApp (when its template is switched on)
      const sends = [];
      const mail = await sendArrivalEmail(booking, visit, otp);
      sends.push({ ...mail, by: req.user?._id ?? null });
      if (!mail.ok) {
        const wa = await sendWhatsApp({ kind: 'arrival', booking, visit, otp, n: 1, user: req.user });
        sends.push({ ...wa, by: req.user?._id ?? null });
        if (wa.ok || !/not switched on/.test(wa.error)) {
          visit.lastArrivalWhatsAppAt = new Date();
          visit.arrivalWhatsAppCount = 1;
        }
      }
      visit.arrivalSends = sends;
      await visit.save();
      live('on_the_way', booking, visit);
      const sent = sends.find((s) => s.ok);
      notice = sent
        ? `Trip started. The client got the arrival code by ${sent.via === 'email' ? 'email' : 'WhatsApp'}.`
        : 'Trip started, but the code could not be sent to the client. Try "Send code on WhatsApp", or use Bypass at the venue.';
    }
    return answer(res, req, booking, day, { notice });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route POST /api/work-visits/:id/arrival-whatsapp — the code by WhatsApp (client says the email is wrong / not received)
export const sendArrivalWhatsApp = async (req, res) => {
  try {
    const found = await loadOwnVisit(req, res, '+arrivalGate.otp');
    if (!found) return;
    const { visit, booking } = found;
    if (stageOf(visit) !== 'on_the_way') return bad(res, 400, 'The client code is only needed before the team arrives.');
    const wait = whatsAppWait(visit.lastArrivalWhatsAppAt);
    if (wait) return bad(res, 429, `Sent just now. You can send again in ${wait} s.`);
    const n = (visit.arrivalWhatsAppCount || 0) + 1;
    const wa = await sendWhatsApp({ kind: 'arrival', booking, visit, otp: visit.arrivalGate.otp, n, user: req.user });
    visit.arrivalSends.push({ ...wa, by: req.user?._id ?? null });
    if (wa.ok || !/not switched on/.test(wa.error)) {
      visit.lastArrivalWhatsAppAt = new Date();
      visit.arrivalWhatsAppCount = n;
    }
    await visit.save();
    if (!wa.ok) return res.status(400).json({ message: wa.error, ...(await dayState(booking, visit.day, req)) });
    return answer(res, req, booking, visit.day, { notice: 'Code sent on WhatsApp to the booking number.' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/** Checks [typed] at [gateName]; a lock-out tells the managers. → { ok, error } */
const verifyGate = async (req, visit, gateName, typed, what) => {
  const check = checkOtp(visit[gateName], typed);
  for (const [k, v] of Object.entries(check.set)) visit[gateName][k] = v;
  await visit.save();
  if (check.locked) {
    await alertManagers({
      visit,
      user: req.user,
      title: `Wrong ${what} code 5 times — ${visit.customerName}`,
      body: `${visit.leadName} typed a wrong ${what} code 5 times (#${visit.bookingNumber}, ${visit.day}). Locked for 10 min — please call the artist / client.`,
    });
  }
  return check;
};

// @route POST /api/work-visits/:id/arrival { otp } — the team reached the client: the timer starts
export const verifyArrival = async (req, res) => {
  try {
    const found = await loadOwnVisit(req, res, '+arrivalGate.otp');
    if (!found) return;
    const { visit, booking } = found;
    if (stageOf(visit) !== 'on_the_way') return answer(res, req, booking, visit.day, { notice: 'Already verified.' });
    const check = await verifyGate(req, visit, 'arrivalGate', req.body?.otp, 'arrival');
    if (!check.ok) return res.status(400).json({ message: check.error, ...(await dayState(booking, visit.day, req)) });
    const arrived = await WorkVisit.updateOne({ _id: visit._id, arrivedAt: null }, { $set: { arrivedAt: new Date() } });
    if (arrived.modifiedCount) live('work_started', booking, visit);
    return answer(res, req, booking, visit.day, { notice: 'Code correct. Your work timer has started.' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route POST /api/work-visits/:id/bypass { stage: 'arrival'|'completion', reason, note } — goes through at once; the managers are told
export const bypass = async (req, res) => {
  try {
    const found = await loadOwnVisit(req, res);
    if (!found) return;
    const { visit, booking } = found;
    const parsed = parseBypass(req.body);
    if (parsed.error) return bad(res, 400, parsed.error);
    const which = String(req.body?.stage ?? '');
    const stage = stageOf(visit);
    const entry = { reason: parsed.reason, note: parsed.note, at: new Date(), by: req.user?._id ?? null, byName: req.user?.name ?? '' };
    let what;
    if (which === 'arrival' && stage === 'on_the_way') {
      const r = await WorkVisit.updateOne({ _id: visit._id, arrivedAt: null }, { $set: { arrivedAt: entry.at, arrivalBypass: entry } });
      if (r.modifiedCount) live('work_started', booking, visit);
      what = 'arrival';
    } else if (which === 'completion' && stage === 'review_pending') {
      const r = await WorkVisit.updateOne({ _id: visit._id, closedAt: null }, { $set: { closedAt: entry.at, completionBypass: entry } });
      if (r.modifiedCount) live('work_completed', booking, visit);
      what = 'completion';
    } else {
      return bad(res, 400, 'Nothing to bypass at this step.');
    }
    const label = BYPASS_REASONS[parsed.reason];
    await alertManagers({
      visit,
      user: req.user,
      title: `OTP bypassed (${what}) — ${visit.customerName}`,
      body: `${visit.leadName} skipped the client ${what} code on #${visit.bookingNumber} (${visit.day}). Reason: ${label}${parsed.note ? ` — ${parsed.note}` : ''}.`,
    });
    return answer(res, req, booking, visit.day, {
      notice:
        what === 'arrival'
          ? 'Bypassed — the manager has been told. Your work timer has started.'
          : await closedNotice(req, booking, visit.day, 'Bypassed — the manager has been told. Work closed.'),
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route POST /api/work-visits/:id/complete { paymentMode } — the work is done: the client gets the instant review link
export const completeWork = async (req, res) => {
  try {
    const found = await loadOwnVisit(req, res, '+reviewToken');
    if (!found) return;
    const { visit, booking } = found;
    if (stageOf(visit) !== 'working') return answer(res, req, booking, visit.day, { notice: 'Already completed.' });
    const paymentMode = parsePaymentMode(req.body?.paymentMode);
    if (!paymentMode) return bad(res, 400, 'Choose how the balance was paid.');
    const now = new Date();
    if (visit.noCodes) {
      await WorkVisit.updateOne({ _id: visit._id, completeRequestedAt: null }, { $set: { completeRequestedAt: now, closedAt: now, paymentMode } });
      return answer(res, req, booking, visit.day, { notice: await closedNotice(req, booking, visit.day, 'Work completed.') });
    }
    const token = newToken();
    const otp = newOtp();
    const done = await WorkVisit.updateOne(
      { _id: visit._id, completeRequestedAt: null },
      { $set: { completeRequestedAt: now, paymentMode, reviewToken: token, 'completionGate.otp': otp, 'completionGate.attempts': 0 } }
    );
    if (!done.modifiedCount) return answer(res, req, booking, visit.day, { notice: 'Already completed.' });

    const url = reviewUrl(req, token);
    const sends = [];
    const mail = await sendReviewEmail(booking, visit, url);
    sends.push({ ...mail, by: req.user?._id ?? null });
    const set = {};
    if (!mail.ok) {
      const wa = await sendWhatsApp({ kind: 'review', booking, visit, token, n: 1, user: req.user });
      sends.push({ ...wa, by: req.user?._id ?? null });
      if (wa.ok || !/not switched on/.test(wa.error)) {
        set.lastReviewWhatsAppAt = new Date();
        set.reviewWhatsAppCount = 1;
      }
    }
    await WorkVisit.updateOne({ _id: visit._id }, { $set: { ...set, reviewSends: sends } });
    const sent = sends.find((s) => s.ok);
    return answer(res, req, booking, visit.day, {
      notice: sent
        ? `The client got the review link by ${sent.via === 'email' ? 'email' : 'WhatsApp'}. Ask her to fill it and tell you the code.`
        : 'The review link could not be sent. Try "Send review link on WhatsApp", or use Bypass.',
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route POST /api/work-visits/:id/review-whatsapp — the review link by WhatsApp
export const sendReviewWhatsApp = async (req, res) => {
  try {
    const found = await loadOwnVisit(req, res, '+reviewToken');
    if (!found) return;
    const { visit, booking } = found;
    if (stageOf(visit) !== 'review_pending') return bad(res, 400, 'The review link is sent after Complete Work.');
    const wait = whatsAppWait(visit.lastReviewWhatsAppAt);
    if (wait) return bad(res, 429, `Sent just now. You can send again in ${wait} s.`);
    const n = (visit.reviewWhatsAppCount || 0) + 1;
    const wa = await sendWhatsApp({ kind: 'review', booking, visit, token: visit.reviewToken, n, user: req.user });
    visit.reviewSends.push({ ...wa, by: req.user?._id ?? null });
    if (wa.ok || !/not switched on/.test(wa.error)) {
      visit.lastReviewWhatsAppAt = new Date();
      visit.reviewWhatsAppCount = n;
    }
    await visit.save();
    if (!wa.ok) return res.status(400).json({ message: wa.error, ...(await dayState(booking, visit.day, req)) });
    return answer(res, req, booking, visit.day, { notice: 'Review link sent on WhatsApp to the booking number.' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route POST /api/work-visits/:id/close { otp } — the code the client saw after her instant review
export const closeWork = async (req, res) => {
  try {
    const found = await loadOwnVisit(req, res, '+completionGate.otp');
    if (!found) return;
    const { visit, booking } = found;
    if (stageOf(visit) !== 'review_pending') return answer(res, req, booking, visit.day, { notice: 'Already closed.' });
    if (!visit.review?.submittedAt) return bad(res, 400, 'The client has not submitted the review yet. The code appears on her screen after she submits.');
    const check = await verifyGate(req, visit, 'completionGate', req.body?.otp, 'completion');
    if (!check.ok) return res.status(400).json({ message: check.error, ...(await dayState(booking, visit.day, req)) });
    const closed = await WorkVisit.updateOne({ _id: visit._id, closedAt: null }, { $set: { closedAt: new Date() } });
    if (closed.modifiedCount) live('work_completed', booking, visit);
    return answer(res, req, booking, visit.day, { notice: await closedNotice(req, booking, visit.day, 'Work closed. Thank you!') });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// ── the client's instant review page (public, no login) ──────────────────────────────────────────────────────────────────────

const findByToken = (token) =>
  /^[a-f0-9]{48}$/.test(String(token ?? '')) ? WorkVisit.findOne({ reviewToken: token }).select('+completionGate.otp') : null;

// @route GET /api/work-visits/review/:token
export const getInstantReviewPage = async (req, res) => {
  try {
    const visit = await findByToken(req.params.token);
    if (!visit) return res.status(404).send(instantReviewGone('This link is not valid.'));
    const booking = await Booking.findById(visit.booking).select('customerName').lean();
    return res.send(instantReviewPage({ visit, customerName: booking?.customerName ?? visit.customerName }));
  } catch (error) {
    res.status(500).send(instantReviewGone('Something went wrong. Please try again.'));
  }
};

// @route POST /api/work-visits/review/:token { artistRating, makeupRating, note } → { otp } (shown to the client to give the artist)
export const submitInstantReview = async (req, res) => {
  try {
    const visit = await findByToken(req.params.token);
    if (!visit) return bad(res, 404, 'This link is not valid.');
    if (visit.closedAt) return res.json({ done: true });
    if (visit.review?.submittedAt) return res.json({ otp: visit.completionGate.otp, already: true });
    const parsed = parseInstantReview(req.body);
    if (parsed.error) return bad(res, 400, parsed.error);
    const review = {
      ...parsed,
      submittedAt: new Date(),
      ip: String(req.headers['x-forwarded-for'] ?? req.ip ?? '').split(',')[0].trim().slice(0, 60),
      userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300),
    };
    const done = await WorkVisit.updateOne({ _id: visit._id, 'review.submittedAt': null }, { $set: { review } });
    if (done.modifiedCount && isLowRating(parsed)) {
      await alertManagers({
        visit,
        title: `Low instant review ★${Math.min(parsed.artistRating, parsed.makeupRating)} — ${visit.customerName}`,
        body: `Artist ${parsed.artistRating}★, makeup ${parsed.makeupRating}★ from ${visit.customerName} (#${visit.bookingNumber}, ${visit.day}, ${visit.leadName}).${parsed.note ? ` "${parsed.note.slice(0, 200)}"` : ''} The team may still be there — please call now.`,
      });
    }
    return res.json({ otp: visit.completionGate.otp });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// ── the work-time report ─────────────────────────────────────────────────────────────────────────────────────────────────────

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const REPORT_CAP = 5000;
/** Everyone's figures: admin, manager, the Artist Head (role or flag). Anyone else sees only her own. */
const seesEveryone = (user) => ['admin', 'manager'].includes(String(user?.role ?? '').toLowerCase()) || isArtistHead(user);

// @route GET /api/work-visits/report?from=YYYY-MM-DD&to=YYYY-MM-DD[&employeeId=] — default: this month to today; at most a year
export const getWorkTimeReport = async (req, res) => {
  try {
    const today = todayIst();
    let from = DAY_RE.test(String(req.query.from ?? '')) ? String(req.query.from) : `${today.slice(0, 7)}-01`;
    let to = DAY_RE.test(String(req.query.to ?? '')) ? String(req.query.to) : today;
    if (from > to) [from, to] = [to, from];
    if (from < addDays(to, -366)) from = addDays(to, -366);

    const everyone = seesEveryone(req.user);
    let employeeId = '';
    if (everyone) {
      if (req.query.employeeId && mongoose.isValidObjectId(req.query.employeeId)) employeeId = String(req.query.employeeId);
    } else {
      employeeId = myEmployeeId(req);
      // a login not linked to a staff profile sees nothing — never everyone's
      if (!employeeId) return res.json({ from, to, today, everyone, employeeId: '', ...buildWorkTimeReport([], { today }) });
    }

    // all leads of the period (the team averages need everyone), never the codes or the token
    const visits = await WorkVisit.find({ day: { $gte: from, $lte: to } })
      .select(REPORT_HIDDEN_FIELDS)
      .sort({ day: -1 })
      .limit(REPORT_CAP)
      .lean();
    return res.json({ from, to, today, everyone, employeeId, capped: visits.length >= REPORT_CAP, ...buildWorkTimeReport(visits, { today, employeeId }) });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};
