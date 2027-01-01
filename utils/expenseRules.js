// ARTIST EXPENSE RULES — the audit's open loopholes, closed with the safest choices (the user, 2026-12-24: "fix all with the safest
// choices"). Pure — tests/expenseRules.test.js. The controller (controllers/expenseController.js) applies them.
//
//   1. READ    — an artist / driver reads her own bills; the finance team, leadership, and any role an admin gave the Artist Finance
//                or Payables screens read everyone's. Anyone else is refused (before, every login could read every bill).
//   2. DATES   — a bill's date is never in the future (a 15-minute allowance for phone clocks). An artist / driver logs bills of the
//                last 7 days; older ones are added by Accounts (up to a year back).
//   3. COPIES  — the same bill photo can't be on two bills (refused). Same artist + same day + same kind + same amount is FLAGGED as a
//                possible duplicate for Accounts (two teas of ₹40 are real), never refused.
//   4. APPROVE — only admin, accounts and finance_head approve or reject (the server always said so; the app now agrees).
//   5. HISTORY — every bill keeps who changed what and when. An APPROVED bill's money fields (amount, date, kind, work, who it is
//                for) are changed only by those who approve, with a reason; an approval names the amount it saw, and is refused if
//                the bill changed since (the artist edited it meanwhile).
import { isLeadershipRole } from './leadership.js';
import { addDays, istDayKey, istStart, todayIst } from './istDate.js';
import { billsHistoryText, photosOf } from './expenseBills.js';

export const OWNER_ROLES = new Set(['artist', 'driver']);
export const EXPENSE_STAFF = new Set(['admin', 'manager', 'accounts', 'finance_head']);
export const APPROVER_ROLES = new Set(['admin', 'accounts', 'finance_head']);

export const isOwnerRole = (user) => OWNER_ROLES.has(user?.role);

/** Screens that show artist expenses: Artist Finance ('finance'), Payables / the Accounts dashboards ('payables…'), Company Finance. */
const READS_EXPENSES = (p) => {
  const k = String(p ?? '').trim().toLowerCase();
  return k === 'finance' || k === 'payables' || k.startsWith('payables.') || k === 'company_finance' || k.startsWith('company_finance.');
};

/**
 * May [user] read artist expenses? → 'own' (only her own), 'all', or null (refused). [user.permissions] = the role's granted
 * screens (middleware/authMiddleware.js attachRolePermissions); missing = none.
 */
export const expenseReadScope = (user) => {
  if (!user) return null;
  if (isOwnerRole(user)) return 'own';
  if (EXPENSE_STAFF.has(user.role) || isLeadershipRole(user.role)) return 'all';
  return (Array.isArray(user.permissions) ? user.permissions : []).some(READS_EXPENSES) ? 'all' : null;
};

export const ARTIST_DAYS_BACK = 7;
export const STAFF_DAYS_BACK = 366;
export const FUTURE_GRACE_MS = 15 * 60 * 1000;

/**
 * Is [value] an allowed date for a bill? → null, or the message (≤180 characters: the app shows a server message only up to that).
 * [owner] = the artist / driver herself is logging it.
 */
export const billDateProblem = (value, { owner = false, now = new Date() } = {}) => {
  const d = value instanceof Date ? value : new Date(value ?? '');
  if (value == null || value === '' || Number.isNaN(d.getTime())) return "Pick the bill's date.";
  if (d.getTime() > now.getTime() + FUTURE_GRACE_MS) return "The bill's date can't be in the future.";
  const today = istDayKey(now);
  const earliest = addDays(today, -(owner ? ARTIST_DAYS_BACK : STAFF_DAYS_BACK));
  if (d.getTime() < istStart(earliest).getTime()) {
    return owner
      ? `Bills older than ${ARTIST_DAYS_BACK} days are added by Accounts. Send the bill to Accounts.`
      : 'That date is more than a year back.';
  }
  return null;
};

export const earliestBillDay = ({ owner = false, now = new Date() } = {}) => addDays(istDayKey(now), -(owner ? ARTIST_DAYS_BACK : STAFF_DAYS_BACK));
export { todayIst };

const idOf = (v) => String(v?._id ?? v ?? '');
const paiseOf = (n) => Math.round((Number(n) || 0) * 100);

/** Same artist, same IST day, same kind, same amount → the same key (a possible duplicate). */
export const duplicateKey = (e) => `${idOf(e?.employeeId)}|${istDayKey(new Date(e?.date))}|${e?.category ?? 'other'}|${paiseOf(e?.amount)}`;

