// MARKETING CLIENTS — the loading half of GET /api/marketing/clients (utils/marketingClients.js holds the rules).
import Booking from '../models/Booking.js';
import Review from '../models/Review.js';
import Lead from '../models/Lead.js';
import Campaign from '../models/Campaign.js';
import { ensureGstConfig } from './posting.js';
import { istStart, istEnd } from '../utils/istDate.js';
import { clientRows, clientsReport } from '../utils/marketingClients.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));

// no street address, no money paid — only what the list shows
const BOOKING_FIELDS =
  'customerName phone email bookingNumber bookingDate createdAt status selectedDates region district districtId pincode venueGeo culture service eventSlot addons.service bookingItems.service bookingItems.eventSlot bookingItems.addons.service bookingItems.assignedStaff.artistName bookingItems.assignedStaff.roleType assignedStaff.artistName assignedStaff.roleType totalPrice discountAmount leadId';
// the bride's answers and what she agreed to — never the management block (staff scores, complaint flags, manager comments)
const REVIEW_FIELDS =
  'booking status sentAt createdAt submittedAt overall makeup hair saree brideScore nps lookMatch comfortable recommend bookAgain likedMost couldBeBetter testimonial marketingConsent tagConsent contactConsent instagram';
const BOOKING_CAP = 20000;

/** [q] from cleanClientsQuery → the report, with `truncated` when the period holds more bookings than one answer reads. */
export const marketingClients = async (q) => {
  const [found, gst] = await Promise.all([
    Booking.find({ bookingDate: { $gte: istStart(q.from), $lte: istEnd(q.to) } })
      .select(BOOKING_FIELDS)
      .sort({ bookingDate: 1 })
      .limit(BOOKING_CAP + 1)
      .lean(),
    ensureGstConfig(),
  ]);
  const truncated = found.length > BOOKING_CAP;
  const bookings = found.slice(0, BOOKING_CAP);
  const ids = bookings.map((b) => b._id);
  const leadIds = bookings.map((b) => b.leadId).filter(Boolean);
  const [reviews, leads] = await Promise.all([
    ids.length ? Review.find({ booking: { $in: ids } }).select(REVIEW_FIELDS).lean() : [],
    leadIds.length ? Lead.find({ _id: { $in: leadIds } }).select('source campaignId region district').lean() : [],
  ]);
  const campaignIds = [...new Set(leads.map((l) => idOf(l.campaignId)).filter(Boolean))];
  const campaigns = campaignIds.length ? await Campaign.find({ _id: { $in: campaignIds } }).select('title channel platform brand').lean() : [];
  const reviewsByBooking = new Map();
  for (const r of reviews) {
    const k = idOf(r.booking);
    if (!reviewsByBooking.has(k)) reviewsByBooking.set(k, []);
    reviewsByBooking.get(k).push(r);
  }
  const rows = clientRows({
    bookings,
    reviewsByBooking,
    leadsById: new Map(leads.map((l) => [idOf(l), l])),
    campaignsById: new Map(campaigns.map((c) => [idOf(c), c])),
    gst,
  });
  return { ...clientsReport(rows, q), truncated };
};
