import Pincode from '../models/Pincode.js';
import District from '../models/District.js';
import PincodeDirectory from '../models/PincodeDirectory.js';
import { existingDistricts, officePlaceName } from './placeOfPincode.js';
import { coordsForPincodes, coordsForPincodeNow, isKnownMissingPincode } from '../utils/geocode.js';
import { buildLookup, districtFromNeighbours, isValidPincode, matchDistrict, normalizePincode } from '../utils/pincodeLookup.js';

// district → region → state → zone, the whole chain a form needs in one go.
const chain = {
  path: 'district',
  populate: { path: 'region', populate: { path: 'state', populate: { path: 'zone' } } },
};

/// The district (with its region → state → zone) our pincode list gives the nearest neighbours of [code], or null.
const neighbourDistrict = async (code) => {
  const rows = await Pincode.find({ code: { $regex: `^${code.slice(0, 3)}` } }).select('code district').lean();
  const live = await existingDistricts(rows.map((r) => r.district)); // a neighbour whose district was deleted says nothing
  const id = districtFromNeighbours(code, rows.filter((r) => live.has(String(r.district))));
  if (!id) return null;
  return District.findOne({ _id: id, status: { $ne: 'inactive' } })
    .populate({ path: 'region', populate: { path: 'state', populate: { path: 'zone' } } })
    .lean();
};

/// Everything known about one pincode: where our list puts it, what the India Post directory says, and what the place lookup knows.
///
/// • In our list → answered from it at once. Coordinates come from the cache only (a pin not yet
///   cached is queued for the background lookup, so the next ask has them) — the form never waits
///   on the geocoder for a pincode we already know.
/// • Not in our list → one live place lookup (cached, rate-limited, only the pincode is sent) to
///   get its area and the district OpenStreetMap files it under; that name is matched to OUR
///   districts and offered as a suggestion.
/// A failure of the place lookup never fails the answer.
export const resolvePincode = async (rawCode) => {
  const code = normalizePincode(rawCode);
  if (!isValidPincode(code)) {
    const err = new Error('Enter a 6-digit pincode.');
    err.status = 400;
    throw err;
  }

  const [master, dir] = await Promise.all([
    Pincode.findOne({ code }).populate(chain).lean(),
    PincodeDirectory.findOne({ code }).select('area district state lat lng').lean(),
  ]);
  // India Post: the post office's name, its district and state (any pincode in India) — the area a person calls the place
  const postal = dir ? { area: officePlaceName(dir.area), district: dir.district ?? '', state: dir.state ?? '' } : null;
  const dirGeo = dir && typeof dir.lat === 'number' && typeof dir.lng === 'number' ? { lat: dir.lat, lng: dir.lng } : null;
  const withPostal = (answer, via = '') => ({ ...answer, ...(postal ? { postal, area: postal.area || answer.area } : {}), ...(via ? { via } : {}) });

  // (a pincode of our list whose district was deleted is answered like one not in the list: India Post's district is the suggestion)
  if (master?.district) {
    let geo = null;
    try {
      geo = (await coordsForPincodes([code])).coords.get(code) ?? null;
    } catch (err) {
      console.error('pincode cache lookup failed:', err.message);
    }
    return withPostal(buildLookup({ code, master, geo: geo ?? dirGeo }));
  }

  // not in our list but in the India Post directory: its district matched to ours is the suggestion — no map lookup needed. (source
  // stays 'geocode' — "a suggestion, not our list" — so older app builds still show it; via says where it came from.)
  if (dir) {
    let suggested = null;
    if (dir.district) {
      const districts = await District.find({ status: { $ne: 'inactive' } })
        .populate({ path: 'region', populate: { path: 'state', populate: { path: 'zone' } } })
        .lean();
      suggested = matchDistrict(dir.district, districts);
    }
    // India Post's district name matches none of ours: our nearest pincodes say which it is
    const near = suggested ? null : await neighbourDistrict(code);
    return withPostal(buildLookup({ code, geo: dirGeo ? { ...dirGeo, label: postal.area } : { label: postal.area }, suggested: suggested ?? near }), near ? 'nearby_pincodes' : 'post_office');
  }

  let geo = null;
  try {
    // A pincode the place service has already said it does not know is not asked about again.
    if (!(await isKnownMissingPincode(code))) geo = await coordsForPincodeNow(code);
  } catch (err) {
    console.error('pincode place lookup failed:', err.message);
  }
  let suggested = null;
  if (geo?.district) {
    const districts = await District.find({ status: { $ne: 'inactive' } })
      .populate({ path: 'region', populate: { path: 'state', populate: { path: 'zone' } } })
      .lean();
    suggested = matchDistrict(geo.district, districts);
  }
  // the map's district name matches none of ours (it gave a taluk, or nothing): our nearest pincodes say which it is
  if (!suggested) {
    const near = await neighbourDistrict(code);
    if (near) return { ...buildLookup({ code, geo, suggested: near }), via: 'nearby_pincodes' };
  }
  return buildLookup({ code, geo, suggested });
};
