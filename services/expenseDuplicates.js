// POSSIBLE DUPLICATE BILLS (audit 2026-12-24) — the database side of utils/expenseRules.js findDuplicates: for a page of bills, the other
// counted bills of the same artist on the same days (same kind + same amount), and any other bill carrying the same photo. A FLAG for
// Accounts, never a refusal (the same photo on two bills is refused when saving, in the controller).
import mongoose from 'mongoose';
import Expense from '../models/Expense.js';
import { findDuplicates } from '../utils/expenseRules.js';
import { photosOf } from '../utils/expenseBills.js';
import { istDayKey, istStart, istEnd } from '../utils/istDate.js';

const idOf = (v) => String(v?._id ?? v ?? '');
const POOL_CAP = 5000;

/** [items] (plain bills or documents) → Map id → [{ expenseId, date, amount, status, reason }]. Never throws: a failure means no flags. */
export const duplicatesFor = async (items) => {
  try {
    const list = (items ?? []).map((d) => (typeof d?.toObject === 'function' ? d.toObject() : d)).filter((e) => e && e.date);
    if (!list.length) return new Map();
    const employees = [...new Set(list.map((e) => idOf(e.employeeId)).filter((id) => mongoose.isValidObjectId(id)))];
    const days = list.map((e) => istDayKey(new Date(e.date))).sort();
    const photos = [...new Set(list.flatMap(photosOf))];
    const or = [];
    if (employees.length) or.push({ employeeId: { $in: employees }, date: { $gte: istStart(days[0]), $lte: istEnd(days[days.length - 1]) } });
    if (photos.length) or.push({ receiptImage: { $in: photos } }, { 'bills.url': { $in: photos } });
    if (!or.length) return new Map();
    const pool = await Expense.find({ status: { $ne: 'rejected' }, $or: or })
      .select('employeeId date category amount status receiptImage bills.url')
      .limit(POOL_CAP)
      .lean();
    return findDuplicates(list, pool);
  } catch (err) {
    console.error('duplicate check failed:', err.message);
    return new Map();
  }
};

/** [out] (a list, or a page { items }) with `duplicates` on each bill that has any. */
export const withDuplicates = async (out) => {
  const items = Array.isArray(out) ? out : out?.items;
  if (!Array.isArray(items) || !items.length) return out;
  const found = await duplicatesFor(items);
  if (!found.size) return out;
  const one = (d) => {
    const j = typeof d?.toJSON === 'function' ? d.toJSON() : d;
    const hits = found.get(idOf(j?._id ?? j?.id));
    return hits ? { ...j, duplicates: hits } : j;
  };
  return Array.isArray(out) ? out.map(one) : { ...out, items: out.items.map(one) };
};

/** Another counted bill (not [excludeId]) already carrying the photo [urls] (one, or several)? → its id, or null. */
export const photoUsedElsewhere = async (urls, excludeId = null) => {
  const photos = [urls].flat().map((u) => String(u ?? '').trim()).filter(Boolean);
  if (!photos.length) return null;
  const q = { $or: [{ receiptImage: { $in: photos } }, { 'bills.url': { $in: photos } }], status: { $ne: 'rejected' } };
  if (excludeId && mongoose.isValidObjectId(String(excludeId))) q._id = { $ne: excludeId };
  const hit = await Expense.findOne(q).select('_id').lean();
  return hit ? String(hit._id) : null;
};
