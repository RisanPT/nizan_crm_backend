// WHO MAY READ the clients' reviews (pure — tests/reviewAccess.test.js). A review carries the client's phone, her answers and the
// team's internal notes, and its form link lets anyone fill it in, so it is not for every login:
//   - the client-facing staff (management, CRM, Sales, Accounts) read and send them — the Client Reviews screen;
//   - the Artist Head reads the figures (her dashboard and the artist directory) and one artist's reviews;
//   - an artist reads her OWN figures (GET /api/reviews/artist/<her employee id>), nobody else's;
//   - leadership reads (middleware/ceoGuard.js refuses their writes).
import { isLeadership } from './leadership.js';
import { roleGroupOf } from './userAccess.js';
import { isArtistHead } from './allocationAccess.js';

const lc = (v) => String(v ?? '').trim().toLowerCase();
const idOf = (v) => (v == null ? '' : String(v._id ?? v));

/** Management, CRM, Sales, Accounts (by role, or a role granted the sales / payables screens) and leadership. */
export const isClientReviewStaff = (u) => {
  if (!u) return false;
  if (['admin', 'manager'].includes(lc(u.role)) || isLeadership(u)) return true;
  if (['crm', 'sales', 'accounts'].includes(roleGroupOf(u.role)) || lc(u.role) === 'regional_manager') return true;
  const perms = (u.permissions ?? []).map(String);
  return perms.includes('sales') || perms.some((p) => p.startsWith('sales.')) || perms.includes('payables');
};

/** The list, one review, and editing the internal block (the last also checks its own roles). */
export const mayReadClientReviews = (u) => isClientReviewStaff(u);

/** The figures across all reviews (averages, the per-artist table). */
export const mayReadReviewAnalytics = (u) => isClientReviewStaff(u) || isArtistHead(u);

/** One artist's figures: the staff above, the Artist Head, or the artist herself. */
export const mayReadArtistReviews = (u, employeeId) =>
  isClientReviewStaff(u) || isArtistHead(u) || (!!idOf(u?.employeeId) && idOf(u.employeeId) === String(employeeId ?? ''));

/** Make / fetch a work's review link (the "Send Review" button). Not the artists: the link lets anyone answer for the client. */
export const maySendReviewLink = (u) => isClientReviewStaff(u) || isArtistHead(u);

/** A review as the staff screens get it: the form's secret (token) and the flag history never leave the server. */
export const reviewForStaff = (r) => {
  if (!r) return r;
  const { token, flagHistory, ...rest } = r;
  return rest;
};
