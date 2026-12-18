import mongoose from 'mongoose';
import User from '../models/User.js';
import Booking from '../models/Booking.js';
import { NON_PAYING_WORK_TYPES, isNonPayingWork } from './workType.js';

// Which bookings count toward SALES TOTALS (revenue figures).
//
// A booking is left out of every sales total when the CRM user who ENTERED it
// has "Count in sales totals" switched off (User.countInSalesTotals = false,
// Settings → Users). The bookings still appear in lists / calendar, and
// accounts, invoices, GST, client spend and artist earnings are unaffected.
// Mirrored in the app by lib/core/config/sales_rules.dart.
//
// A NO-INCOME work (Booking.workType influencer / marketing_shoot / complimentary — utils/workType.js) is
// left out of every sales total too: it is charged nothing, so it must not count as a booking made, pull
// the average order down or fill a sales target. Both helpers below apply it, so every sales figure that
// already used them leaves those works out without its own change.

const TTL_MS = 60 * 1000;
let cache = { ids: [], at: 0 };

/// Ids (strings) of users whose bookings must not count toward sales.
export const getSalesExcludedCreatorIds = async () => {
  if (Date.now() - cache.at < TTL_MS) return cache.ids;
  const users = await User.find({ countInSalesTotals: false })
    .select('_id')
    .lean();
  cache = { ids: users.map((u) => String(u._id)), at: Date.now() };
  return cache.ids;
};

/// Call after a user's countInSalesTotals changes so totals update at once.
export const invalidateSalesRules = () => {
  cache = { ids: [], at: 0 };
  nonPaying = { ids: new Set(), at: 0 };
};

let nonPaying = { ids: new Set(), at: 0 };

/// Ids (strings) of the no-income works — so the predicate below knows them even when a caller selected
/// only a few fields (every lean find still returns _id). Re-read each minute and after every booking save
/// (bookingController calls invalidateSalesRules). Without a database connection (unit tests) it is empty.
export const getNonPayingWorkIds = async () => {
  if (Date.now() - nonPaying.at < TTL_MS) return nonPaying.ids;
  if (mongoose.connection.readyState !== 1) return new Set();
  const rows = await Booking.find({ workType: { $in: NON_PAYING_WORK_TYPES } }).select('_id').lean();
  nonPaying = { ids: new Set(rows.map((r) => String(r._id))), at: Date.now() };
  return nonPaying.ids;
};

/// Mongo $match fragment keeping only bookings that count toward sales.
/// Combine with an existing filter: { $and: [filter, await salesCountMatch()] }.
/// No-income works are always left out (a booking with no workType is a client work).
export const salesCountMatch = async () => {
  const ids = await getSalesExcludedCreatorIds();
  const notFree = { workType: { $nin: NON_PAYING_WORK_TYPES } };
  if (ids.length === 0) return notFree;
  return {
    ...notFree,
    createdBy: { $nin: ids.map((id) => new mongoose.Types.ObjectId(id)) },
  };
};

/// Returns a predicate (booking) => bool for JS-side reduces. The booking must
/// carry `createdBy` (add it to any `.select(...)`). A no-income work is known by
/// its `workType` when selected, else by its _id.
/// { includeNonPaying: true } keeps the no-income works (Work Profit: their costs
/// are marketing cost) while still leaving out the excluded creators' bookings.
export const makeCountsTowardSales = async ({ includeNonPaying = false } = {}) => {
  const excluded = new Set(await getSalesExcludedCreatorIds());
  const freeIds = includeNonPaying ? new Set() : await getNonPayingWorkIds();
  return (booking) =>
    !excluded.has(String(booking?.createdBy?._id ?? booking?.createdBy ?? '')) &&
    (includeNonPaying || (!isNonPayingWork(booking) && !freeIds.has(String(booking?._id ?? ''))));
};

// @route GET /api/bookings/sales-excluded-creators  (auth)
// The app uses this to apply the same rule to totals it computes itself.
export const getSalesExcludedCreatorsHandler = async (req, res) => {
  try {
    res.json({ creatorIds: await getSalesExcludedCreatorIds() });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};
