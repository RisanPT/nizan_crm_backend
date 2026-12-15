// Marketing Revenue — the loading (utils/marketingRevenue.js holds every rule). For [range] AND the period of the same length before it:
// the bookings MADE in them (any status — the rules keep the sales), the leads behind those bookings, every campaign, the daily spend
// records and the shoots of those days.
import Booking from '../models/Booking.js';
import Lead from '../models/Lead.js';
import Campaign from '../models/Campaign.js';
import CampaignDailyMetric from '../models/CampaignDailyMetric.js';
import MarketingShoot from '../models/MarketingShoot.js';
import { makeCountsTowardSales } from '../utils/salesRules.js';
import { ensureGstConfig } from './posting.js';
import { istStart, istEnd } from '../utils/istDate.js';
import { previousRange } from '../utils/marketingTeamStats.js';
import { revenueReport } from '../utils/marketingRevenue.js';

const BOOKING_FIELDS = 'leadId status totalPrice discountAmount createdBy createdAt bookingNumber region district';
const LEAD_FIELDS = 'campaignId source createdByName origin region district bookingId leadDate createdAt';
/** More than any two periods of a year will hold; the answer says so if it is ever reached. */
const BOOKING_CAP = 60000;

/** The Marketing Revenue answer for { from, to, brand }. */
export const marketingRevenue = async (range) => {
  const prev = previousRange(range);
  const [bookings, campaigns, metrics, shoots, countsTowardSales, gst] = await Promise.all([
    Booking.find({ createdAt: { $gte: istStart(prev.from), $lte: istEnd(range.to) } }).select(BOOKING_FIELDS).limit(BOOKING_CAP).lean(),
    Campaign.find().select('title channel platform brand status').limit(5000).lean(),
    CampaignDailyMetric.find({ day: { $gte: prev.from, $lte: range.to } }).select('campaignId day spend').limit(100000).lean(),
    MarketingShoot.find({ shootDate: { $gte: prev.from, $lte: range.to } }).select('title brand status shootDate approvedCost costStatus vendors costLines').limit(5000).lean(),
    makeCountsTowardSales(),
    ensureGstConfig(),
  ]);
  const bookingIds = bookings.map((b) => b._id);
  const leadIds = bookings.map((b) => b.leadId).filter(Boolean);
  const leads = bookingIds.length
    ? await Lead.find({ $or: [{ _id: { $in: leadIds } }, { bookingId: { $in: bookingIds } }] }).select(LEAD_FIELDS).lean()
    : [];
  return {
    ...revenueReport({ bookings, leads, campaigns, metrics, shoots, gst, countsTowardSales, range }),
    truncated: bookings.length >= BOOKING_CAP,
  };
};
