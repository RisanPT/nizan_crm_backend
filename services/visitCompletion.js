// A work day closed by a login that must not save bookings (a temporary artist): the SERVER completes the work, then does what saving a
// booking as completed does (bookingController updateBooking): the status history, the invoice number and email, the accounts posting,
// the detailed review request, the bride's upload link, the shoot plan, the booking records. Prices, dates, staff: never touched.
import Booking from '../models/Booking.js';
import WorkVisit from '../models/WorkVisit.js';
import { bookingCanComplete, usableEmail } from '../utils/workVisit.js';
import { completionAfterVisit } from '../utils/visitCompletion.js';
import { recordStatusChange } from '../utils/crmBookingAudit.js';
import { isNonPayingWork } from '../utils/workType.js';
import { isShootWorkType } from '../utils/shootWork.js';
import { ensureInvoiceNumber } from '../utils/invoiceNumber.js';
import { sendCompletionInvoiceEmail } from '../utils/bookingInvoiceEmail.js';
import { postDoc, safePost } from './posting.js';
import { recordBookingChange } from './bookingIntel.js';
import { afterWorkSaved } from './shootWork.js';
import { ensureReviewForBooking } from '../controllers/reviewController.js';
import { clientMediaUrlFor } from '../controllers/clientMediaController.js';

/// Each follow-up on its own: one that fails is noted and never undoes the completed work.
const step = async (what, fn) => {
  try {
    return await fn();
  } catch (e) {
    console.error(`[visit completion] ${what}:`, e?.message ?? e);
    return null;
  }
};

const afterCompleted = async (booking, before, user) => {
  if (!booking.completionInvoiceSentAt && !isNonPayingWork(booking)) {
    await step('invoice', async () => {
      const invoiceNumber = await ensureInvoiceNumber(booking._id);
      if (invoiceNumber && !booking.invoiceNumber) booking.set({ invoiceNumber });
      if (booking.legacyBooking || !usableEmail(booking.email)) return;
      if (await sendCompletionInvoiceEmail(booking)) {
        await Booking.updateOne({ _id: booking._id }, { $set: { completionInvoiceSentAt: new Date() } });
      }
    });
  }
  await safePost(() => postDoc('Booking', booking.toObject(), user?._id || null));
  await step('review request', () => ensureReviewForBooking(booking, user));
  await step('upload link', () => clientMediaUrlFor(booking, user));
  if (isShootWorkType(booking.workType)) await step('shoot plan', () => afterWorkSaved(booking._id, { user, before: { workType: before.workType } }));
};

/**
 * After a lead closed [day] of [bookingId]: completes what is done. → 'booking' (the booking is completed), 'day' (that day's work
 * only), '' (nothing to change). Throws only when the booking itself could not be saved.
 */
export const completeAfterVisit = async ({ bookingId, day, user = null }) => {
  const booking = await Booking.findById(bookingId);
  if (!booking) return '';
  const before = booking.toObject();
  const visits = await WorkVisit.find({ booking: booking._id, day }).select('leadId day closedAt').lean();
  const closed = visits.filter((v) => v.closedAt).map((v) => String(v.leadId));
  const plan = completionAfterVisit(before, day, closed, { bookingDone: bookingCanComplete(before, day, visits) });
  if (!plan) return '';

  for (const i of plan.lines) booking.bookingItems[i].status = 'completed';
  if (plan.booking) {
    recordStatusChange(booking, { from: before.status, to: 'completed', user });
    booking.status = 'completed';
  }
  await booking.save();
  await step('booking records', () => recordBookingChange({ before, after: booking.toObject(), user }));
  if (plan.booking) await afterCompleted(booking, before, user);
  return plan.booking ? 'booking' : 'day';
};
