// What the LEADERSHIP logins (the CEO and the Executive Director — see utils/leadership.js) may and may not do on the server. Pure —
// no database — so the rules can be tested without one (tests/ceoAccess.test.js). Applied by middleware/ceoGuard.js from `protect`,
// the one place every staff route passes through.
//
// Leadership sees everything the company runs on, changes nothing, and decides:
//   • reads (GET / HEAD / OPTIONS) are allowed everywhere EXCEPT the pay and bank-detail routes below;
//   • writes are refused everywhere EXCEPT the decisions in WRITE_ALLOW (approve / reject a project proposal, the CEO
//     Decisions log, clearing their own notifications);
//   • on the people list, pay and bank fields are stripped from what is sent back.
// A view-only role cannot be made by hiding buttons — many of these routes have no role check of their own.

import { isLeadership } from './leadership.js';
import { SENSITIVE_EMPLOYEE_FIELDS } from './hrAccess.js';

export const CEO_ROLE = 'ceo';

/// Kept under its old name: it now means "a leadership login" (the CEO or the Executive Director).
export const isCeo = isLeadership;

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// The only things a CEO may change.
const WRITE_ALLOW = [
  // approve / reject a project proposal
  { methods: ['POST'], re: /^\/api\/projects\/[^/]+\/(approve|reject)$/ },
  // the CEO Decisions log (add, update, defer, mark done, delete)
  { methods: ['POST', 'PUT', 'PATCH', 'DELETE'], re: /^\/api\/(reports|ceo)\/decisions(\/[^/]+)?$/ },
  // read / clear their own notifications
  { methods: ['PATCH'], re: /^\/api\/notifications\/(read-all|clear-all|[^/]+\/(read|clear))$/ },
  // decide on what is waiting for them (approve / reject / defer) and set what reaches them
  { methods: ['POST'], re: /^\/api\/decisions\/[^/]+\/decide$/ },
  { methods: ['PUT'], re: /^\/api\/decision-policy$/ },
  // their own review of a reel, when the Creative Director has put them on the review panel (controllers/reelReviewController.js: only
  // a review given to them; the user, 2026-12-09)
  { methods: ['PUT'], re: /^\/api\/reel-reviews\/tasks\/[^/]+$/ },
  // the setup of their own dashboard (fiscal year lock, sections) — the user's choice, 2026-11-27
  { methods: ['PUT'], re: /^\/api\/ceo-books\/settings$/ },
  // their own internal mail (send, drafts, attachments, read / star / trash) — it only ever touches their own mailbox
  { methods: ['POST', 'PUT', 'PATCH', 'DELETE'], re: /^\/api\/mail\/(send|attachments|settings|drafts(\/[^/]+)?|templates(\/[^/]+)?|threads\/[^/]+)$/ },
  // the Community groups they are in: write, edit and delete their messages, read marks, mute, leave (not making or running groups)
  { methods: ['POST', 'PUT', 'PATCH', 'DELETE'], re: /^\/api\/community\/groups\/[^/]+\/(messages(\/[^/]+)?|attachments|read|mute|leave)$/ },
];

// Pay, bank details, people's documents and the keys to the system: not even readable. (The user LIST stays readable — the
// dashboards use it to name people — and changing a user is a write, which is refused anyway.) (Totals reach the CEO through
// the dashboards and the month-end review, which only ever add figures up.)
const DENY = [
  /^\/api\/salaries(\/|$)/,
  /^\/api\/hra(\/|$)/,
  /^\/api\/compensation(\/|$)/,
  /^\/api\/timebox\/payroll/,
  /^\/api\/bank-accounts(\/|$)/,
  /^\/api\/employee-documents(\/|$)/,
  /^\/api\/letters(\/|$)/,
  /^\/api\/backup(\/|$)/,
  /^\/api\/roles(\/|$)/,
  /^\/api\/meta\/webhook(\/|$)/, // Meta's own call (no login); a person never needs it
  /^\/api\/agent-(bot-clients|audit)(\/|$)/, // the AI bots' service logins, and the agents' audit log (admin and manager only)
  // routes that carry pay although their name does not say so (found by looking at what each response holds):
  /^\/api\/audit(\/|$)/, // the audit log keeps every salary change as from → to
  /^\/api\/employees\/[^/]+\/increments(\/|$)/, // previous and new salary
  /^\/api\/accounting\/(journal|ledger)(\/|$)/, // vouchers such as "Salary · <name>" and "HRA · <name>"
  /^\/api\/offboarding\/[^/]+\/settlement(\/|$)/, // base salary and the final settlement
  /^\/api\/recruitment\/offers(\/|$)/, // the salary offered to a candidate
  /^\/api\/finance-head(\/|$)/, // the Finance Head dashboard: department expense totals include salaries (a small department = one person's pay)
  /^\/api\/hr-head(\/|$)/, // the HR Head dashboard: for HR only (the user's choice, 2026-12-24)
];

