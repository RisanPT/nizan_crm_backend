import Review from '../models/Review.js';
import Booking from '../models/Booking.js';
import WhatsAppSend from '../models/WhatsAppSend.js';
import { isTeamnChatConfigured, sendTeamnChatTemplate, toWhatsAppPhone } from '../utils/teamnChat.js';
import { formatWorkDate, reviewTemplateConfig } from './reviewAutoSend.js';

// Staff "Resend" from the Reviews screen's Not submitted list: sends the same
// approved `review_request` template, on the same TeamN Chat number, as the
// automatic next-day send (services/reviewAutoSend.js) — no local WhatsApp app.
//
// • Only a pending review. A submitted (or expired) one is refused.
// • Not twice within RESEND_COOLDOWN_MS of the last send (staff or automatic).
//   The review is claimed atomically by setting lastManualSentAt before the
//   call, so two quick taps or two staff can't both send; a failed send puts
//   lastManualSentAt back so staff can try again straight away.
// • TeamN Chat won't send the same template + phone + reference twice, and the
//   automatic send already used the booking number as the reference — so each
//   resend gets its own reference (`NB-1234-R2`, …) or it would never go out.
// • Success: manualSendCount + 1, lastManualSentAt, manualSentBy(Name); the
//   first staff send also sets manualSentAt (so the automatic send skips it).
// • Every attempt (ok or not) is logged in WhatsAppSend (mode template, kind review).

export const RESEND_COOLDOWN_MS = 10 * 60 * 1000;

const minutesLeft = (since, now) =>
  Math.max(1, Math.ceil((RESEND_COOLDOWN_MS - (now.getTime() - since.getTime())) / 60000));

/// The TeamN Chat reference for the n-th staff send of a review.
export const resendReference = (review, n) => `${review.bookingNumber || String(review._id)}-R${n}`;

/// Turns a failed TeamN Chat answer into the message staff see. Never passes
/// TeamN Chat's own status through (a 401 there would look like the CRM login
/// expiring in the app).
export const resendFailure = ({ status, body }) => {
  if (status === 409) return { status: 409, error: 'This client has opted out of WhatsApp messages.' };
  const detail = String(body?.detail || body?.error || `TeamN Chat answered HTTP ${status}.`).slice(0, 300);
  if (status === 503) return { status: 503, error: detail };
  return { status: 502, error: `WhatsApp send failed: ${detail}` };
};

const log = async (row) => {
  try {
    await WhatsAppSend.create(row);
  } catch (err) {
    console.error('WhatsAppSend log failed:', err?.message || err);
  }
};

/**
 * Resends one review's request. Returns { status, body } for the route:
 * body is { ok: true, duplicate, manualSendCount, lastManualSentAt } or
 * { ok: false, error }. [send] is injectable for tests.
 */
export const resendReviewRequest = async ({ reviewId, user, now = new Date(), send = sendTeamnChatTemplate }) => {
  const fail = (status, error) => ({ status, body: { ok: false, error } });

  const review = await Review.findById(reviewId).lean();
  if (!review) return fail(404, 'Review not found.');
  if (review.status === 'submitted') return fail(400, 'The client has already submitted this review.');
  if (review.status !== 'pending') return fail(400, 'This review is no longer open.');
  if (!isTeamnChatConfigured()) {
    return fail(503, 'WhatsApp is not connected yet — TEAMN_CHAT_KEY is missing on the server.');
  }

  const cutoff = new Date(now.getTime() - RESEND_COOLDOWN_MS);
  const lastSent = [review.lastManualSentAt, review.autoSentAt]
    .filter(Boolean)
    .map((d) => new Date(d))
    .sort((a, b) => b - a)[0];
  if (lastSent && lastSent > cutoff) {
    return fail(429, `Already sent at ${lastSent.toISOString()} — wait ${minutesLeft(lastSent, now)} min before resending.`);
  }

  const booking = review.booking
    ? await Booking.findById(review.booking).select('phone customerName').lean()
    : null;
  const phone = toWhatsAppPhone(review.customerPhone || booking?.phone);
  if (phone.length < 11 || phone.length > 15) return fail(400, "The client's WhatsApp number is missing or invalid.");
  const name = String(review.brideName || booking?.customerName || '').trim() || 'there';

  // Claim: only one resend at a time, and only while still pending + outside the cooldown.
  const prevLast = review.lastManualSentAt ?? null;
  const claimed = await Review.findOneAndUpdate(
    {
      _id: review._id,
      status: 'pending',
      $or: [{ lastManualSentAt: null }, { lastManualSentAt: { $lte: cutoff } }],
    },
    { $set: { lastManualSentAt: now } },
    { new: true }
  );
  if (!claimed) return fail(429, 'This review was just sent — please wait a few minutes before resending.');

  const n = (claimed.manualSendCount || 0) + 1;
  const reference = resendReference(claimed, n);
  const { template, channel } = reviewTemplateConfig();
  const sentByName = user?.name || user?.email || '';
  const result = await send({
    template,
    channel,
    phone,
    customerName: name,
    reference,
    bodyParams: [name, formatWorkDate(claimed.weddingDate || claimed.createdAt)],
    buttonParams: [claimed.token],
    sentBy: sentByName,
  });
  const ok = result?.body?.ok === true;
  const failure = ok ? null : resendFailure(result);

  await log({
    mode: 'template',
    kind: 'review',
    reference,
    bookingId: claimed.booking ?? null,
    customerName: name,
    phone,
    ok,
    httpStatus: Number(result?.status) || 0,
    error: ok ? '' : failure.error,
    documentId: ok && result.body.message_id != null ? String(result.body.message_id) : '',
    channel: String(result?.body?.channel || channel || ''),
    sentAs: 'template',
    cost: Number(result?.body?.cost) || 0,
    sentBy: user?._id ?? null,
    sentByName,
  });

  if (!ok) {
    // Put the claim back so staff can retry now.
    await Review.updateOne({ _id: claimed._id, lastManualSentAt: now }, { $set: { lastManualSentAt: prevLast } });
    return fail(failure.status, failure.error);
  }

  const set = { manualSentBy: user?._id ?? null, manualSentByName: sentByName };
  if (!claimed.manualSentAt && claimed.autoSendStatus !== 'sent') set.manualSentAt = now;
  await Review.updateOne({ _id: claimed._id }, { $set: set, $inc: { manualSendCount: 1 } });

  return {
    status: 200,
    body: {
      ok: true,
      duplicate: result.body.duplicate === true,
      manualSendCount: n,
      lastManualSentAt: now,
    },
  };
};
