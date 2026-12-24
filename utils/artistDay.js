// An artist's day: their works in time order, and the road from each work to the next.
//
// An artist with several works in a day goes from one venue straight to the next
// (not back to the studio in between), so the figure that matters on their works
// screen is the distance from THIS work to the NEXT one:
//
//   work 1 ──12.4 km──▶ work 2 ──8.0 km──▶ work 3        (the last work has no "next")
//
// The day starts at the office (the user, 2026-12-24: "first work show the HiLITE Business Park to first work, then the second
// work the time and distance from the first"): with a `start` point the plan also measures office → first work, so every work
// has the road INTO it —
//
//   HiLITE ──30 km──▶ work 1 ──12.4 km──▶ work 2 ──8.0 km──▶ work 3
//
// Pure functions: the map lookups are passed in (`placeOf`, `legOf`), so the rules
// are tested with exact numbers — tests/artistDay.test.js. The real lookups
// (OpenStreetMap + OpenRouteService) live in services/artistDay.js.

const round1 = (n) => Math.round(n * 10) / 10;

const sameSpot = (a, b) =>
  a && b && Math.abs(a.lat - b.lat) < 0.00005 && Math.abs(a.lng - b.lng) < 0.00005; // ≈ 5 m

/// Earliest start first; the id breaks a tie so the order never depends on the database.
export const inTimeOrder = (works) =>
  [...(works || [])].sort(
    (a, b) => new Date(a.serviceStart) - new Date(b.serviceStart) || String(a.id).localeCompare(String(b.id)),
  );

/**
 * @param {object}   o
 * @param {Array}    o.works    [{ id, label, serviceStart }] — any order
 * @param {Function} o.placeOf  async (work) → { lat, lng, label, approximate? } | null
 * @param {Function} o.legOf    async (fromPoint, toPoint) → { km, durationMin }
 * @param {object}  [o.start]   where the day starts ({ lat, lng, label } — the office); adds the leg start → first work
 * @returns {{ order: string[], legs: Array, warnings: string[] }}
 *   `order`  the work ids in time order
 *   `legs`   one per consecutive pair: { fromId, toId, km, durationMin, approximate, note } — with a start, first the leg
 *            { fromId: null, fromStart: true, toId: <first work>, … }
 *            km is null when the road could not be measured (no location, or the map failed);
 *            `approximate` when a venue is only known to its pincode area.
 */
export const planArtistLegs = async ({ works, placeOf, legOf, start = null }) => {
  const ordered = inTimeOrder(works);
  const warnings = [];

  const places = [];
  for (const w of ordered) {
    let place = null;
    try {
      place = (await placeOf(w)) || null;
    } catch (e) {
      warnings.push(`${w.label}: couldn't look up the location (${e.message}).`);
    }
    if (!place) warnings.push(`${w.label}: location not found.`);
    places.push(place);
  }

  // The stops in order — the start (office) first when there is one — and a leg between each two.
  const stops = [...(start && ordered.length ? [{ id: null, label: start.label || 'Start', place: start }] : []), ...ordered.map((w, i) => ({ id: w.id, label: w.label, place: places[i] }))];
  const legs = [];
  for (let i = 0; i + 1 < stops.length; i++) {
    const [a, b] = [stops[i].place, stops[i + 1].place];
    const leg = { fromId: stops[i].id, toId: stops[i + 1].id, km: null, durationMin: 0, approximate: true, note: '' };
    if (stops[i].id === null) leg.fromStart = true;
    if (!a || !b) {
      leg.note = 'location_missing';
    } else if (sameSpot(a, b)) {
      Object.assign(leg, { km: 0, durationMin: 0, approximate: !!(a.approximate || b.approximate), note: 'same_place' });
    } else {
      try {
        const r = await legOf(a, b);
        if (r && Number.isFinite(r.km)) {
          Object.assign(leg, { km: round1(r.km), durationMin: Math.round(r.durationMin || 0), approximate: !!(a.approximate || b.approximate) });
        } else {
          leg.note = 'not_measured';
        }
      } catch (e) {
        leg.note = 'not_measured';
        warnings.push(`${stops[i].label} → ${stops[i + 1].label}: couldn't measure the road distance (${e.message}).`);
      }
    }
    legs.push(leg);
  }

  return { order: ordered.map((w) => w.id), legs, warnings };
};

/// Everything the legs depend on. If it is unchanged since the last calculation the
/// stored legs are still right and the map services are not asked again.
/// Moving the start (the office) changes it too.
export const artistDaySignature = ({ works, start = null }) =>
  (start ? `start:${start.lat},${start.lng};` : '') +
  inTimeOrder(works)
    .map((w) => [w.id, new Date(w.serviceStart).toISOString(), w.mapUrl || '', w.address || '', w.pincode || ''].join('|'))
    .join(';');

/**
 * What the works screen shows for one work of the day.
 * @param {string[]} order   work ids in time order (from planArtistLegs)
 * @param {Array}    legs    from planArtistLegs
 * @returns {Map<string, { position, total, nextId, leg, prevId, inLeg }>}
 *   `leg`    the road from this work to the next (null for the last)
 *   `prevId` the work before it (null for the first); `inLeg` the road INTO it — from the previous work, or for the first work
 *            from the start (the office) when the plan has one (null when not)
 */
export const positionsInDay = (order, legs) => {
  const between = (legs || []).filter((l) => !l.fromStart);
  const byFrom = new Map(between.map((l) => [l.fromId, l]));
  const fromStart = (legs || []).find((l) => l.fromStart) ?? null;
  return new Map(
    order.map((id, i) => [
      id,
      {
        position: i + 1,
        total: order.length,
        nextId: order[i + 1] ?? null,
        leg: byFrom.get(id) ?? null,
        prevId: order[i - 1] ?? null,
        inLeg: i === 0 ? (fromStart && fromStart.toId === id ? fromStart : null) : (byFrom.get(order[i - 1]) ?? null),
      },
    ]),
  );
};
