// Deleting a booking (user 2026-12-18: "limit booking delete to managers for every booking"). Pure — tests/bookingDelete.test.js.
//
// A delete cannot be undone: its ledger voucher, advance, artist slots and leads go with it. So only a manager deletes — the admin, a
// manager, a sales manager, a regional manager or the CRM Head (utils/crmAccess.js). Everyone else cancels instead. A Marketing shoot's
// makeup booking is never deleted here: the shoot made it and keeps it — turning the shoot's Makeup off (or cancelling the shoot) in
// Marketing → Shoot Planner cancels it. Once cancelled, a manager may delete it.
import { isCrmHead } from './crmAccess.js';
import { isDeadWork, isMarketingShootWork } from './shootWork.js';

const lc = (v) => String(v ?? '').trim().toLowerCase();

export const BOOKING_DELETE_ROLES = ['admin', 'manager', 'sales_manager', 'regional_manager'];

/** May [user] delete a booking? */
export const mayDeleteBooking = (user) => BOOKING_DELETE_ROLES.includes(lc(user?.role)) || isCrmHead(user);

export const DELETE_MANAGERS_ONLY =
  'Only a manager deletes a booking (admin, manager, sales manager, regional manager or the CRM Head). Cancel it instead.';

/** A live Marketing shoot's makeup booking → why it is not deleted here; null when it may be. */
export const shootMakeupDeleteMessage = (b) => {
  if (!isMarketingShootWork(b) || !b?.shootId || isDeadWork(b)) return null;
  const name = String(b.customerName ?? '').trim() || 'This booking';
  return `${name} is a Marketing shoot's makeup — it is removed in Marketing → Shoot Planner (turn its Makeup off, or cancel the shoot), not deleted here.`;
};
