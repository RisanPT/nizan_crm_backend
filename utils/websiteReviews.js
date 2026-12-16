// Pure rules for client reviews shown on the Team N website.
// Only what is safe to publish leaves the server: first name + initial,
// rating, wedding month and the client's own testimonial. Never the phone,
// venue, booking number, artist names or internal scores.

export const WEBSITE_REVIEWS_LIMIT = 24;

// Mongo filter for reviews the website may show. The consent and text checks
// repeat the approval rule, so withdrawing either hides the review at once.
export const WEBSITE_REVIEW_FILTER = Object.freeze({
  status: 'submitted',
  showOnWebsite: true,
  marketingConsent: true,
  testimonial: { $nin: ['', null] },
});

// Why a review cannot be put on the website, or '' when it can.
export const websiteBlockReason = (review) => {
  if (!review || review.status !== 'submitted') return 'Only submitted reviews can be shown on the website.';
  if (!review.marketingConsent) return 'The client did not allow their review to be used for marketing.';
  if (!String(review.testimonial || '').trim()) return 'This review has no testimonial to show.';
  return '';
};

// "anjana  krishnan" → "Anjana K."; "Anjana" → "Anjana"; '' → "Team N Bride".
export const displayName = (fullName) => {
  const parts = String(fullName || '')
    .replace(/[^\p{L}\s.'-]/gu, ' ')
    .split(/\s+/)
    .map((p) => p.replace(/^[.'-]+|[.'-]+$/g, ''))
    .filter(Boolean);
  if (parts.length === 0) return 'Team N Bride';
  const cap = (s) => s.charAt(0).toLocaleUpperCase('en-IN') + s.slice(1).toLocaleLowerCase('en-IN');
  const first = cap(parts[0]);
  if (parts.length === 1) return first;
  return `${first} ${parts[parts.length - 1].charAt(0).toLocaleUpperCase('en-IN')}.`;
};

// "2026-11" from the wedding date (IST), or null.
const monthOf = (d) => {
  if (!d) return null;
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return null;
  const ist = new Date(date.getTime() + 330 * 60_000);
  return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}`;
};

const rating = (v) => {
  const n = Math.round(Number(v));
  return n >= 1 && n <= 5 ? n : null;
};

export const toPublicReview = (r) => ({
  id: String(r._id),
  name: displayName(r.brideName),
  rating: rating(r.overall),
  month: monthOf(r.weddingDate),
  text: String(r.testimonial || '').trim().slice(0, 1200),
});
