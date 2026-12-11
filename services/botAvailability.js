// The bot's availability check — the database side (the rules: utils/botAvailability.js, utils/bookingWindow.js).
// Read-only. It uses the CRM's own capacity count (slotAvailability: the day's capacity, blocked dates, live bookings) and takes off the
// places the client app is holding; the booking window is the market's, from the agent settings. It never reserves or books anything.
import SlotHold from '../models/SlotHold.js';
import { slotAvailability } from '../controllers/slotController.js';
import { bookingRoute } from '../utils/bookingWindow.js';
import { windowDaysFor, MARKETS } from '../utils/agentSettings.js';
import { decideAvailability, heldPlaces } from '../utils/botAvailability.js';
import { dayKey } from '../utils/slots.js';
import { holdHalves } from '../utils/websiteAvailability.js';
import { isDay, todayIst } from '../utils/istDate.js';
import { loadAgentSettings } from './agentSettings.js';

const DEFAULT_MARKET = 'kerala';

/** query: { date, district, market }. Returns { ok, availability: { date, bookable, reason, freeCapacity, route } } or { ok: false, status, errors }. */
export const checkBotAvailability = async (query = {}, today = todayIst()) => {
  const date = String(query.date ?? '').trim();
  const market = String(query.market ?? DEFAULT_MARKET).trim().toLowerCase();
  if (!MARKETS.includes(market)) return { ok: false, status: 400, errors: [`"market" must be one of ${MARKETS.join(', ')}.`] };
  if (date && (!isDay(date) || Number.isNaN(new Date(`${date}T00:00:00Z`).getTime()) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date)) {
    return { ok: false, status: 400, errors: ['"date" must be a real date as YYYY-MM-DD.'] };
  }

  const { settings } = await loadAgentSettings();
  const route = bookingRoute({ eventDate: date, today, windowDays: windowDaysFor(settings, market) });

  let capacity = null;
  let held = 0;
  if (date) {
    capacity = await slotAvailability(dayKey(`${date}T00:00:00+05:30`));
    const holds = await SlotHold.find({ dateStr: date, status: 'active', expiresAt: { $gt: new Date() } }).select('slot').lean();
    held = heldPlaces(holds, holdHalves);
  }
  const decision = decideAvailability({ route, capacity, held });
  return { ok: true, market, availability: { date, bookable: decision.bookable, reason: decision.reason, freeCapacity: decision.freeCapacity, route: route.route } };
};
