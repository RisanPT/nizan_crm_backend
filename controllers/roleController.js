import Role from '../models/Role.js';
import User from '../models/User.js';
import { PERMISSION_KEYS } from '../models/Role.js';
import { LEADERSHIP_ROLES, LEADERSHIP_BANNED_PERMISSIONS, clampPermissions } from '../utils/leadership.js';

const ALL = [...PERMISSION_KEYS];

// What the CEO and the Executive Director carry: a view-and-decide role (writes are refused in middleware/ceoGuard.js). Explicit
// sub-keys ONLY: a parent key such as staff / payables / company_finance would open salaries and bank screens, and `it` opens the
// full-database backup (utils/leadership.js keeps those off however the role is edited).
export const LEADERSHIP_PERMISSIONS = [
  'dashboard',
  'ceo',
  'reports', // the CEO daily report
  'planning',
  'planning.manage', // sees every company project and can decide on proposals
  'payables.dashboard', // Combined Accounts Dashboard + Work Profit
  'payables.transactions',
  'payables.admin_expenses',
  'payables.collections',
  'payables.fleet_expenses',
  'payables.subscriptions',
  'payables.sales_returns',
  'finance',
  'company_reports',
  'company_finance.month_end', // Month-End Review, targets, the CEO Decisions log
  'company_finance.dept_reviews',
  'company_finance.sales_reports',
  'company_finance.aging',
  'company_finance.reports',
  'company_finance.pnl', // Profit & Loss (totals by account) — the month-end review links to it
  'company_finance.gst', // the tax filing tracker — the month-end review links to it
  'company_finance.assets',
  'sales.dashboard',
  'marketing.insights',
  'hr_analytics',
  'staff.evaluation',
];

// What the CRM team (and the CRM Head) can open.
const CRM_PERMISSIONS = ['clients', 'calendar', 'bookings', 'trials'];
// What the default CRM role was first seeded with — `staff` included. Only a role still EXACTLY like this loses `staff` on boot.
const CRM_OLD_DEFAULT = [...CRM_PERMISSIONS, 'staff'];

