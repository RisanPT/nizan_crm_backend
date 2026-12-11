// The CEO dashboard (Zoho-style: receivables, cash flow, income and expense, top expenses, banking) and its setup.
// Readers: the finance logins — leadership, admin / manager, Accounts, the finance head (the same as the Accounts reports).
// The setup: admin / manager, and the CEO / Executive Director themselves (the user's choice, 2026-11-27).
import asyncHandler from 'express-async-handler';
import CeoBooksSetting from '../models/CeoBooksSetting.js';
import { isLeadership } from '../utils/leadership.js';
import { cleanSetting, settingView } from '../utils/ceoBooks.js';
import { ceoBooksDashboard, loadCeoBooksSetting } from '../services/ceoBooks.js';

const lc = (v) => String(v ?? '').trim().toLowerCase();
const READERS = ['admin', 'manager', 'accounts', 'finance_head'];

/** May read the dashboard: leadership, admin / manager, Accounts, the finance head, or a role given company finance. */
export const mayReadCeoBooks = (u) => {
  if (!u) return false;
  if (isLeadership(u) || READERS.includes(lc(u.role))) return true;
  const perms = Array.isArray(u.permissions) ? u.permissions : [];
  return perms.some((p) => p === 'company_finance' || String(p).startsWith('company_finance.'));
};

/** May change the setup: admin / manager and leadership. */
export const maySetCeoBooks = (u) => !!u && (isLeadership(u) || ['admin', 'manager'].includes(lc(u.role)));

const refuse = (res) => res.status(403).json({ message: 'The CEO dashboard is for the leadership and the finance team.' });

// @route GET /api/ceo-books?fy=2026 — the dashboard for a fiscal year (this one when the year is locked)
export const getCeoBooks = asyncHandler(async (req, res) => {
  if (!mayReadCeoBooks(req.user)) return refuse(res);
  const data = await ceoBooksDashboard({ fy: req.query.fy });
  res.json({ ...data, canSetup: maySetCeoBooks(req.user) });
});

// @route GET /api/ceo-books/settings
export const getCeoBooksSettings = asyncHandler(async (req, res) => {
  if (!mayReadCeoBooks(req.user)) return refuse(res);
  res.json({ ...settingView(await loadCeoBooksSetting()), companyNameDefault: process.env.COMPANY_NAME || 'Team N Makeovers', canSetup: maySetCeoBooks(req.user) });
});

// @route PUT /api/ceo-books/settings {fyStartMonth?, lockFy?, companyName?, sections?}
export const updateCeoBooksSettings = asyncHandler(async (req, res) => {
  if (!maySetCeoBooks(req.user)) return res.status(403).json({ message: 'Only admin, a manager or the CEO can set up the CEO dashboard.' });
  const { value, error } = cleanSetting(req.body ?? {});
  if (error) return res.status(400).json({ message: error });
  await loadCeoBooksSetting();
  await CeoBooksSetting.updateOne({ key: 'ceo' }, { $set: { ...value, updatedBy: req.user._id, updatedByName: req.user.name || '' } });
  res.json({ ...settingView(await loadCeoBooksSetting()), companyNameDefault: process.env.COMPANY_NAME || 'Team N Makeovers', canSetup: true });
});
