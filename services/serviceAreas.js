// Service areas — the database side (rules: utils/serviceAreas.js). No pincode list is shipped: the business supplies it and
// scripts/loadServiceAreas.js (or loadServiceAreas below) writes it.
import ServiceArea from '../models/ServiceArea.js';
import { pickArea, prefixesOf, validateAreaRows } from '../utils/serviceAreas.js';

/** The served area for a well-formed pincode, or null. */
export const findServiceArea = async (pincode) => {
  if (!pincode) return null;
  const rows = await ServiceArea.find({ active: true, $or: [{ pincode }, { pincodePrefix: { $in: prefixesOf(pincode) } }] }).lean();
  return pickArea(rows, pincode);
};

/** mode 'add' (default): upsert each row by its pincode / prefix; 'replace': remove every row first. Returns { ok, count } or { ok: false, errors }. */
export const loadServiceAreas = async (list, { mode = 'add' } = {}) => {
  const check = validateAreaRows(list);
  if (!check.ok) return { ok: false, errors: check.errors };
  if (mode === 'replace') await ServiceArea.deleteMany({});
  for (const r of check.rows) {
    const key = r.pincode ? { pincode: r.pincode } : { pincodePrefix: r.pincodePrefix };
    await ServiceArea.updateOne(key, { $set: r }, { upsert: true });
  }
  return { ok: true, count: check.rows.length };
};
