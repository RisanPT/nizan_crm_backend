// The booking window: the AI books and quotes only an event at least `windowDays` days after the day of the booking step; nearer dates
// go to the sales team. A quote made while the date was far enough stays bookable until it expires (a new or changed quote does not).
// Dates are plain 'YYYY-MM-DD' days in Indian time, so the result never depends on the server's clock zone.

const DAY_MS = 86_400_000;

const dayNumber = (ymd) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd ?? ''));
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  // Reject 2026-02-31 and the like.
  return back.getUTCFullYear() === y && back.getUTCMonth() === mo - 1 && back.getUTCDate() === d ? Math.round(t / DAY_MS) : null;
};

/** Whole days from one day to another (negative when `to` is earlier); null when either is not a real date. */
export const daysBetween = (fromYmd, toYmd) => {
  const a = dayNumber(fromYmd);
  const b = dayNumber(toYmd);
  return a == null || b == null ? null : b - a;
};

/**
 * Who handles this date?
 *   eventDate  — the wedding date asked for ('YYYY-MM-DD'), or empty
 *   today      — the day of the booking step ('YYYY-MM-DD', IST)
 *   windowDays — the setting for the market
 *   quote      — the customer's latest quote, or null: { issuedOn, validUntil, eventDate, changed }
 * Returns { route, reason, daysAhead }:
 *   'ask_date'              no usable date yet — the agent asks for it (or the month)
 *   'ai'                    the date is far enough
 *   'ai_on_existing_quote'  nearer than the window now, but a still-valid, unchanged quote was made while it was far enough
 *   'sales'                 the sales team takes over (reason says why)
 */
export const bookingRoute = ({ eventDate, today, windowDays, quote = null }) => {
  const daysAhead = daysBetween(today, eventDate);
  if (daysAhead == null) return { route: 'ask_date', reason: 'missing_date', daysAhead: null };
  if (daysAhead < 0) return { route: 'sales', reason: 'past_date', daysAhead };
  if (daysAhead >= windowDays) return { route: 'ai', reason: 'inside_ai_window', daysAhead };

  if (quote) {
    const sameDate = quote.eventDate === eventDate;
    const stillValid = (daysBetween(today, quote.validUntil) ?? -1) >= 0;
    const madeEarlyEnough = (daysBetween(quote.issuedOn, eventDate) ?? -1) >= windowDays;
    if (sameDate && stillValid && madeEarlyEnough && !quote.changed) {
      return { route: 'ai_on_existing_quote', reason: 'quote_made_inside_window', daysAhead };
    }
    return { route: 'sales', reason: 'short_notice_quote_expired_or_changed', daysAhead };
  }
  return { route: 'sales', reason: 'short_notice', daysAhead };
};