// Fields taken out of the people list on its way to the CEO.
// (the one list HR itself uses for "only HR / payroll may read", plus the raise history fields)
export const REDACTED_FIELDS = [...SENSITIVE_EMPLOYEE_FIELDS, 'previousSalary', 'newSalary'];
const REDACT_PATHS = [/^\/api\/employees(\/|$)/];

// Text that names a person's pay on a voucher, a transaction or an expense row ("Salary · Aisha", "HRA - Aisha (11/2026)"): such
// lines are dropped from lists (company and department totals stay).
const SCRUB_PATHS = [/^\/api\/(accounting|cash-transactions|admin-expenses|reports|dashboard)(\/|$)/];
const PAY_TEXT = /^(salary|hra)(\s*[·\-–]\s*).+$/i;

const pathOf = (url) => String(url ?? '').split('?')[0].replace(/\/+$/, '').toLowerCase() || '/';

/**
 * What to do with this request from a leadership login.
 * → { ok: true, redact: boolean, scrub: boolean } or { ok: false, status: 403, code, message }
 */
export const ceoVerdict = (method, url) => {
  const m = String(method ?? 'GET').toUpperCase();
  const path = pathOf(url);

  if (DENY.some((re) => re.test(path))) {
    return { ok: false, status: 403, code: 'CEO_NO_ACCESS', message: 'Pay, bank details and system settings are not part of the CEO login.' };
  }
  if (!SAFE_METHODS.has(m) && !WRITE_ALLOW.some((r) => r.methods.includes(m) && r.re.test(path))) {
    return { ok: false, status: 403, code: 'CEO_READ_ONLY', message: 'This login is view-only. You can decide on proposals and keep the decisions log.' };
  }
  const read = SAFE_METHODS.has(m);
  return { ok: true, redact: read && REDACT_PATHS.some((re) => re.test(path)), scrub: read && SCRUB_PATHS.some((re) => re.test(path)) };
};

/** A copy of [value] without the redacted fields, however deep (arrays, nested objects, populated documents). */
export const redactPay = (value) => {
  if (Array.isArray(value)) return value.map(redactPay);
  if (value && typeof value === 'object') {
    if (value instanceof Date) return value;
    const plain = typeof value.toJSON === 'function' ? value.toJSON() : value;
    if (plain !== value) return redactPay(plain);
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (!REDACTED_FIELDS.includes(k)) out[k] = redactPay(v);
    }
    return out;
  }
  return value;
};

const plainOf = (v) => (v && typeof v === 'object' && !(v instanceof Date) && typeof v.toJSON === 'function' ? v.toJSON() : v);

/// Is this list item a line about one person's pay: a bare "Salary · Aisha", or a row with such a text in it (a voucher, a transaction)?
const isPayRow = (item) => {
  const v = plainOf(item);
  if (typeof v === 'string') return PAY_TEXT.test(v);
  if (!v || typeof v !== 'object' || v instanceof Date || Array.isArray(v)) return false;
  return Object.values(v).some((x) => typeof x === 'string' && PAY_TEXT.test(x));
};

/// A copy of [value] without the lines that are one person's pay. In a LIST, a row such as {narration: "Salary · Aisha", amount: 48211}
/// is dropped altogether (the amount alone is her salary, name or no name); a text standing alone, in an object, becomes
/// "Salary · (staff)". Company and department TOTALS are untouched — those are what a leader reads.
export const scrubPayText = (value) => {
  if (typeof value === 'string') {
    const m = PAY_TEXT.exec(value);
    return m ? `${m[1]} · (staff)` : value;
  }
  if (Array.isArray(value)) return value.filter((x) => !isPayRow(x)).map(scrubPayText);
  if (value && typeof value === 'object') {
    if (value instanceof Date) return value;
    const plain = plainOf(value);
    if (plain !== value) return scrubPayText(plain);
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = scrubPayText(v);
    return out;
  }
  return value;
};

// ── every API mount, classified (tests/leadershipMounts.test.js fails when server.js gains a mount that is in neither list, so
// a new route is a deliberate decision, not an oversight) ───────────────────────────────────────────────────────────────────────
// Refused outright (GET included):
export const LEADERSHIP_DENIED_MOUNTS = [
  '/api/salaries', '/api/hra', '/api/compensation', '/api/bank-accounts', '/api/employee-documents', '/api/letters',
  '/api/backup', '/api/roles', '/api/audit', '/api/meta/webhook',
  '/api/agent-bot-clients', '/api/agent-audit', // the AI bots' service logins (admin only); the agents' audit log (admin and manager)
  // the Finance Head dashboard: its department split carries salary totals (a small department's total is one person's pay)
  '/api/finance-head',
  // the HR Head dashboard: HR's own working view (the user chose HR, the HR head, admin and manager only — 2026-12-24)
  '/api/hr-head',
];

