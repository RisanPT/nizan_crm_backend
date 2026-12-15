// Booking intelligence endpoints (/api/booking-intel) — services/bookingIntel.js does the work; who may do what: utils/bookingIntelAccess.js.
import { mayActOnBookingIntel, mayEditBookingIntel, mayViewBookingIntel } from '../utils/bookingIntelAccess.js';
import { addDays, istDayKey } from '../utils/istDate.js';
import * as BIS from '../services/bookingIntel.js';

const handle = (gate, fn) => async (req, res) => {
  try {
    if (gate && !gate(req.user)) return res.status(403).json({ message: 'Booking intelligence is for sales, CRM, the Artist Head, marketing and managers.' });
    res.json(await fn(req));
  } catch (err) {
    if (err instanceof BIS.IntelError) return res.status(err.status).json({ message: err.message });
    console.error('[booking-intel]', err);
    return res.status(500).json({ message: 'Booking intelligence is not available right now.' });
  }
};
const today = () => istDayKey(new Date());
const range = (q, days) => {
  const from = String(q.from || today());
  return { from, to: String(q.to || addDays(from, days)) };
};

// GET /grid?from&to — every day × region: slots, demand, level (default: the next 60 days)
export const getGrid = handle(mayViewBookingIntel, (req) => BIS.intelGrid(range(req.query, 59)));
// GET /works?from&to — every package on every day, for the calendar's filters (client names only for those who act)
export const getWorks = handle(mayViewBookingIntel, (req) => BIS.intelWorks({ user: req.user, ...range(req.query, 29) }));
// POST /day-status { items: [{ key, day, regionId?, districtId?, pincode? }] } — the date chip for a page of leads
export const postDayStatus = handle(mayViewBookingIntel, (req) => BIS.dayStatuses(req.body?.items));
// GET /dead-slots?status&kind&regionId&from&to
export const getDeadSlots = handle(mayViewBookingIntel, (req) => BIS.listDeadSlots({ user: req.user, status: String(req.query.status || 'active'), kind: String(req.query.kind || ''), regionId: String(req.query.regionId || ''), from: String(req.query.from || ''), to: String(req.query.to || '') }));
// POST /dead-slots/:id/action { action: offered|filler|note|reopened, note }
export const postDeadSlotAction = handle(mayActOnBookingIntel, (req) => BIS.actOnDeadSlot(req.params.id, req.body ?? {}, req.user));
// POST /dead-slots/bulk { ids: [...], action: offered|filler|note, note } — the same action on many
export const postDeadSlotsBulk = handle(mayActOnBookingIntel, (req) => BIS.actOnDeadSlots(req.body?.ids, { action: req.body?.action, note: req.body?.note }, req.user));
// GET /today — what to do now: slots freed late, quiet days this week with their leads, Hot leads on last-slot dates, the waitlist
export const getToday = handle(mayViewBookingIntel, (req) => BIS.todayBoard({ user: req.user }));
// GET /results?weeks=8 — dead slots week by week: found, filled, filler, expired; fill rate; money at risk ahead
export const getResults = handle(mayViewBookingIntel, (req) => BIS.intelResults({ weeks: req.query.weeks }));
// GET /health — teams with no region, regions with works but no team
export const getHealth = handle(mayViewBookingIntel, () => BIS.intelHealth());
// POST /sweep — run the sweep now
export const postSweep = handle(mayEditBookingIntel, () => BIS.sweepDeadSlots());
// GET /open-date-leads?from&to&regionId&includeFull
export const getOpenDateLeads = handle(mayActOnBookingIntel, (req) =>
  BIS.openDateLeads({ user: req.user, from: String(req.query.from || ''), to: String(req.query.to || ''), regionId: String(req.query.regionId || ''), includeFull: req.query.includeFull === '1' || req.query.includeFull === 'true', limit: req.query.limit }),
);
// POST /leads/:id/offered { deadSlotId?, channel? }
export const postLeadOffered = handle(mayActOnBookingIntel, (req) => BIS.markLeadOffered(req.params.id, req.body ?? {}, req.user));
// POST /leads/:id/waitlist { day, on }
export const postLeadWaitlist = handle(mayActOnBookingIntel, (req) => BIS.setWaitlist(req.params.id, { day: req.body?.day, on: req.body?.on !== false }, req.user));
// GET /shadow?from&to — today's studio-wide count against the team count
export const getShadow = handle(mayViewBookingIntel, (req) => BIS.shadowReport(range(req.query, 29)));
// GET/PUT /settings
export const getSettings = handle(mayViewBookingIntel, async (req) => ({ ...(await BIS.settingsView()), canEdit: mayEditBookingIntel(req.user) }));
export const putSettings = handle(mayEditBookingIntel, async (req) => ({ ...(await BIS.saveIntelSettings(req.body ?? {}, req.user)), canEdit: true }));
// GET/POST /auspicious, DELETE /auspicious/:day
export const getAuspicious = handle(mayViewBookingIntel, (req) => BIS.listAuspicious({ from: String(req.query.from || ''), to: String(req.query.to || '') }));
export const postAuspicious = handle(mayEditBookingIntel, (req) => BIS.saveAuspicious(req.body ?? {}, req.user));
export const deleteAuspicious = handle(mayEditBookingIntel, (req) => BIS.removeAuspicious(req.params.day));
