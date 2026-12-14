// The reason a lead did not book: a code (to count and report) plus free text. Rules only; the database side is
// services/notBookedReason.js. The codes are an ASSUMPTION to confirm (plans/router-spec-ads-number.md section 8).

export const NOT_BOOKED_CODES = ['price', 'chose_other_artist', 'date_not_available', 'plan_changed', 'not_ready_yet', 'location_not_served', 'package_fit', 'no_response', 'other'];
export const NOT_BOOKED_SOURCES = ['customer_tap', 'sales'];
export const TEXT_MAX = 500;

const text = (v, max) => String(v ?? '').trim().slice(0, max);

/**
 * Checks { code, text? }: { ok, value: { code, text }, errors }. An unknown code is refused; `other` needs a text.
 * `required: false` lets an empty code through as { ok: true, value: null } (the existing Lost dialog before the reason code is mandatory).
 */
export const validateNotBooked = (body = {}, { required = true } = {}) => {
  const code = text(body?.code, 40);
  if (!code) return required ? { ok: false, value: null, errors: ['A reason code is required.'] } : { ok: true, value: null, errors: [] };
  if (!NOT_BOOKED_CODES.includes(code)) return { ok: false, value: null, errors: [`"code" must be one of ${NOT_BOOKED_CODES.join(', ')}.`] };
  const t = text(body?.text, TEXT_MAX + 1);
  if (t.length > TEXT_MAX) return { ok: false, value: null, errors: [`"text" can be at most ${TEXT_MAX} characters.`] };
  if (code === 'other' && !t) return { ok: false, value: null, errors: ['Write what the reason was when the code is "other".'] };
  return { ok: true, value: { code, text: t }, errors: [] };
};

/** The field on the lead after a new reason (source and who are set by the caller). */
export const newReason = ({ code, text: t }, source, capturedBy, now = new Date()) => ({ code, text: t, source, capturedAt: now, capturedBy: String(capturedBy ?? '') });

/** What the lead view and the reopen answer show: { code, text } or null. */
export const reasonView = (r) => (r && r.code ? { code: r.code, text: r.text ?? '' } : null);

/** { items: [{ code, count }] } from the grouped rows, every known code present, biggest first. */
export const reasonCounts = (groups = []) => {
  const map = Object.fromEntries(NOT_BOOKED_CODES.map((c) => [c, 0]));
  for (const g of groups) if (g._id in map) map[g._id] = g.n;
  return Object.entries(map).map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count || NOT_BOOKED_CODES.indexOf(a.code) - NOT_BOOKED_CODES.indexOf(b.code));
};
