// A booking's CULTURE (community) — Booking.culture when someone set it on Manage Booking (Hindu / Muslim / Christian / Other), else read
// from what was booked: package / service names, event slots and add-ons (read-time, non-destructive — the manual field always wins).
// Moved here from controllers/marketingInsightsController.js (2026-12-08) so Marketing Insights and campaign targeting
// (utils/campaignTargeting.js) read a booking's culture the same way. Tune the patterns to the studio's real naming
// (scripts/discover-culture-signals.js lists the actual values).

/** The cultures the CRM records (the Manage Booking dropdown). */
export const CULTURES = ['Hindu', 'Muslim', 'Christian', 'Other'];

export const CULTURE_HINTS = {
  Hindu: /hindu|muhurt|kalyan|mangal|saptapadi|pooja|brahmin|nair|ezhava|thali/i,
  Muslim: /muslim|nikah|nikkah|walima|mappila|islam|mehendi|henna/i,
  Christian: /christ|church|white wedding|nasrani|marthoma|catholic|syrian|jacobite/i,
};

/** The culture read from what was booked ('' when nothing says). The booking needs service, eventSlot, addons, bookingItems. */
export const inferCulture = (b) => {
  const blob = [
    b.service,
    b.eventSlot,
    ...(b.addons || []).map((a) => a.service),
    ...(b.bookingItems || []).flatMap((it) => [it.service, it.eventSlot, ...(it.addons || []).map((a) => a.service)]),
  ].join(' ');
  for (const [k, re] of Object.entries(CULTURE_HINTS)) {
    if (re.test(blob)) return k;
  }
  return '';
};

/** One of CULTURES for a typed value (any casing), else '' — an unknown word stays unknown. */
export const cultureKey = (v) => CULTURES.find((c) => c.toLowerCase() === String(v ?? '').trim().toLowerCase()) ?? '';

/**
 * The booking's culture: the one set on it (one of CULTURES; any other word set by hand counts as Other), else the inferred one, else ''.
 */
export const cultureOfBooking = (b) => {
  const set = String(b?.culture ?? '').trim();
  if (set) return cultureKey(set) || 'Other';
  return inferCulture(b ?? {});
};