// Mirrors the hard-coded matrix that used to live in app_role.dart, so seeding
// reproduces today's behaviour exactly and nothing changes until an admin
// edits a role.
const DEFAULT_ROLES = [
  { key: 'admin', label: 'Administrator', homeRoute: '/', permissions: ALL },
  {
    key: 'manager',
    label: 'Manager',
    homeRoute: '/clients',
    // Team N Website is admin + marketing_admin only (decided 2026-11-16).
    permissions: ALL.filter((p) => p !== 'dashboard' && p !== 'website'),
  },
  // The CRM team. `staff` is NOT given: it opens every employee's pay and bank details (utils/hrAccess.js). The CRM Head
  // manages their own team through department-head scoping instead.
  {
    key: 'crm',
    label: 'CRM',
    homeRoute: '/booking/requests',
    permissions: CRM_PERMISSIONS,
  },
  // The CRM Head: assigns the team's work and sees everyone's figures (utils/crmAccess.js). The home stays the booking requests,
  // so an older app that does not know the CRM dashboard never lands on a page it cannot open — the newer app sends the head on.
  {
    key: 'crm_manager',
    label: 'CRM Head',
    homeRoute: '/booking/requests',
    permissions: CRM_PERMISSIONS,
  },
  {
    key: 'sales',
    label: 'Sales',
    homeRoute: '/sales/home',
    permissions: ['clients', 'calendar', 'bookings', 'sales'],
  },
  {
    key: 'artist',
    label: 'Artist',
    homeRoute: '/',
    permissions: ['dashboard', 'calendar', 'finance', 'leave'],
  },
  { key: 'ceo', label: 'CEO', homeRoute: '/ceo', permissions: LEADERSHIP_PERMISSIONS },
  { key: 'executive_director', label: 'Executive Director', homeRoute: '/ceo', permissions: LEADERSHIP_PERMISSIONS },
  {
    key: 'artist_head',
    label: 'Artist Head',
    homeRoute: '/artist-head',
    permissions: [
      'dashboard',
      'clients',
      'calendar',
      'bookings',
      'trials',
      'staff',
      'sales',
      'reports',
    ],
  },
  {
    key: 'accounts',
    label: 'Accounts',
    homeRoute: '/accounts/dashboard',
    permissions: ['calendar', 'bookings', 'sales', 'finance', 'payables'],
  },
  {
    key: 'finance_head',
    label: 'Finance Head',
    homeRoute: '/finance-head',
    permissions: [
      'clients',
      'calendar',
      'bookings',
      'finance',
      'company_finance',
      'company_reports',
      'payables',
      'planning',
    ],
  },
  {
    key: 'fleet_manager',
    label: 'Fleet Manager',
    homeRoute: '/fleet/assignments',
    permissions: ['calendar', 'fleet'],
  },
  { key: 'driver', label: 'Driver', homeRoute: '/driver/jobs', permissions: [] },
  {
    key: 'inventory_manager',
    label: 'Inventory Manager',
    homeRoute: '/inventory',
    permissions: ['inventory', 'payables'],
  },
  {
    key: 'marketing_admin',
    label: 'Marketing Admin',
    homeRoute: '/marketing/dashboard',
    permissions: ['marketing', 'website'],
  },
  // The app has always opened the Marketing screens for these two (app_role.dart); without a role here the server refused nearly every
  // one of them (audit TM-6). The Marketing Manager runs the team (marketingEodController isManagerOrAdmin); the executive is a member.
  {
    key: 'marketing_manager',
    label: 'Marketing Manager',
    homeRoute: '/marketing/team',
    permissions: ['marketing'],
  },
  {
    key: 'marketing_executive',
    label: 'Marketing Executive',
    homeRoute: '/marketing/team',
    permissions: ['marketing'],
  },
  {
    key: 'it',
    label: 'IT',
    homeRoute: '/it/projects',
    permissions: ['it'],
  },
  {
    // Full IT access (projects/WBS/Gantt, task board, tickets & help desk),
    // landing on the projects list. IT features are gated by the single 'it'
    // permission, so this role behaves like 'it'.
    key: 'project_manager',
    label: 'Project Manager',
    homeRoute: '/it/projects',
    permissions: ['it'],
  },
  {
    // Oversees ALL company projects across departments — the Company Projects
    // portfolio + leadership Planning Dashboard, and full create/manage on every
    // project (via the `planning.manage` permission → projectAccess.seesAllProjects).
    key: 'executive_coordinator',
    label: 'Executive Coordinator',
    homeRoute: '/projects',
    permissions: ['planning.manage'],
  },
  {
    // Employee self-service (ESS): an ordinary staff member logging in to apply
    // for leave, view their own payslip/attendance and raise their own requests.
    // Self endpoints are scoped by the account's linked employeeId; the `leave`
    // key surfaces the Leave nav. HR-admin views need their own permission keys.
    key: 'employee',
    label: 'Employee (Self-service)',
    homeRoute: '/hr/home',
    permissions: ['leave'],
  },
  {
    key: 'stylist',
    label: 'Stylist',
    homeRoute: '/consultations/dashboard',
    permissions: [
      'consultations',
      'consultations.calendar',
      'consultations.notes',
      'consultations.reports',
      'stylist',
      'stylist.today',
      'stylist.clients',
      'stylist.calendar',
      'stylist.notes',
      'stylist.reports',
    ],
  },
];

// HR module keys that every full-access role (admin, manager) should carry.
// Added to existing roles on boot via ensureDefaultRoles() so deployments that
// were seeded before the HRMS modules existed pick them up without a reseed.
const HR_MODULE_KEYS = [
  'approvals',
  'recruitment',
  'onboarding',
  'offboarding',
  'shift',
  'timesheet',
  'reimbursement',
  'travel',
  'lms',
  'engagement',
  'hr_letters',
  'hr_analytics',
  'designations',
  'hr_files',
  'org',
  'regularization',
  'compensation',
  'grievance',
  'leave',
];

