// WHAT A CLOSED WORK DAY COMPLETES ON THE BOOKING (pure — tests/visitCompletion.test.js): the same rule as the app's
// Booking.completeVisitDay (Nizan_crm/lib/features/bookings/data/booking.dart), for the logins whose app must not save a booking
// (a temporary artist: her screen has no prices, so what she would send back would lose them — services/visitCompletion.js).
//
// • Only that day's packages whose lead has closed are completed; the other days stay to be done.
// • The booking itself is completed when [bookingDone] (its last day, every lead closed) or once every package is over.
// • One package over several dates holds one status: it is completed on its last date.
import { packagesOf } from './galleryWorks.js';

const OVER = new Set(['completed', 'cancelled', 'canceled', 'rejected', 'lost']);
const lc = (v) => String(v ?? '').trim().toLowerCase();
const idOf = (s) => (s?.employeeId ? String(s.employeeId._id ?? s.employeeId) : '');

/// The package's lead, as utils/workVisit.js dayLeads picks it: the staff marked 'lead', else its first artist.
const leadOf = (staff) => {
  const artists = (staff ?? []).filter((s) => s && s.roleType !== 'driver' && idOf(s));
  return idOf(artists.find((s) => s.roleType === 'lead') ?? artists[0]);
};

/**
 * → { lines: [index of each package to complete], booking: true when the booking itself is completed }, or null = nothing to change.
 * [closedLeads]: the staff ids (strings) of the leads who have closed [day].
 */
export const completionAfterVisit = (booking, day, closedLeads, { bookingDone = false } = {}) => {
  if (!booking || lc(booking.status) === 'completed') return null;
  const items = Array.isArray(booking.bookingItems) ? booking.bookingItems : [];
  if (items.length <= 1 && !bookingDone) return null;
  const closed = new Set([...(closedLeads ?? [])].map(String));
  const stateOf = (it) => lc(it?.status) || lc(booking.status);
  const pk = items.length ? packagesOf(booking) : [];
  const lines = items
    .map((_, i) => i)
    .filter((i) => {
      const state = stateOf(items[i]);
      if (!pk[i].days.includes(day) || OVER.has(state) || state === 'postponed') return false;
      if (bookingDone) return true;
      return pk[i].days[pk[i].days.length - 1] === day && closed.has(leadOf(pk[i].staff));
    });
  if (!lines.length && !bookingDone) return null;
  const allOver = items.length > 0 && items.every((it, i) => lines.includes(i) || OVER.has(stateOf(it)));
  return { lines, booking: bookingDone || allOver };
};
