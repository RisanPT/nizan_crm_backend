// Service areas: which pincodes the AI may quote, per market. Rules only (no pincode data is written in code); the database side is
// services/serviceAreas.js. A lookup tries the exact pincode, then the longest prefix.
import { MARKETS } from './agentSettings.js';

const text = (v, max) => String(v ?? '').trim().slice(0, max);
const PIN = /^[1-8]\d{5}$/;
const PREFIX = /^[1-8]\d{1,4}$/;

/** Checks the rows of an area list: [{ pincode? | pincodePrefix?, market, city?, district? }] -> { ok, rows, errors }. */
export const validateAreaRows = (list) => {
  const errors = [];
  const rows = [];
  if (!Array.isArray(list) || !list.length) return { ok: false, rows, errors: ['Give a list with at least one row.'] };
  list.forEach((r, i) => {
    const pincode = text(r?.pincode, 12);
    const prefix = text(r?.pincodePrefix, 12);
    const market = String(r?.market ?? '').toLowerCase();
    if (!MARKETS.includes(market)) errors.push(`Row ${i + 1}: "market" must be one of ${MARKETS.join(', ')}.`);
    if (pincode && prefix) errors.push(`Row ${i + 1}: give "pincode" or "pincodePrefix", not both.`);
    else if (!pincode && !prefix) errors.push(`Row ${i + 1}: give "pincode" (6 digits) or "pincodePrefix" (2 to 5 digits).`);
    else if (pincode && !PIN.test(pincode)) errors.push(`Row ${i + 1}: "pincode" must be 6 digits starting 1-8.`);
    else if (prefix && !PREFIX.test(prefix)) errors.push(`Row ${i + 1}: "pincodePrefix" must be 2 to 5 digits starting 1-8.`);
    rows.push({ pincode, pincodePrefix: prefix, market, city: text(r?.city, 80), district: text(r?.district, 80), active: r?.active !== false });
  });
  return errors.length ? { ok: false, rows: [], errors } : { ok: true, rows, errors: [] };
};

/** The best active row for a pincode among candidate rows: the exact pincode, else the longest prefix; null when none. */
export const pickArea = (rows, pincode) => {
  const active = (rows ?? []).filter((r) => r.active !== false);
  const exact = active.find((r) => r.pincode && r.pincode === pincode);
  if (exact) return exact;
  const byPrefix = active.filter((r) => r.pincodePrefix && pincode.startsWith(r.pincodePrefix)).sort((a, b) => b.pincodePrefix.length - a.pincodePrefix.length);
  return byPrefix[0] ?? null;
};

/** The prefixes of a pincode, to fetch the candidates in one query: 560034 -> ['56003','5600','560','56']. */
export const prefixesOf = (pincode) => [5, 4, 3, 2].map((n) => pincode.slice(0, n));
