// A booking whose dates share ONE record — several dates and no package lines (the old Add Booking, the client booking form), or one
// package line on several dates — keeps one time, team, status, outfit, map and notes for all of them, so typing one date's details
// changed the other dates (2026-12-22: a bride's works on 26 and 27 Dec showed each other's details). splitSharedDates gives each
// such date its own package line — the same rule as the app's Booking.withOneWorkPerItem (Nizan_crm lib/features/bookings/data/
// booking.dart), which Manage Booking and the calendar's work popup apply before a save.
//
// The bill stays the same: the first date keeps the package, its price, the advance and the add-ons (the booking's own add-ons move onto
// it, as a booking of several lines bills add-ons per line); each further date is a custom line of the same service (no package, so the
// server keeps its price) at the ₹3,000 extra-date charge a booking without lines was billed, or ₹0 for a further date of a line.

export const EXTRA_DATE_CHARGE = 3000; // bookingController EXTRA_DATE_AMOUNT

const dayOf = (v) => (v instanceof Date ? v.toISOString() : String(v ?? '')).slice(0, 10);
const str = (v) => (v == null ? '' : String(v));
const plain = (v) => (v && typeof v.toObject === 'function' ? v.toObject() : v);

/** "HH:MM" in India time of a stored instant ('' when none). */
export const istHhmm = (v) => {
  if (!v) return '';
  const t = new Date(new Date(v).getTime() + 330 * 60000);
  if (Number.isNaN(t.getTime())) return '';
  return `${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')}`;
};

/** The add-ons' amount, as bookingController computeAddonsTotal. */
export const addonsTotal = (list) =>
  (Array.isArray(list) ? list : []).reduce((sum, a) => sum + (Number(a?.amount) || 0) * Math.max(1, Number(a?.persons) || 1), 0);

const bookingDates = (b) => {
  const own = (b?.selectedDates ?? []).map(dayOf).filter(Boolean);
  return own.length ? own : [dayOf(b?.bookingDate)].filter(Boolean);
};

/** The dates of each work group: one list per package line, or one for a booking without any. */
const groupsOf = (b) => {
  const fallback = bookingDates(b);
  const items = b?.bookingItems ?? [];
  if (!items.length) return [fallback];
  return items.map((it) => {
    const own = (it?.selectedDates ?? []).map(dayOf).filter(Boolean);
    return own.length ? own : fallback;
  });
};

/** Whether some date of [b] shares its details with another date. */
export const sharesDates = (b) => groupsOf(b).some((dates) => dates.length > 1);

/** What the booking bills before discount, as the server totals it (package lines + their add-ons when several, + its own add-ons). */
export const billedTotal = (b) => {
  const items = b?.bookingItems ?? [];
  if (!items.length) return Number(b?.totalPrice) || 0;
  return (
    items.reduce((sum, it) => sum + (Number(it?.totalPrice) || 0) + (items.length > 1 ? addonsTotal(it?.addons) : 0), 0) +
    addonsTotal(b?.addons)
  );
};

/** { bookingItems, addons } giving each shared date of [b] its own package line; null when no date shares. */
export const splitSharedDates = (b) => {
  if (!sharesDates(b)) return null;
  const groups = groupsOf(b);
  const items = [];
  const staff = (list) => (list ?? []).map((s) => ({ ...plain(s) }));
  if (!(b.bookingItems ?? []).length) {
    const dates = groups[0];
    const bookingAddons = addonsTotal(b.addons);
    const total = Number(b.totalPrice) || 0;
    const packageTotal = total > bookingAddons ? total - bookingAddons : 0;
    const extras = dates.length - 1;
    const extraEach = packageTotal >= EXTRA_DATE_CHARGE * extras ? EXTRA_DATE_CHARGE : 0;
    const maps = b.dateMaps instanceof Map ? Object.fromEntries(b.dateMaps) : plain(b.dateMaps) ?? {};
    const outfit =
      str(b.outfitDetails).trim() ||
      (b.outfitLooks ?? []).map((l) => str(l?.outfitDetails).trim()).filter(Boolean).join(' | ');
    dates.forEach((d, i) => {
      items.push({
        packageId: i === 0 ? b.packageId ?? null : null,
        service: str(b.service),
        eventSlot: str(b.eventSlot),
        selectedDates: [d],
        totalPrice: i === 0 ? packageTotal - extraEach * extras : extraEach,
        advanceAmount: i === 0 ? Number(b.advanceAmount) || 0 : 0,
        assignedStaff: staff(b.assignedStaff),
        outfitDetails: outfit,
        mapUrl: str(maps[d]).trim() || str(b.mapUrl),
        startTime: istHhmm(b.serviceStart),
        endTime: istHhmm(b.serviceEnd),
        timeNotFixed: false,
        travelMode: str(b.travelMode),
        travelTime: str(b.travelTime),
        travelDistanceKm: Number(b.travelDistanceKm) || 0,
        requiredRoomDetail: str(b.requiredRoomDetail),
        staffInstructions: str(b.staffInstructions),
        internalRemarks: str(b.internalRemarks),
        status: '',
        districtId: str(b.districtId),
        regionId: str(b.regionId),
        addons: [],
      });
    });
  } else {
    b.bookingItems.forEach((raw, k) => {
      const it = { ...plain(raw), assignedStaff: staff(raw?.assignedStaff), addons: [...(raw?.addons ?? [])].map(plain) };
      groups[k].forEach((d, j) => {
        items.push(
          j === 0
            ? { ...it, selectedDates: [d] }
            : { ...it, assignedStaff: staff(raw?.assignedStaff), packageId: null, selectedDates: [d], totalPrice: 0, advanceAmount: 0, addons: [] },
        );
      });
    });
  }
  if ((b.addons ?? []).length) items[0].addons = [...items[0].addons, ...b.addons.map(plain)];
  return { bookingItems: items, addons: [] };
};
