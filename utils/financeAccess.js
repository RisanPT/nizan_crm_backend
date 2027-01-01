// Who may read the company's money lists (pure; tests/financeAccess.test.js). The user, 2027-01-01: an artist's login shows no overall
// collected amount, and hiding it in the app is not enough: these addresses used to answer anybody who was signed in.
//
//   GET /api/reports/finance              an artist and a driver get only their own EXPENSES, whoever they ask for
//   GET /api/collections/payments-received   Accounts, the owners, and whoever holds the Artist Collection screen (payables.collections)
//   GET /api/reports/financial-analyst    Accounts, the owners, and whoever holds the CEO report (reports: the Artist Head has it)
//
// The permissions are the ones the app opens those screens by (app_router.dart), so nobody who can open one loses it. Mount
// `attachRolePermissions` before the last two. An artist's or a driver's login never reads them, whatever its role record says.
import { hasModule, hasPerm, isFullAccess } from './hrAccess.js';
import { isLeadership } from './leadership.js';

const roleOf = (user) => String(user?.role ?? '').trim().toLowerCase();

/** Sees only their own collections and expenses (the same two roles as services/financeList.js). */
export const isOwnEntriesOnly = (user) => ['artist', 'driver'].includes(roleOf(user));

const isFinance = (user) => isFullAccess(user) || ['accounts', 'finance_head'].includes(roleOf(user)) || isLeadership(user);

export const canReadPaymentsReceived = (user) => !isOwnEntriesOnly(user) && (isFinance(user) || hasPerm(user, 'payables.collections'));

export const canReadAnalystReport = (user) => !isOwnEntriesOnly(user) && (isFinance(user) || hasModule(user, 'reports'));

/** Express: 403 unless [rule](req.user). */
export const onlyIf = (rule) => (req, res, next) => (rule(req.user) ? next() : res.status(403).json({ message: 'No finance access' }));
