// Pure rules for the pincode lookup (services/pincodeLookup.js does the database + geocoding).
//
// A pincode is answered from OUR pincode list first (Pincode → District → Region → State → Zone). A
// pin that is not in the list can still be placed when the place lookup (OpenStreetMap, cached in
// GeoCache) names its district and that name matches one of OUR districts — shown as a suggestion,
// never as fact.

/// A pincode as typed → digits only ("673 001" → "673001").
export const normalizePincode = (raw) => String(raw ?? '').replace(/\D/g, '');

/// An Indian pincode: six digits, never starting with 0.
export const isValidPincode = (code) => /^[1-9]\d{5}$/.test(String(code ?? ''));

// Names the same district goes by (old names, other spellings). Folded with districtKey's rules when loaded.
const RAW_ALIASES = [
  ['calicut', 'kozhikode'],
  ['trivandrum', 'thiruvananthapuram'],
  ['alleppey', 'alappuzha'],
  ['palghat', 'palakkad'],
  ['cannanore', 'kannur'],
  ['quilon', 'kollam'],
  ['trichur', 'thrissur'],
  ['cochin', 'ernakulam'],
  ['kochi', 'ernakulam'],
  ['kasargod', 'kasaragod'],
  ['kasarkode', 'kasaragod'],
  ['wynad', 'wayanad'],
  // India Post's newer names for districts we may keep under the old one (2026-12-02 check)
  ['bangalore', 'bengaluru urban'],
  ['bengaluru', 'bengaluru urban'],
  ['bangalore urban', 'bengaluru urban'],
  ['bangalore rural', 'bengaluru rural'],
  ['mysore', 'mysuru'],
  ['nilgiris', 'the nilgiris'],
];

/// Letters only, one of each doubled letter: "Kozhikkode" and "Kozhikode", "Pathanamthitta" and "Pathanamthita" fold together
/// (our district list and the map / India Post spell them differently — audit B7).
const fold = (name) =>
  String(name ?? '')
    .toLowerCase()
    .replace(/\bdistrict\b/g, '')
    .replace(/[^a-z]/g, '')
    .replace(/(.)\1+/g, '$1');

const ALIASES = new Map(RAW_ALIASES.map(([a, b]) => [fold(a), fold(b)]));

/// A district name reduced for comparing: lower case, no "district", no punctuation, no doubled letters, one spelling.
/// "Kozhikode District", "Kozhikkode" and "Calicut" give the same key.
export const districtKey = (name) => {
  const k = fold(name);
  return ALIASES.get(k) ?? k;
};

/// The one of [districts] ({ _id, name }) that [candidate] names — null when none match, or when
/// more than one does (two districts of the same name in different regions is not a guess to make).
export const matchDistrict = (candidate, districts) => {
  const key = districtKey(candidate);
  if (!key) return null;
  const hits = (districts ?? []).filter((d) => districtKey(d?.name) === key);
  if (hits.length === 1) return hits[0];
  // two of ours fold to the same key (e.g. "Kozhikode" and "Kozhikkode" both kept): the one spelled exactly as asked, else none
  const exact = hits.filter((d) => String(d?.name ?? '').trim().toLowerCase() === String(candidate ?? '').trim().toLowerCase());
  return exact.length === 1 ? exact[0] : null;
};

/// The district our own pincode list gives the NEAREST NEIGHBOURS of [code]: our pincodes within ±10 of it (same first three digits),
/// all in one district. Pincodes are numbered along the post's delivery routes, so 673102 and 673104 say where 673101
/// is. A block like 6731xx is too wide (Vadakara and Kalpetta share it), so are three digits. A suggestion, never fact.
/// [master]: [{ code, district }] → the district id, or ''.
export const districtFromNeighbours = (code, master, { window = 10, minPins = 1 } = {}) => {
  const pin = normalizePincode(code);
  if (!isValidPincode(pin)) return '';
  const idOf = (v) => (v == null ? '' : String(v._id ?? v));
  const n = Number(pin);
  const near = (master ?? []).filter((m) => {
    const c = String(m?.code ?? '');
    return m?.district && c !== pin && c.slice(0, 3) === pin.slice(0, 3) && Math.abs(Number(c) - n) <= window;
  });
  if (near.length < minPins) return '';
  const ids = new Set(near.map((m) => idOf(m.district)));
  return ids.size === 1 ? [...ids][0] : '';
};

const ref = (doc) => (doc && doc._id ? { id: String(doc._id), name: String(doc.name ?? '') } : null);

/// The district → region → state → zone chain of a (populated) district, as plain { id, name }s.
export const placeOfDistrict = (district) => ({
  district: ref(district),
  region: ref(district?.region),
  state: ref(district?.region?.state),
  zone: ref(district?.region?.state?.zone),
});

/// What the lookup answers.
///   source: 'master'  — the pincode is in our list
///           'geocode' — not in our list; the district is the place lookup's, matched to ours (a suggestion)
///           'none'    — nothing known beyond (maybe) the coordinates
///   active: false when our list marks the pincode inactive.
export const buildLookup = ({ code, master = null, geo = null, suggested = null }) => {
  const base = { code, valid: true, found: false, source: 'none', active: true, district: null, region: null, state: null, zone: null, area: '', lat: null, lng: null };
  if (geo) {
    base.area = String(geo.label ?? '');
    base.lat = geo.lat ?? null;
    base.lng = geo.lng ?? null;
  }
  if (master) {
    return { ...base, found: true, source: 'master', active: master.status !== 'inactive', ...placeOfDistrict(master.district) };
  }
  if (suggested) {
    return { ...base, found: true, source: 'geocode', ...placeOfDistrict(suggested) };
  }
  return base;
};
