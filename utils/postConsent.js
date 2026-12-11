// "CLIENT OK TO POST" (the user, 2026-12-10): may we post the bride's photos and videos (Instagram, ads)? Her answer comes from two
// places — her own tick in the review form ("You may use my review, photos or video for marketing", Review.marketingConsent) and what
// STAFF record on the booking (what she said at booking or on WhatsApp — models/PostConsent.js). The LATEST answer counts: she may
// change her mind. A review she sent WITHOUT the tick is a "no"; never asked = "unknown".
// It blocks nothing: the people who may take a video out of the app (the Creative Director, admin, Marketing, leadership —
// utils/portfolioAccess.js opensPortfolioOutside) see her answer on it, and the app asks before opening it in Dropbox without a yes.
// Pure rules here; services/postConsent.js reads the database.

export const CONSENT_ANSWERS = ['yes', 'no'];
export const MAX_CONSENT_NOTE = 300;

const fail = (message) => ({ ok: false, message });

/** What staff record ({ answer: 'yes' | 'no', note }) → { ok, value } or a refusal. */
export const cleanConsent = (body) => {
  const answer = String(body?.answer ?? '').trim().toLowerCase();
  if (!CONSENT_ANSWERS.includes(answer)) return fail('Choose Yes or No.');
  const note = String(body?.note ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_CONSENT_NOTE);
  return { ok: true, value: { answer, note } };
};

/** Her answer in the review form, once she sent it → { answer, source: 'review', at, byName, note, mayTag } or null. */
export const reviewAnswer = (r) =>
  r && r.status === 'submitted' && r.submittedAt
    ? { answer: r.marketingConsent === true ? 'yes' : 'no', source: 'review', at: r.submittedAt, byName: '', note: '', mayTag: r.tagConsent === true }
    : null;

/** Every answer on a booking, the newest first: [staff] = its PostConsent rows, [reviews] = her reviews. */
export const consentAnswers = ({ staff = [], reviews = [] } = {}) =>
  [
    ...staff.map((s) => ({ answer: s.answer, source: 'staff', at: s.at, byName: s.byName ?? '', note: s.note ?? '', mayTag: false })),
    ...reviews.map(reviewAnswer).filter(Boolean),
  ]
    .filter((a) => CONSENT_ANSWERS.includes(a.answer) && a.at && !Number.isNaN(new Date(a.at).getTime()))
    .sort((a, b) => new Date(b.at) - new Date(a.at));

export const NO_ANSWER = Object.freeze({ state: 'unknown', source: '', at: null, byName: '', note: '', mayTag: false });

/**
 * Where it stands → { state: 'yes' | 'no' | 'unknown', source: 'review' | 'staff' | '', at, byName, note, mayTag } — the latest answer.
 * [mayTag] = she may also be tagged (her own tick in the review form), with a yes.
 */
export const consentOf = (input) => {
  const all = consentAnswers(input);
  const last = all[0];
  if (!last) return { ...NO_ANSWER };
  const review = all.find((a) => a.source === 'review');
  return { state: last.answer, source: last.source, at: last.at, byName: last.byName, note: last.note, mayTag: last.answer === 'yes' && review?.mayTag === true };
};

/** The answer in words, as the app shows it. */
export const consentLabel = (state) =>
  ({ yes: 'Client OK to post', no: 'Client said no to posting', unknown: 'Client not asked about posting' })[state] ?? 'Client not asked about posting';

/**
 * The portfolio videos in an answer ([body], as a handler sends it): every plain object of a Dropbox work (source 'dropbox' with a
 * media type and an id) → [{ node, bookingId, itemId }]. Read only; the attach middleware writes `consent` onto them.
 */
export const dropboxWorksIn = (body, out = [], depth = 0) => {
  if (depth > 12 || body === null || typeof body !== 'object') return out;
  if (Array.isArray(body)) {
    for (const x of body) dropboxWorksIn(x, out, depth + 1);
    return out;
  }
  if (Object.getPrototypeOf(body) !== Object.prototype) return out;
  if (body.source === 'dropbox' && body.mediaType && (body.id || body.bookingId) && body.consent === undefined) {
    out.push({ node: body, bookingId: body.bookingId ? String(body.bookingId) : '', itemId: body.id ? String(body.id) : '' });
  }
  for (const v of Object.values(body)) if (v && typeof v === 'object') dropboxWorksIn(v, out, depth + 1);
  return out;
};
