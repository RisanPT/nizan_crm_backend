// Can this date be booked by the AI? Decided from the booking window (utils/bookingWindow.js) and the day's capacity as the CRM already
// counts it (controllers/slotController.js slotAvailability, plus the client app's active slot holds, as the website calendar does).
// Read-only: nothing here reserves or books anything. The database side is services/botAvailability.js.

/** Places held by active client-app holds on a day (a full-day hold takes both halves). `holdHalves` is utils/websiteAvailability.js. */
export const heldPlaces = (holds, holdHalves) => holds.reduce((n, h) => n + holdHalves(h.slot).length, 0);

/**
 * route     from bookingRoute (utils/bookingWindow.js)
 * capacity  { capacity, booked, blocked } from slotAvailability, or null when there is no date to look at
 * held      places held by the client app on that day
 * Returns { bookable, reason, freeCapacity }. The reason is the window's when the date is not the AI's to book, else why the day cannot take one.
 */
export const decideAvailability = ({ route, capacity, held = 0 }) => {
  if (!capacity) return { bookable: false, reason: route.reason, freeCapacity: null };
  const freeCapacity = capacity.blocked ? 0 : Math.max(0, (capacity.capacity ?? 0) - (capacity.booked ?? 0) - held);
  if (route.route !== 'ai' && route.route !== 'ai_on_existing_quote') return { bookable: false, reason: route.reason, freeCapacity };
  if (capacity.blocked) return { bookable: false, reason: 'date_blocked', freeCapacity };
  if (freeCapacity <= 0) return { bookable: false, reason: 'day_full', freeCapacity };
  return { bookable: true, reason: route.reason, freeCapacity };
};
