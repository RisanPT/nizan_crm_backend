// THE INDIA POST PINCODE DIRECTORY — pure rules for reading the government's open "All India Pincode Directory" CSV (one row per post
// office) into one row per pincode (models/PincodeDirectory.js). No database here: scripts/importPincodeDirectory.js does the writing;
// tests/pincodeDirectory.test.js covers these.
import crypto from 'crypto';
import { districtKey, isValidPincode } from './pincodeLookup.js';

/** One CSV line → its fields (double quotes, "" inside quotes, commas inside quotes). */
export const parseCsvLine = (line) => {
  const out = [];
  let cur = '';
  let quoted = false;
  const s = String(line ?? '');
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim());
};

// the file's columns, whatever their case: CircleName / circlename …
const COLUMNS = { circlename: 'circle', regionname: 'region', divisionname: 'division', officename: 'office', pincode: 'pincode', officetype: 'type', delivery: 'delivery', district: 'district', statename: 'state', latitude: 'lat', longitude: 'lng' };

/** The header line → Map(our name → column index). Throws when the pincode / office / district / state columns are missing. */
export const headerIndex = (fields) => {
  const idx = new Map();
  fields.forEach((f, i) => {
    const k = COLUMNS[String(f).toLowerCase().replace(/[^a-z]/g, '')];
    if (k && !idx.has(k)) idx.set(k, i);
  });
  for (const need of ['pincode', 'office', 'district', 'state']) if (!idx.has(need)) throw new Error(`The file has no "${need}" column — is it the India Post pincode directory?`);
  return idx;
};

/** India, roughly: a position outside this box is a typo in the file. */
const inIndia = (lat, lng) => lat >= 6 && lat <= 37.6 && lng >= 68 && lng <= 97.5;
const num = (v) => {
  const n = Number(String(v ?? '').trim());
  return Number.isFinite(n) && String(v ?? '').trim() !== '' ? n : null;
};
const titleCase = (s) => String(s ?? '').trim().toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());

/** One data line → an office { pincode, name, type, delivery, district, state, circle, division, lat, lng } (null = not a usable row). */
export const officeOf = (fields, idx) => {
  const get = (k) => (idx.has(k) ? String(fields[idx.get(k)] ?? '').trim() : '');
  const pincode = get('pincode').replace(/\D/g, '');
  if (!isValidPincode(pincode)) return null;
  let lat = num(get('lat'));
  let lng = num(get('lng'));
  if (lat == null || lng == null || !inIndia(lat, lng)) {
    // a few rows have the two swapped
    if (lat != null && lng != null && inIndia(lng, lat)) [lat, lng] = [lng, lat];
    else {
      lat = null;
      lng = null;
    }
  }
  return {
    pincode,
    name: get('office'),
    type: get('type'),
    delivery: /^deliv/i.test(get('delivery')),
    district: titleCase(get('district')),
    state: titleCase(get('state')),
    circle: titleCase(get('circle')),
    division: titleCase(get('division')),
    lat,
    lng,
  };
};

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
/** Straight-line km between two positions. */
export const kmBetween = (a, b) => {
  const R = 6371;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

/** The most common value (ties: the first seen). */
const mostCommon = (values) => {
  const count = new Map();
  for (const v of values.filter(Boolean)) count.set(v, (count.get(v) ?? 0) + 1);
  let best = '';
  let n = 0;
  for (const [v, c] of count) if (c > n) [best, n] = [v, c];
  return best;
};

/**
 * A pincode's centre from its offices' positions: delivery offices first (when any is placed), the median, then again without the
 * offices more than [maxKm] from it (a mistyped position should not drag the centre away). → { lat, lng, from } | { lat: null, … }
 */
export const centreOf = (offices, maxKm = 50) => {
  const placed = offices.filter((o) => o.lat != null && o.lng != null);
  const pool = placed.some((o) => o.delivery) ? placed.filter((o) => o.delivery) : placed;
  if (!pool.length) return { lat: null, lng: null, from: 0 };
  const first = { lat: median(pool.map((o) => o.lat)), lng: median(pool.map((o) => o.lng)) };
  const near = pool.filter((o) => kmBetween(first, o) <= maxKm);
  const use = near.length ? near : pool;
  const round = (x) => Math.round(x * 1e6) / 1e6;
  return { lat: round(median(use.map((o) => o.lat))), lng: round(median(use.map((o) => o.lng))), from: use.length };
};

/**
 * The office a person names the place after: the head office, then a sub / post office (India Post's file types these "PO", older ones
 * "S.O"; one that delivers first), then a delivery branch, then the first. Before 2026-12-02 a "PO" wasn't recognised, so a village
 * branch office could name the place ("Perumukham" for 673631, not "Feroke").
 */
const officeRank = (o) => {
  const type = String(o?.type ?? '').replace(/\./g, '').trim().toUpperCase();
  const name = String(o?.name ?? '').trim();
  if (type === 'HO' || /\sH\.?O\.?$/i.test(name)) return 0;
  if (type === 'SO' || type === 'PO' || /\sS\.?O\.?$/i.test(name)) return o?.delivery ? 1 : 2;
  return o?.delivery ? 3 : 4;
};
const mainOffice = (offices) => offices.reduce((best, o) => (best == null || officeRank(o) < officeRank(best) ? o : best), null);

/** The offices of one pincode → its directory row (models/PincodeDirectory.js), with a hash of its content. */
export const pincodeRowOf = (code, offices, { datasetDate = null } = {}) => {
  const main = mainOffice(offices);
  const c = centreOf(offices);
  const district = mostCommon(offices.map((o) => o.district));
  const row = {
    code,
    offices: offices.map((o) => ({ name: o.name, type: o.type, delivery: o.delivery, lat: o.lat, lng: o.lng })).sort((a, b) => a.name.localeCompare(b.name)),
    area: main?.name ?? '',
    district,
    districtKey: districtKey(district),
    state: mostCommon(offices.map((o) => o.state)),
    circle: mostCommon(offices.map((o) => o.circle)),
    division: mostCommon(offices.map((o) => o.division)),
    lat: c.lat,
    lng: c.lng,
    coordsFrom: c.from,
  };
  const hash = crypto.createHash('sha1').update(JSON.stringify(row)).digest('hex');
  return { ...row, hash, datasetDate };
};

/** Every office of the file, grouped → [directory rows] in pincode order. [state] — keep only that state (case-insensitive). */
export const groupDirectory = (offices, { state = '', datasetDate = null } = {}) => {
  const want = String(state ?? '').trim().toLowerCase();
  const by = new Map();
  for (const o of offices) {
    if (!o) continue;
    if (want && o.state.toLowerCase() !== want) continue;
    if (!by.has(o.pincode)) by.set(o.pincode, []);
    by.get(o.pincode).push(o);
  }
  return [...by.keys()].sort().map((code) => pincodeRowOf(code, by.get(code), { datasetDate }));
};
