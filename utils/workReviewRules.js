// The reviews of the artists' work — the rules (pure; tests/workReviewRules.test.js). Model: models/ArtistWorkReview.js.
//   - PEER: an artist reviews a colleague's published post she is NOT credited on (never her own work). The reviewed artist NEVER sees
//     it — only the Artist Head, the Creative Director, management and the one who wrote it.
//   - HEAD: the Artist Head (or the Creative Director, or management) reviews each artist on a work. The artist sees it.
// (The client's own review is the form the CRM sends: models/Review.js — shown to the artist without the team's internal notes.)
import { isWorkArtist, canHeadReview } from './portfolioAccess.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));

// (an artist does not review her own work — owner 2026-11-26)
export const REVIEW_KINDS = ['peer', 'head'];
export const RATING_AREAS = [
  { key: 'base', label: 'Base & skin' },
  { key: 'eyes', label: 'Eyes' },
  { key: 'lips', label: 'Lips' },
  { key: 'hair', label: 'Hair' },
  { key: 'draping', label: 'Draping' },
  { key: 'overall', label: 'Overall' },
];
export const MAX_REVIEW_TEXT = 1000;

const fail = (message, status = 400) => ({ ok: false, message, status });

/** A review as sent → { ok, value: { ratings, wentWell, improve } } or { ok: false, message }. Overall is needed; the rest optional. */
export const cleanReviewInput = (body) => {
  const b = body && typeof body === 'object' ? body : {};
  const raw = b.ratings && typeof b.ratings === 'object' ? b.ratings : {};
  const ratings = {};
  for (const { key, label } of RATING_AREAS) {
    const v = raw[key];
    if (v === undefined || v === null || v === '' || v === 0) continue;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 5) return fail(`${label}: give 1 to 5 stars.`);
    ratings[key] = n;
  }
  if (!ratings.overall) return fail('Give the work an overall rating (1 to 5 stars).');
  const text = (k, label) => {
    if (b[k] === undefined || b[k] === null) return { ok: true, value: '' };
    if (typeof b[k] !== 'string') return fail(`${label} must be text.`);
    const t = b[k].trim();
    return t.length > MAX_REVIEW_TEXT ? fail(`Keep "${label}" to ${MAX_REVIEW_TEXT} characters.`) : { ok: true, value: t };
  };
  const well = text('wentWell', 'What went well');
  if (!well.ok) return well;
  const better = text('improve', 'What to do better');
  if (!better.ok) return better;
  return { ok: true, value: { ratings, wentWell: well.value, improve: better.value } };
};

/** Why the artist [employeeId] may not review [artistId]'s work in the published post [post] (null = she may). */
export const peerReviewRefusal = ({ post, employeeId, artistId }) => {
  const credited = (post?.artistIds ?? []).map(idOf);
  if (!post || post.status !== 'published' || !credited.length) return fail('That post is not in the portfolios.', 404);
  if (!credited.includes(String(artistId ?? ''))) return fail('That artist is not credited on this post.', 404);
  if (String(artistId) === idOf(employeeId)) return fail('You cannot review your own work.', 403);
  if (credited.includes(idOf(employeeId))) return fail('You are credited on this post — you cannot review your own work.', 403);
  return null;
};

/**
 * Why [user] may not write the Artist Head's review of [artistId] on [booking] (null = they may). Never on a booking she worked herself —
 * her team-mates' work is judged by another head (2026-12-17: only her own name was refused). [closing]: accepting an open rejection
 * again — she may have left the booking since (or it was cancelled), and it must still be closable.
 */
export const headReviewRefusal = ({ user, booking, artistId, closing = false }) => {
  if (!canHeadReview(user)) return fail('Only the Artist Head, the Creative Director or management can review the artists\' work.', 403);
  if (idOf(user?.employeeId) && idOf(user.employeeId) === String(artistId)) return fail('You cannot write the head\'s review of your own work.', 403);
  if (idOf(user?.employeeId) && isWorkArtist(booking, user.employeeId)) return fail('You worked this booking yourself — another head reviews its artists.', 403);
  if (!closing && !isWorkArtist(booking, artistId)) return fail('That artist did not work this booking.', 404);
  return null;
};

/**
 * The reviews [viewer] may see, of the artist [artistId]. The reviewers above the artists see all of them. An artist sees the head's
 * reviews of her work, and the peer reviews SHE wrote — never what colleagues wrote about her.
 */
export const visibleReviews = (reviews, { viewer, artistId }) => {
  if (canHeadReview(viewer)) return reviews;
  const me = idOf(viewer?.employeeId);
  return (reviews ?? []).filter((r) => {
    if (r.kind === 'peer') return idOf(r.byEmployee) === me && !!me;
    return idOf(r.artistId) === me && String(artistId) === me && r.kind === 'head';
  });
};

/** A review as the screens show it. */
export const reviewOut = (r) => ({
  id: idOf(r),
  kind: r.kind,
  artistId: idOf(r.artistId),
  bookingId: r.bookingId ? idOf(r.bookingId) : null,
  postId: r.postId ? idOf(r.postId) : null,
  byName: r.byName ?? '',
  ratings: r.ratings ?? {},
  wentWell: r.wentWell ?? '',
  improve: r.improve ?? '',
  at: r.updatedAt ?? r.createdAt ?? null,
  createdAt: r.createdAt ?? null,
});

/** Average stars per area over [reviews] (one decimal; null when nobody rated that area). */
export const areaAverages = (reviews) => {
  const out = {};
  for (const { key } of RATING_AREAS) {
    const vals = (reviews ?? []).map((r) => Number(r.ratings?.[key])).filter((n) => n >= 1 && n <= 5);
    out[key] = vals.length ? Math.round((vals.reduce((t, n) => t + n, 0) / vals.length) * 10) / 10 : null;
  }
  return out;
};