// Readable (the guard still refuses every write except the decisions below, and strips or scrubs pay where a response carries it).
// Some of these have sub-routes on the deny list above: /api/accounting (journal, ledger), /api/employees (increments, and pay
// fields on every record), /api/offboarding (settlement), /api/recruitment (offers), /api/timebox (payroll).
export const LEADERSHIP_READ_OK_MOUNTS = [
  '/api/agent-alerts', '/api/agent-settings', '/api/bot',
  // Step 3: handovers, conversations (customer messages), drafts and the not-booked reasons. Read-only for leadership (the guard refuses every
  // write; approving a draft is a POST, so a CEO cannot decide one). Customer chat is no more sensitive than /api/leads and /api/whatsapp,
  // which leadership already reads; pay and bank data are not here.
  '/api/agent-handovers', '/api/agent-conversations', '/api/agent-messages', '/api/agent-leads', // /api/bot is the bot's own login, never a staff session
  '/api/agent-quotes', // Phase B: the bot's quotes (CRM package prices already readable at /api/packages); read-only for leadership like the rest
  '/api/agent-calls', '/api/agent-marketing', // calls and marketing: call records, ad briefs and drafts, demand counts; read-only for leadership
  '/api', '/api/account-reports', '/api/accounting', '/api/addon-services', '/api/admin-expenses', '/api/app-clients',
  '/api/allocation', '/api/approvals', '/api/artist-payouts', '/api/artist-portfolio', '/api/artist-teams', '/api/assets', '/api/associate-works', '/api/associates', '/api/attendances', '/api/auth', '/api/blocked-dates',
  '/api/booking-advances', '/api/booking-form', '/api/bookings', '/api/budgets', '/api/cash-transactions', '/api/ceo', '/api/ceo-books', '/api/chat', '/api/client',
  '/api/client/auth', '/api/collections', '/api/company-reports', '/api/consultations', '/api/content', '/api/countries', '/api/coupons', '/api/creative', '/api/crm', '/api/crm-report', '/api/bride-record', '/api/calendar-marks', '/api/customers',
  '/api/dashboard', '/api/decision-policy', '/api/decisions', '/api/departments', '/api/designations', '/api/districts', '/api/employee-assets', '/api/employees',
  '/api/engagement', '/api/enquiry-counts', '/api/expense-categories', '/api/expenses', '/api/fleet',
  '/api/fleet/availability', '/api/fleet/gps-km', '/api/food-allowances', '/api/schedule-food', '/api/fuel-expenses', '/api/fuel-prices', '/api/geo', '/api/geography', '/api/booking-intel',
  '/api/goals', '/api/grievances', '/api/help', '/api/hr', '/api/hr-analytics', '/api/inventory', '/api/it-tasks',
  '/api/leads', '/api/leave', '/api/leave-cover', '/api/lms', '/api/mail', '/api/community', '/api/manpower', '/api/marketing', '/api/marketing/campaign-hub', '/api/marketing/coordinations', '/api/marketing/eod', '/api/marketing/lead-report', '/api/marketing/portfolio', '/api/marketing/socials', '/api/marketing/strategies', '/api/marketing/weekly', '/api/marketing/reports', '/api/marketing/media', '/api/marketing/team', '/api/meta', '/api/monthly-objectives',
  '/api/notifications', '/api/offboarding', '/api/okrs', '/api/onboarding', '/api/packages', '/api/performance',
  '/api/pincodes', '/api/project-docs', '/api/projects', '/api/recruitment', '/api/reel-reviews', '/api/regions', '/api/regularizations',
  '/api/reimbursements', '/api/reports', '/api/reviews', '/api/work-visits', '/api/client-journey', '/api/sales-reports', '/api/sales-returns', '/api/sales-targets',
  '/api/shifts', '/api/shoot-costs', '/api/slots', '/api/states', '/api/strategic-vision', '/api/stylist-clients', '/api/subscriptions',
  '/api/talent', // the public talent pages (a release to sign, "see it first", a bride's finals) — token links, no login
  '/api/tax-filings', '/api/tickets', '/api/time-blocks', '/api/timebox', '/api/timesheets', '/api/travel',
  '/api/trial-packages', '/api/trials', '/api/upload', '/api/vehicles',
  // Team N website: the public enquiry form and the CMS (read-only for leadership; the guard refuses CMS writes).
  '/api/website/admin', '/api/website/public', '/api/whatsapp', '/api/work-footage', '/api/work-profit', '/api/zones',
];
