// WHO MAY DO WHAT with the smart booking allocation (pure — tests/allocationAccess.test.js). Leadership (CEO / Executive Director) reads
// everything and changes nothing (middleware/ceoGuard.js refuses their writes anyway).
import { isCrmHead, isCrmRole } from './crmAccess.js';
import { isLeadership } from './leadership.js';

const lc = (v) => String(v ?? '').trim().toLowerCase();
const isAdminish = (u) => ['admin', 'manager'].includes(lc(u?.role));
/** The Artist Head: the artist_head role, or a login flagged as the artists' head. */
export const isArtistHead = (u) => lc(u?.role) === 'artist_head' || u?.artistHead === true;

/** The Allocation Board, the Artist Management screen and the suggestions. */
export const mayViewAllocation = (u) => isAdminish(u) || isCrmRole(u) || isArtistHead(u) || lc(u?.role) === 'regional_artist_head' || isLeadership(u);
/** Give a work to a team (confirm a suggestion). Not sales, not the artists themselves. */
export const mayAllocate = (u) => isAdminish(u) || isCrmRole(u) || isArtistHead(u);
/** OK an EXTRA (4th) slot. */
export const mayApproveExtra = (u) => isAdminish(u) || isArtistHead(u);
/** Set up the teams (main artist, assistants, preferred places, rotation, slots) — the whole CRM team does this. */
export const mayManageTeams = (u) => isAdminish(u) || isCrmRole(u) || isArtistHead(u);
/** Change the rules (cut-off, 30 minutes, extras…): the CRM Head, the Artist Head, managers — not every CRM member. */
export const mayEditAllocationSettings = (u) => isAdminish(u) || isCrmHead(u) || isArtistHead(u);
/** The salespeople (they read their bookings' artist allocation, nothing more). */
export const isSalesRole = (u) => ['sales', 'sales_executive', 'sales_manager', 'salesmanager'].includes(lc(u?.role));
/** Read one booking's artist allocation (who has it, or why it waits): the allocation's readers and the salespeople. */
export const mayViewBookingAllocation = (u) => mayViewAllocation(u) || isSalesRole(u);
/** Switch the whole thing off / to shadow / on. */
export const mayChangeAllocationMode = (u) => isAdminish(u);

// ── the salesperson's pick AT BOOKING TIME ───────────────────────────────────
// The user's rule (2026-12-01): "the sales executive need only that booking time" — a salesperson chooses (or changes) the artist on the
// Add Booking "Artist" step, and once more right after saving when the slot she chose was just taken. After that only CRM, the Artist
// Head or a manager change it.

/** How long after a booking is made its maker may still choose its artist (a slot taken while she saved). */
export const BOOKING_TIME_PICK_MIN = 30;

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
/** The moment a booking was made — from its id (createdAt can be back-dated to the day the client booked). */
const madeAt = (booking) => {
  try {
    const id = booking?._id;
    if (id && typeof id.getTimestamp === 'function') return id.getTimestamp();
    const hex = String(id ?? '');
    return /^[0-9a-f]{24}$/i.test(hex) ? new Date(parseInt(hex.slice(0, 8), 16) * 1000) : null;
  } catch {
    return null;
  }
};

/**
 * May [user] — a salesperson — choose the artist of [booking] now? Only the person who made it, within BOOKING_TIME_PICK_MIN minutes of
 * making it. (Each package must also have no artist yet — services/artistAllocation.js checks that per package.)
 */
export const mayPickAtBooking = (user, booking, now = new Date()) => {
  if (!isSalesRole(user) || !booking) return false;
  if (!idOf(booking.createdBy) || idOf(booking.createdBy) !== idOf(user?._id)) return false;
  const made = madeAt(booking);
  if (!made) return false;
  const age = now.getTime() - made.getTime();
  return age >= -60_000 && age <= BOOKING_TIME_PICK_MIN * 60_000;
};
