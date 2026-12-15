// WHO is in the artists' portfolio and who may judge their work (pure — tests/portfolioAccess.test.js).
//   - a portfolio artist: a login with the `artist` role (artists and assistants) linked to her Employee record;
//   - "her work": a booking she is on — the whole booking or one of its packages — never as its driver (teamOfBooking leaves
//     drivers out; utils/crmCare.js isOnBookingTeam counts them, which is right for the care calls but not for a portfolio);
//   - the reviewers above the artists: the Artist Head (role or flag), the Creative Director (flag) and management.
import { teamOfBooking } from './workReview.js';
import { isArtistHead } from './allocationAccess.js';
import { isLeadership } from './leadership.js';

const lc = (v) => String(v ?? '').trim().toLowerCase();
const idOf = (v) => (v == null ? '' : String(v._id ?? v));

/** An artist (or assistant) with her own portfolio: the `artist` role and a linked Employee. */
export const isPortfolioArtist = (u) => lc(u?.role) === 'artist' && !!idOf(u?.employeeId);

/** Is [employeeId] one of the artists on [booking] (booking-level or a package; drivers never count)? */
export const isWorkArtist = (booking, employeeId) => {
  const id = idOf(employeeId);
  return !!id && teamOfBooking(booking).some((m) => m.id === id);
};

/** May write the Artist Head's review of an artist's work, and read the reviews artists write of each other. */
export const canHeadReview = (u) => ['admin', 'manager'].includes(lc(u?.role)) || isArtistHead(u) || u?.creativeDirector === true;

/** May open the portfolio screens at all: the artists themselves and the reviewers above them. */
export const canOpenPortfolio = (u) => isPortfolioArtist(u) || canHeadReview(u);

/**
 * Who adds works to the Artist Gallery (Dropbox links, Instagram credits) and takes them out: ONLY the Creative Director, admin and
 * management (the owner's rule, 2026-12-03). Marketing and the Artist Head see the gallery but do not add to it.
 */
export const mayManageGallery = (u) => ['admin', 'manager'].includes(lc(u?.role)) || u?.creativeDirector === true;

/**
 * Sees the Artist Gallery (every artist's finished work, with the bride) and plays its works, but adds, credits, removes and reviews
 * nothing: the CEO and the Executive Director (the user, 2026-12-04: "CEO needs show the portfolio"; middleware/ceoGuard.js refuses
 * their writes anyway). Marketing and the Creative Director are let in by contentController.canEnterCreative.
 */
export const isGalleryViewer = (u) => isLeadership(u);

/**
 * May set a person's skills (makeup / hair / draping — the parts her portfolio is credited by; utils/workParts.js): the Creative
 * Director, admin and management, the Artist Head, and HR.
 */
export const maySetSkills = (u) => mayManageGallery(u) || isArtistHead(u) || lc(u?.role) === 'hr';

/**
 * May open a portfolio work OUTSIDE the app — its Dropbox link, the file itself? Only the Creative Director, admin / management,
 * Marketing ([creative] = canEnterCreative(u), which needs the role's permissions) and leadership. Everyone else — the artists and
 * assistants, the Artist Head, HR, the review panel — sees the work only inside the app, protected: no Dropbox link, a play address
 * bound to their login, their name over the video, screen recording blocked where the phone allows (the user, 2026-12-09: "Artists +
 * reviewers only").
 */
export const opensPortfolioOutside = (u, { creative = false } = {}) => creative === true || mayManageGallery(u) || isGalleryViewer(u);