// Accept a module key ('sales') or a namespaced sub-feature key ('sales.leads').
// Sub-keys are validated by their PARENT so the backend needs no separate list —
// the Flutter catalogue (app_permissions.dart) is the source of truth for which
// sub-features exist.
const KEY_RE = /^[a-z0-9_]+(?:\.[a-z0-9_]+)?$/;
const sanitizePermissions = (input = []) =>
  (Array.isArray(input) ? input : [])
    .map((p) => String(p).trim().toLowerCase())
    .filter((p) => KEY_RE.test(p) && PERMISSION_KEYS.includes(p.split('.')[0]));

const slugify = (value = '') =>
  String(value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

/// Creates any missing default roles. Safe to call repeatedly — it never
/// overwrites permissions an admin has already customised.
export { CRM_PERMISSIONS, CRM_OLD_DEFAULT };

export const ensureDefaultRoles = async () => {
  for (const def of DEFAULT_ROLES) {
    const existing = await Role.findOne({ key: def.key });
    if (!existing) {
      await Role.create({ ...def, isSystem: true });
    }
  }
  // The CEO and the Executive Director never hold the keys that open pay, bank details or the backup — taken off again here if an
  // admin ever ticked them (and kept off in updateRole below).
  // A role that held one of them (typically a parent such as `payables` or `company_finance`, which opened whole modules) is given the
  // safe sub-keys in their place — otherwise taking the parent away would leave the leader with no Money or Finance screens at all.
  const hadBanned = (await Role.find({ key: { $in: LEADERSHIP_ROLES }, permissions: { $in: LEADERSHIP_BANNED_PERMISSIONS } }).select('key').lean()).map((r) => r.key);
  await Role.updateMany({ key: { $in: LEADERSHIP_ROLES } }, { $pull: { permissions: { $in: LEADERSHIP_BANNED_PERMISSIONS } } });
  if (hadBanned.length) await Role.updateMany({ key: { $in: hadBanned } }, { $addToSet: { permissions: { $each: LEADERSHIP_PERMISSIONS } } });
  // The CRM role used to carry `staff`, which let every CRM login see all employees' pay and bank details. Taken off the untouched
  // default only (exactly the keys it was seeded with): a role an admin has edited keeps what the admin chose.
  await Role.updateOne(
    { key: 'crm', permissions: { $size: CRM_OLD_DEFAULT.length, $all: CRM_OLD_DEFAULT } },
    { $pull: { permissions: 'staff' } }
  );
  // One-time nudge: point the Sales role at the new personal dashboard, but only
  // if it's still the previous default (never override an admin's custom home).
  await Role.updateOne(
    { key: 'sales', homeRoute: '/sales/leads' },
    { $set: { homeRoute: '/sales/home' } }
  );
  // Ensure a Project Manager role (possibly created earlier in the Roles UI
  // without the IT feature ticked) actually has IT access. $addToSet only adds
  // 'it', never removes an admin's other picks.
  await Role.updateOne(
    { key: 'project_manager' },
    { $addToSet: { permissions: 'it' } }
  );
  await Role.updateOne(
    { key: 'project_manager', homeRoute: '/' },
    { $set: { homeRoute: '/it/projects' } }
  );
  // Ensure an Executive Coordinator role always carries planning.manage (so it
  // sees & manages every company project). $addToSet never removes admin picks.
  await Role.updateOne(
    { key: 'executive_coordinator' },
    { $addToSet: { permissions: 'planning.manage' } }
  );
  // Ensure Artist Head and Artist roles carry calendar access so they can view
  // and coordinate works across dates.
  await Role.updateOne(
    { key: 'artist_head' },
    { $addToSet: { permissions: 'calendar' } }
  );
  await Role.updateOne(
    { key: 'artist' },
    { $addToSet: { permissions: 'calendar' } }
  );
  // Grant the HRMS module keys to the full-access roles on existing deployments
  // (admin & manager). $addToSet only adds the missing keys; admin's other picks
  // and any admin customisation are untouched.
  await Role.updateMany(
    { key: { $in: ['admin', 'manager'] } },
    { $addToSet: { permissions: { $each: HR_MODULE_KEYS } } }
  );
  // Team N Website menu for existing deployments: admin + marketing_admin.
  // $addToSet only adds the key; nothing else on the role changes.
  await Role.updateMany(
    { key: { $in: ['admin', 'marketing_admin'] } },
    { $addToSet: { permissions: 'website' } }
  );
};

export const getPermissionCatalogue = async (_req, res) => {
  res.json({ permissions: PERMISSION_KEYS });
};

export const getRoles = async (_req, res) => {
  try {
    await ensureDefaultRoles();
    const roles = await Role.find({}).sort({ isSystem: -1, label: 1 }).lean();

    // Attach how many users sit on each role so the UI can warn before changes.
    const counts = await User.aggregate([
      { $group: { _id: '$role', count: { $sum: 1 } } },
    ]);
    const countMap = new Map(counts.map((c) => [c._id, c.count]));

    res.json(
      roles.map((r) => ({ ...r, userCount: countMap.get(r.key) ?? 0 }))
    );
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const createRole = async (req, res) => {
  try {
    const { label, permissions, homeRoute } = req.body;
    const trimmedLabel = String(label ?? '').trim();
    if (!trimmedLabel) {
      return res.status(400).json({ message: 'Role name is required.' });
    }

    const key = slugify(req.body.key || trimmedLabel);
    if (!key) {
      return res.status(400).json({ message: 'Invalid role name.' });
    }
    if (await Role.findOne({ key })) {
      return res.status(400).json({ message: 'A role with this name already exists.' });
    }

    const role = await Role.create({
      key,
      label: trimmedLabel,
      permissions: sanitizePermissions(permissions),
      homeRoute: String(homeRoute ?? '/').trim() || '/',
      isSystem: false,
    });
    res.status(201).json(role);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const updateRole = async (req, res) => {
  try {
    const role = await Role.findById(req.params.id);
    if (!role) return res.status(404).json({ message: 'Role not found.' });

    const { label, permissions, homeRoute, active } = req.body;

    // Permissions and landing page are editable for every role; the key and
    // name of a system role stay fixed because other code branches on them.
    if (permissions !== undefined) {
      role.permissions = clampPermissions(role.key, sanitizePermissions(permissions));
    }
    if (homeRoute !== undefined) {
      role.homeRoute = String(homeRoute).trim() || '/';
    }
    if (label !== undefined && !role.isSystem) {
      const trimmed = String(label).trim();
      if (trimmed) role.label = trimmed;
    }
    if (active !== undefined && !role.isSystem) {
      role.active = Boolean(active);
    }

    await role.save();
    res.json(role);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const deleteRole = async (req, res) => {
  try {
    const role = await Role.findById(req.params.id);
    if (!role) return res.status(404).json({ message: 'Role not found.' });
    if (role.isSystem) {
      return res.status(400).json({ message: 'Built-in roles cannot be deleted.' });
    }

    const inUse = await User.countDocuments({ role: role.key });
    if (inUse > 0) {
      return res.status(400).json({
        message: `${inUse} user(s) still use this role. Reassign them first.`,
      });
    }

    await role.deleteOne();
    res.json({ message: 'Role deleted.' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/// Resolves the effective permission list for a role key.
export const permissionsForRole = async (roleKey) => {
  const key = String(roleKey ?? '').trim().toLowerCase();
  const role = await Role.findOne({ key }).lean();
  if (role?.permissions?.length) return role.permissions;
  const fallback = DEFAULT_ROLES.find((r) => r.key === key);
  return fallback?.permissions ?? [];
};

/// Landing page configured for a role, used so custom roles know where to
/// send the user after login.
export const homeRouteForRole = async (roleKey) => {
  const key = String(roleKey ?? '').trim().toLowerCase();
  const role = await Role.findOne({ key }).lean();
  if (role?.homeRoute) return role.homeRoute;
  const fallback = DEFAULT_ROLES.find((r) => r.key === key);
  return fallback?.homeRoute ?? '';
};
