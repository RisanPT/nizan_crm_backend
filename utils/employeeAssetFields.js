// Category-specific details of an employee asset (2026-12-14).
// Laptop/desktop: brand, model, serial, charger model, accessories.
// Phone/tablet:   brand, model, IMEI 1/2, accessories.
// SIM:            mobile number, operator, SIM card no., the phone it sits in.
// Kit:            quantity.
// Every field is optional; old records without them keep working.

export const ASSET_DETAIL_FIELDS = ['brand', 'model', 'chargerModel', 'imei1', 'imei2', 'simNumber', 'simOperator', 'simCardNo'];

const str = (v) => String(v ?? '').trim();
const fail = (msg) => {
  const e = new Error(msg);
  e.statusCode = 400;
  return e;
};

const cleanImei = (v, label) => {
  const s = str(v).replace(/[\s-]/g, '');
  if (!s) return '';
  if (!/^\d{14,17}$/.test(s)) throw fail(`${label} should be 15 digits`);
  return s;
};

const cleanSimNumber = (v) => {
  const s = str(v).replace(/[\s()-]/g, '');
  if (!s) return '';
  if (!/^\+?\d{10,13}$/.test(s)) throw fail('SIM mobile number should be 10 digits');
  return s;
};

export const cleanAccessories = (v) => {
  const list = Array.isArray(v) ? v : str(v) ? str(v).split(',') : [];
  const out = [];
  for (const raw of list) {
    const s = str(raw).slice(0, 60);
    if (s && !out.some((x) => x.toLowerCase() === s.toLowerCase())) out.push(s);
    if (out.length >= 20) break;
  }
  return out;
};

const cleanQuantity = (v) => {
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(n, 999);
};

/**
 * Picks the detail fields present in [body] and cleans them. Only keys sent
 * are returned, so an edit leaves untouched fields alone. Throws (400) on a
 * malformed IMEI / SIM number.
 */
export const cleanAssetDetails = (body = {}) => {
  const out = {};
  for (const k of ['brand', 'model', 'chargerModel', 'simOperator', 'simCardNo']) {
    if (body[k] !== undefined) out[k] = str(body[k]).slice(0, 120);
  }
  if (body.imei1 !== undefined) out.imei1 = cleanImei(body.imei1, 'IMEI 1');
  if (body.imei2 !== undefined) out.imei2 = cleanImei(body.imei2, 'IMEI 2');
  if (body.simNumber !== undefined) out.simNumber = cleanSimNumber(body.simNumber);
  if (body.accessories !== undefined) out.accessories = cleanAccessories(body.accessories);
  if (body.quantity !== undefined) out.quantity = cleanQuantity(body.quantity);
  return out;
};

/** A readable item name from the details, used when HR leaves "Item" empty. */
export const buildAssetName = (category, d = {}) => {
  const brandModel = [str(d.brand), str(d.model)].filter(Boolean).join(' ');
  switch (category) {
    case 'sim':
      return ['SIM', str(d.simOperator), str(d.simNumber)].filter(Boolean).join(' · ');
    case 'laptop':
      return brandModel ? `${brandModel} laptop`.replace(/ laptop laptop$/i, ' laptop') : '';
    case 'desktop':
      return brandModel ? `${brandModel} desktop`.replace(/ desktop desktop$/i, ' desktop') : '';
    case 'tablet':
      return brandModel ? `${brandModel} tablet`.replace(/ tablet tablet$/i, ' tablet') : '';
    default:
      return brandModel;
  }
};

/** Accessories that were issued but not ticked as returned. */
export const missingAccessories = (issued = [], returned) => {
  if (returned === undefined || returned === null) return [];
  const back = new Set(cleanAccessories(returned).map((s) => s.toLowerCase()));
  return (issued || []).filter((a) => !back.has(String(a).toLowerCase()));
};
