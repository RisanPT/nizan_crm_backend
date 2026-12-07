import mongoose from 'mongoose';
import District from '../models/District.js';
import '../models/Region.js'; // the district's region is read with it (scripts load only what they import)
import { placesForPincodes } from './placeOfPincode.js';
import { pincodeOf } from '../utils/geocode.js';
import { _coordsIn } from '../utils/mapLink.js';

// THE STORED GEOGRAPHY of a place (models/geoSnapshotSchema.js) — worked out on the server when a booking, customer or lead is saved, so
// every screen and report reads one answer. Built only from what we already hold (our pincode list, the India Post directory, the map
// cache): a save never waits on the map service. A pincode nobody has placed yet is queued for the map, and the backfill
// (scripts/backfillGeography.js) fills it in later.
//
// It never touches the pricing district (Booking.districtId), a login's territory or who sees a lead.

/** Same inputs → the same place: the snapshot is rebuilt only when one of these changed. */
export const geoInputsChanged = (before = {}, after = {}) =>
  ['pincode', 'address', 'mapUrl'].some((k) => String(before?.[k] ?? '').trim() !== String(after?.[k] ?? '').trim());

/**
 * The geography of { pincode, address, mapUrl } → a snapshot (models/geoSnapshotSchema.js), or null when there is nothing to place
 * (no pincode — typed, or at the end of the address — and no map link with a position). Never throws: a failed lookup gives what is known.
 * [queue] false: a pincode nobody has placed is NOT queued for the map (the backfill script — it does not wait for the map).
 */
export const geographyOf = async ({ pincode = '', address = '', mapUrl = '' } = {}, { queue = true } = {}) => {
  try {
    const pin = pincodeOf({ pincode, address });
    const pinned = mapUrl ? _coordsIn(String(mapUrl)) : null;
    if (!pin && !pinned) return null;
    const snap = { pincode: pin, area: '', district: '', state: '', districtId: null, regionId: null, districtName: '', regionName: '', lat: null, lng: null, precision: '', source: '', at: new Date() };
    if (pin) {
      const places = await placesForPincodes([pin], { hot: !queue });
      const info = places.infoOf(pin);
      if (info) Object.assign(snap, { area: info.area ?? '', district: info.district ?? '', state: info.state ?? '' });
      const c = places.coordsOf(pin);
      if (c) Object.assign(snap, { lat: c.lat, lng: c.lng, precision: 'pincode' });
      const dId = places.districtOf(pin);
      if (dId && mongoose.isValidObjectId(dId)) {
        const d = await District.findById(dId).select('name region').populate({ path: 'region', select: 'name' }).lean();
        if (d) {
          Object.assign(snap, { districtId: d._id, districtName: d.name ?? '', regionId: d.region?._id ?? null, regionName: d.region?.name ?? '' });
          if (!snap.district) snap.district = d.name ?? '';
        }
      }
      snap.source = places.masterOf(pin) ? 'master' : info?.source ?? (c ? 'geocode' : '');
    }
    if (pinned && Number.isFinite(pinned.lat) && Number.isFinite(pinned.lng)) {
      Object.assign(snap, { lat: pinned.lat, lng: pinned.lng, precision: 'pin' });
      if (!snap.source) snap.source = 'map_pin';
    }
    return snap;
  } catch (e) {
    console.error('[geography] snapshot failed:', e?.message ?? e);
    return null;
  }
};

/** Brief text for logs and tests: "673631 Feroke · Kozhikode · Kerala". */
export const geoLine = (g) => (g ? [g.pincode, g.area, g.districtName || g.district, g.state].filter(Boolean).join(' · ') : '');
