import Booking from '../models/Booking.js';
import { isSalesRole, mayPickAtBooking } from '../utils/allocationAccess.js';
import { staffByUnit } from '../utils/bookingStaff.js';

// WHO CHANGES A BOOKING'S ARTISTS — in front of booking update (PUT /api/bookings/:id). The user's rule (2026-12-01): a salesperson
// chooses the artist only AT BOOKING TIME (the Add Booking "Artist" step, or her own booking within minutes of making it —
// utils/allocationAccess.js mayPickAtBooking). After that only CRM, the Artist Head or a manager change who works a booking.
//
// So a save from a salesperson that puts someone new on a package or takes someone off it (artists and assistants — drivers are not
// artists) is refused: 403 ARTIST_EDIT_NOT_ALLOWED. The same people sent back unchanged — the app sends the staff with every save —
// pass, and so does everything else in the save. A failure here lets the save through. ARTIST_EDIT_LOCK=off switches it off.

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const PICK = 'bookingItems assignedStaff createdBy';

/** The people (not drivers) on each package, as a list of sorted id-lists — packages with nobody left out. */
const teamsOf = (booking) =>
  [...staffByUnit(booking).values()]
    .map((list) => [...new Set(list.filter((s) => s?.roleType !== 'driver').map((s) => idOf(s.employeeId)).filter(Boolean))].sort().join(','))
    .filter(Boolean)
    .sort();

/**
 * Did [after] put anyone on, or take anyone off, the packages of [before]? Compared as the teams on the packages, whatever their order,
 * dates or times — so adding a package with nobody on it, reordering the packages or moving the date is not an artist change (audit
 * C5). A package with an artist removed is.
 */
export const artistsChanged = (before, after) => {
  const b = teamsOf(before);
  const a = teamsOf(after);
  return b.length !== a.length || b.some((t, i) => t !== a[i]);
};

export const artistEditPermission = async (req, res, next) => {
  try {
    if (String(process.env.ARTIST_EDIT_LOCK ?? '').trim().toLowerCase() === 'off') return next();
    if (!isSalesRole(req.user)) return next();
    const body = req.body ?? {};
    if (!Array.isArray(body.assignedStaff) && !Array.isArray(body.bookingItems)) return next();
    const stored = await Booking.findById(req.params.id).select(PICK).lean();
    if (!stored) return next(); // the controller answers 404
    if (mayPickAtBooking(req.user, stored)) return next(); // her own booking, just made: still booking time
    const after = {
      ...stored,
      ...(Array.isArray(body.assignedStaff) ? { assignedStaff: body.assignedStaff } : {}),
      ...(Array.isArray(body.bookingItems) ? { bookingItems: body.bookingItems } : {}),
    };
    if (!artistsChanged(stored, after)) return next();
    return res.status(403).json({
      code: 'ARTIST_EDIT_NOT_ALLOWED',
      message: 'The artist is chosen at booking time. To change it now, ask CRM (or the Artist Head).',
    });
  } catch (err) {
    console.error('artist edit permission check failed (request let through):', err.message);
    return next();
  }
};
