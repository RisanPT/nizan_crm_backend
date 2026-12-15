// WHO MAY DO WHAT with the booking intelligence (pure — tests/bookingIntel.test.js). Leadership reads everything and changes nothing
// (middleware/ceoGuard.js refuses their writes anyway).
import { isCrmHead, isCrmRole } from './crmAccess.js';
import { isArtistHead, isSalesRole } from './allocationAccess.js';
import { isLeadership } from './leadership.js';
import { roleGroupOf } from './userAccess.js';

const lc = (v) => String(v ?? '').trim().toLowerCase();
const isAdminish = (u) => ['admin', 'manager'].includes(lc(u?.role));
const isMarketing = (u) => roleGroupOf(u?.role) === 'marketing';
const isHr = (u) => lc(u?.role) === 'hr';
export const isSalesManager = (u) => ['sales_manager', 'salesmanager'].includes(lc(u?.role));

/** See the levels, the heat calendar, the dead slots and the date chip: the people who sell, fill and plan artist slots. */
export const mayViewBookingIntel = (u) =>
  isAdminish(u) || isLeadership(u) || isCrmRole(u) || isArtistHead(u) || lc(u?.role) === 'regional_artist_head' || isSalesRole(u) || isMarketing(u) || isHr(u);
/** Act on a dead slot (offered, filler work, a note) and on the open-dates worklist. */
export const mayActOnBookingIntel = (u) => isAdminish(u) || isCrmRole(u) || isArtistHead(u) || isSalesRole(u) || isMarketing(u);
/** Change the thresholds, the alerts switch and the auspicious days. */
export const mayEditBookingIntel = (u) => isAdminish(u) || isCrmHead(u) || isArtistHead(u) || isSalesManager(u);
/** A sales executive works only her own leads; managers, CRM and marketing see every lead. */
export const ownLeadsOnly = (u) => isSalesRole(u) && !isSalesManager(u);
