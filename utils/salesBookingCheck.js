// Which bookings the Sales Dashboard counts, and why the others are left out — so its Bookings figure can be checked booking by
// booking against Sales → Monthly Bookings (the app's lib/core/config/sales_rules.dart applies the same rule there).
//
//   counted      a sale: confirmed / completed / any other live status, entered by someone whose bookings count toward sales
//   waiting      not confirmed yet: a booking request still pending, or a draft
//   cancelled    cancelled, rejected or lost
//   non_paying   a live no-income work — influencer collaboration, marketing shoot or complimentary (utils/workType.js):
//                charged nothing, so never a sale; its value given is shown beside it
//   not_counted  a live booking entered by a user switched out of sales totals (Settings → Users, "Count in sales totals")
//
// "counted" is exactly dashboardController.isSale(b) && counts(b) — the rule behind every sales figure.

import { isNonPayingWork } from './workType.js';

export const CHECK_BUCKETS = ['counted', 'waiting', 'cancelled', 'non_paying', 'not_counted'];

const CANCELLED = ['cancelled', 'canceled', 'rejected', 'lost'];
const WAITING = ['pending', 'draft'];

const lc = (v) => String(v ?? '').trim().toLowerCase();

/// The bucket of one booking. [counts] = whether it counts toward sales totals (false when its creator is switched off, or
/// it is a no-income work); [workType] = Booking.workType.
export const bookingBucket = (status, counts = true, workType = 'client') => {
  const s = lc(status);
  if (CANCELLED.includes(s)) return 'cancelled';
  if (WAITING.includes(s)) return 'waiting';
  if (isNonPayingWork(String(workType ?? ''))) return 'non_paying';
  return counts === false ? 'not_counted' : 'counted';
};

/// How many bookings of a period fall in each bucket. Each booking carries `status`, `counts` and `workType` (as loadBookings
/// gives them); valueGiven = what the period's no-income works would have cost a client.
export const bookingCheck = (bookings) => {
  const out = { total: 0, counted: 0, waiting: 0, cancelled: 0, nonPaying: 0, notCounted: 0, valueGiven: 0 };
  for (const b of bookings) {
    out.total += 1;
    const k = bookingBucket(b.status, b.counts, b.workType);
    if (k === 'not_counted') out.notCounted += 1;
    else if (k === 'non_paying') {
      out.nonPaying += 1;
      out.valueGiven += Number(b.valueGiven) || 0;
    } else out[k] += 1;
  }
  out.valueGiven = Math.round(out.valueGiven * 100) / 100;
  return out;
};
