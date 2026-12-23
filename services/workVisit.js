// Sending the day-of codes and links to the client (email first, WhatsApp as the fallback button) and telling the managers.
// Everything here is best-effort: a failed send is recorded on the visit (the artist sees it and can use the other way or Bypass),
// never thrown.
import WhatsAppSend from '../models/WhatsAppSend.js';
import { sendMail, transporter } from '../utils/mailer.js';
import { isTeamnChatConfigured, sendTeamnChatTemplate, toWhatsAppPhone } from '../utils/teamnChat.js';
import { notifyRoles, MANAGER_AND_ADMIN_ROLES, NOTIFICATION_TYPES } from '../utils/notify.js';
import { arrivalEmail, reviewEmail, firstName, usableEmail } from '../utils/workVisit.js';

const flag = (name) => String(process.env[name] || '').trim().toLowerCase() === 'true';

// Each message has its own switch: OFF until TeamN Chat says the template is approved.
//   WORK_VISIT_OTP_WHATSAPP=true     template WORK_VISIT_OTP_TEMPLATE    (default artist_arrival_otp — Meta "Authentication")
//   WORK_VISIT_REVIEW_WHATSAPP=true  template WORK_VISIT_REVIEW_TEMPLATE (default instant_review_request — "Utility")
export const workVisitWhatsAppConfig = () => ({
  arrival: {
    enabled: flag('WORK_VISIT_OTP_WHATSAPP'),
    template: String(process.env.WORK_VISIT_OTP_TEMPLATE || '').trim() || 'artist_arrival_otp',
  },
  review: {
    enabled: flag('WORK_VISIT_REVIEW_WHATSAPP'),
    template: String(process.env.WORK_VISIT_REVIEW_TEMPLATE || '').trim() || 'instant_review_request',
  },
  channel: String(process.env.WORK_VISIT_WHATSAPP_CHANNEL || '').trim() || 'crm',
});

const companyFrom = () => process.env.NODEMAILER_EMAIL || 'noreply@teamnmakeover.local';

/** Email → { via: 'email', ok, error }. */
export const emailClient = async (booking, mail) => {
  const to = usableEmail(booking?.email);
  if (!to) return { via: 'email', ok: false, error: 'No real email on the booking.' };
  if (!transporter) return { via: 'email', ok: false, error: 'Email is not set up on the server.' };
  const ok = await sendMail(transporter, { from: companyFrom(), to, subject: mail.subject, html: mail.html });
  return { via: 'email', ok, error: ok ? '' : 'The email could not be sent.' };
};

export const sendArrivalEmail = (booking, visit, otp) =>
  emailClient(booking, arrivalEmail({ customerName: booking.customerName, artistName: visit.leadName, otp }));

export const sendReviewEmail = (booking, visit, url) =>
  emailClient(booking, reviewEmail({ customerName: booking.customerName, artistName: visit.leadName, url }));

/**
 * WhatsApp through TeamN Chat → { via: 'whatsapp', ok, error }. [kind] 'arrival' (body = the code) or 'review'
 * (body = first name, artist; button = the review token). [n] makes each press its own reference (TeamN Chat drops repeats of one).
 */
export const sendWhatsApp = async ({ kind, booking, visit, otp = '', token = '', n = 1, user = null }) => {
  const cfg = workVisitWhatsAppConfig();
  const c = cfg[kind];
  if (!c?.enabled) return { via: 'whatsapp', ok: false, error: 'WhatsApp for this message is not switched on yet (template waiting for approval). Use Bypass if needed.' };
  if (!isTeamnChatConfigured()) return { via: 'whatsapp', ok: false, error: 'WhatsApp is not connected on the server.' };
  const phone = toWhatsAppPhone(booking?.phone);
  if (phone.length < 11) return { via: 'whatsapp', ok: false, error: 'No valid phone number on the booking.' };
  const reference = `wv-${visit._id}-${kind}-${n}`;
  const params =
    kind === 'arrival'
      ? { bodyParams: [otp] } // the Copy code button fills itself (TeamN Chat, 2026-12-23)
      : { bodyParams: [firstName(booking.customerName), String(visit.leadName || 'your artist').slice(0, 60)], buttonParams: [token] };
  const result = await sendTeamnChatTemplate({
    template: c.template,
    phone,
    ...params,
    reference,
    channel: cfg.channel,
    customerName: booking.customerName,
    sentBy: user?.name,
  });
  const ok = result?.body?.ok === true;
  const error = ok ? '' : String(result?.body?.detail || result?.body?.error || `TeamN Chat answered HTTP ${result?.status}.`).slice(0, 300);
  try {
    await WhatsAppSend.create({
      mode: 'template',
      kind: 'work_visit',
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
      sentByName: user?.name ?? '',
    });
  } catch (err) {
    console.error('WhatsAppSend log failed:', err?.message || err);
  }
  return { via: 'whatsapp', ok, error };
};

/** Tell the managers (+ admins) about something on a work day: a bypass, a lock-out, a low instant review. */
export const alertManagers = async ({ visit, title, body, user = null }) =>
  notifyRoles({
    roles: MANAGER_AND_ADMIN_ROLES,
    type: NOTIFICATION_TYPES.WORK_VISIT_ALERT,
    title,
    body,
    bookingId: visit?.booking ?? null,
    link: visit?.booking ? `/booking/manage/${visit.booking}` : '',
    createdBy: user?._id ?? null,
    excludeUserId: user?._id ?? null,
  });