/**
 * For each of [items], the OTHER counted bills in [pool] that look like the same bill → Map id → [{ expenseId, date, amount, status,
 * reason: 'same_amount_day' | 'same_photo' }]. Rejected bills in the pool never count. An item with none is absent.
 */
export const findDuplicates = (items, pool) => {
  const live = (pool ?? []).filter((p) => p && p.status !== 'rejected');
  const byKey = new Map();
  const byPhoto = new Map();
  for (const p of live) {
    const k = duplicateKey(p);
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(p);
    for (const photo of photosOf(p)) {
      if (!byPhoto.has(photo)) byPhoto.set(photo, []);
      byPhoto.get(photo).push(p);
    }
  }
  const out = new Map();
  for (const it of items ?? []) {
    const id = idOf(it?._id ?? it?.id);
    if (!id || it.status === 'rejected') continue;
    const seen = new Set([id]);
    const hits = [];
    const add = (p, reason) => {
      const pid = idOf(p._id ?? p.id);
      if (seen.has(pid)) return;
      seen.add(pid);
      hits.push({ expenseId: pid, date: p.date, amount: Number(p.amount) || 0, status: p.status ?? 'pending', reason });
    };
    for (const photo of photosOf(it)) for (const p of byPhoto.get(photo) ?? []) add(p, 'same_photo');
    for (const p of byKey.get(duplicateKey(it)) ?? []) add(p, 'same_amount_day');
    if (hits.length) out.set(id, hits);
  }
  return out;
};

// ── history ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The fields whose change is kept in a bill's history, with how a value is written there. */
const TRACKED = {
  amount: (v) => (v == null ? '' : String(Math.round((Number(v) || 0) * 100) / 100)),
  date: (v) => (v ? new Date(v).toISOString() : ''),
  category: (v) => String(v ?? ''),
  workType: (v) => String(v ?? ''),
  bookingId: (v) => idOf(v),
  employeeId: (v) => idOf(v),
  meals: (v) => (Array.isArray(v) ? v.join('+') : String(v ?? '')),
  receiptImage: (v) => String(v ?? ''),
  bills: billsHistoryText, // several bills for one meal
  notes: (v) => String(v ?? '').slice(0, 200),
  eventDate: (v) => (v ? new Date(v).toISOString() : ''),
  cameramen: (v) => (Array.isArray(v) ? v.map((c) => String(c?.name ?? '')).filter(Boolean).join(', ') : ''),
};
export const TRACKED_FIELDS = Object.keys(TRACKED);

/** The money fields of an approved bill: only an approver changes them, with a reason. */
export const MONEY_FIELDS = ['amount', 'date', 'category', 'workType', 'bookingId', 'employeeId'];

/** What changed between [before] and [after] (plain objects) → [{ field, from, to }] (tracked fields only). */
export const changesBetween = (before, after) => {
  const out = [];
  for (const [field, text] of Object.entries(TRACKED)) {
    const from = text(before?.[field]);
    const to = text(after?.[field]);
    if (from !== to) out.push({ field, from: from.slice(0, 300), to: to.slice(0, 300) });
  }
  return out;
};

export const HISTORY_CAP = 50;

/** One history line. [user] = req.user (its name, else its role). */
export const historyEntry = ({ action, user, changes = [], note = '', at = new Date() }) => ({
  at,
  action,
  byUserId: user?._id ?? null,
  byName: String(user?.name ?? user?.role ?? '').trim().slice(0, 80),
  changes,
  note: String(note ?? '').trim().slice(0, 300),
});

/**
 * May this edit of an approved / rejected bill go ahead? → null or { status, message }.
 * [status] = the bill's status before the edit; [changed] = the fields that change; [role]; [reason] sent with the edit.
 */
export const decidedEditProblem = ({ status, changed, role, reason }) => {
  if (status !== 'verified') return null;
  const money = changed.filter((f) => MONEY_FIELDS.includes(f));
  if (!money.length) return null;
  if (!APPROVER_ROLES.has(role)) return { status: 403, message: 'Only Accounts can change an approved bill.' };
  if (String(reason ?? '').trim().length < 5) return { status: 400, message: "Say why you're changing an approved bill." };
  return null;
};

/** The amount an approver saw ([expected]) against the bill's logged amount now → null or the message (HTTP 409). */
export const staleApprovalProblem = ({ expected, current }) => {
  if (expected === undefined || expected === null || expected === '') return null;
  const n = Number(expected);
  if (!Number.isFinite(n)) return null;
  if (paiseOf(n) === paiseOf(current)) return null;
  return `This bill was changed (now ₹${(Math.round((Number(current) || 0) * 100) / 100).toLocaleString('en-IN')}). Open it again before approving.`;
};
