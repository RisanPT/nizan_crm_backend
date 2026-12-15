import mongoose from 'mongoose';
import District from '../models/District.js';
import GeoCache from '../models/GeoCache.js';
import Pincode from '../models/Pincode.js';
import PincodeDirectory from '../models/PincodeDirectory.js';
import { cachedCoordsForPincodes, coordsForPincodes } from '../utils/geocode.js';
import { districtFromNeighbours, isValidPincode, matchDistrict } from '../utils/pincodeLookup.js';

// WHERE PINCODES ARE — from what we already hold, never waiting on the map service. The allocation (services/artistAllocation.js),
// the team bases (services/artistTeams.js) and the stored geography (services/geographySnapshot.js) all read places through this.
//
//   map position   the map's pincode centre (GeoCache) → the India Post directory's centre (PincodeDirectory). With hot = false a
//                  pincode neither knows is queued for the background map lookup (utils/geocode.js), so the next ask has it.
//   OUR district   our pincode list (Pincode) → the map's district name matched to ours → the directory's district name matched to ours
//   area / state   the directory (the post office's name), else the map's place name

const idOf = (v) => (v == null ? '' : String(v._id ?? v));

/** "Feroke S.O" → "Feroke"; "Kozhikode H.O" → "Kozhikode" (the office type is not part of the place's name). */
export const officePlaceName = (name) =>
  String(name ?? '')
    .replace(/\s+(?:B\.?O|S\.?O|H\.?O|G\.?P\.?O)\.?\s*$/i, '')
    .trim();

/**
 * → { coordsOf(pin) → { lat, lng } | null, districtOf(pin) → our district id | '', infoOf(pin) → { area, district, state, source } | null,
 *     districtIds: [our district ids found], masterOf(pin) → true when the pincode is in our list }
 */
/** Which of these district ids still exist. */
export const existingDistricts = async (ids) => {
  const list = [...new Set((ids ?? []).map((v) => idOf(v)).filter((v) => mongoose.isValidObjectId(v)))];
  return new Set(list.length ? (await District.find({ _id: { $in: list } }).select('_id').lean()).map((d) => idOf(d)) : []);
};

export const placesForPincodes = async (pinsIn, { hot = false } = {}) => {
  const pins = [...new Set((pinsIn ?? []).map((p) => String(p ?? '')).filter(isValidPincode))];
  const coords = new Map();
  const districtOf = new Map();
  const info = new Map();
  const master = new Set();
  const out = () => ({
    coordsOf: (p) => coords.get(String(p)) ?? null,
    districtOf: (p) => districtOf.get(String(p)) ?? '',
    infoOf: (p) => info.get(String(p)) ?? null,
    masterOf: (p) => master.has(String(p)),
    districtIds: [...new Set(districtOf.values())],
  });
  if (!pins.length) return out();

  const [cached, dirRows, pinRows, geoRows] = await Promise.all([
    cachedCoordsForPincodes(pins),
    PincodeDirectory.find({ code: { $in: pins } }).select('code area district state lat lng').lean(),
    Pincode.find({ code: { $in: pins } }).select('code district').lean(),
    GeoCache.find({ key: { $in: pins.map((p) => `pin:${p}`) }, status: 'ok' }).select('key label district').lean(),
  ]);
  const dirBy = new Map(dirRows.map((r) => [String(r.code), r]));
  const geoBy = new Map(geoRows.map((r) => [r.key.slice('pin:'.length), r]));

  for (const pin of pins) {
    const c = cached.get(pin);
    const d = dirBy.get(pin);
    if (c) coords.set(pin, { lat: c.lat, lng: c.lng });
    else if (d && typeof d.lat === 'number' && typeof d.lng === 'number') coords.set(pin, { lat: d.lat, lng: d.lng });
    const g = geoBy.get(pin);
    if (d) info.set(pin, { area: officePlaceName(d.area), district: d.district ?? '', state: d.state ?? '', source: 'directory' });
    else if (g) info.set(pin, { area: g.label ?? '', district: g.district ?? '', state: '', source: 'geocode' });
  }
  // a pincode nobody has placed yet: the map looks it up in the background (never on a hot path)
  if (!hot) {
    const missing = pins.filter((p) => !coords.has(p));
    if (missing.length) {
      try {
        const { coords: fresh } = await coordsForPincodes(missing);
        for (const [p, c] of fresh) coords.set(p, { lat: c.lat, lng: c.lng });
      } catch (e) {
        console.error('[places] map lookup queue failed:', e?.message ?? e);
      }
    }
  }

  // a pincode whose district was deleted (167 on live, 2026-12-02) places nothing: it is treated as not in our list
  const liveIds = await existingDistricts(pinRows.map((r) => r.district));
  for (const r of pinRows) {
    if (r.district && liveIds.has(idOf(r.district))) {
      districtOf.set(String(r.code), idOf(r.district));
      master.add(String(r.code));
    }
  }
  // not in our list: the map's district name, else the directory's, matched to OUR districts (one clear match only)
  const unlisted = pins.filter((p) => !districtOf.has(p) && (geoBy.get(p)?.district || dirBy.get(p)?.district));
  if (unlisted.length) {
    const ours = await District.find({ status: { $ne: 'inactive' } }).select('name').lean();
    for (const p of unlisted) {
      const d = matchDistrict(geoBy.get(p)?.district, ours) ?? matchDistrict(dirBy.get(p)?.district, ours);
      if (d) districtOf.set(p, idOf(d));
    }
  }
  // still none: the district our nearest pincodes are in (673102 and 673104 say where 673101 is)
  const stillUnknown = pins.filter((p) => !districtOf.has(p));
  if (stillUnknown.length) {
    const prefixes = [...new Set(stillUnknown.map((p) => p.slice(0, 3)))];
    const near0 = await Pincode.find({ code: { $regex: `^(${prefixes.join('|')})` } }).select('code district').lean();
    const nearIds = await existingDistricts(near0.map((r) => r.district));
    const near = near0.filter((r) => nearIds.has(idOf(r.district)));
    for (const p of stillUnknown) {
      const id = districtFromNeighbours(p, near);
      if (id) districtOf.set(p, id);
    }
  }
  return out();
};
