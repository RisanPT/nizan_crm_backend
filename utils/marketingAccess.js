import { permissionsForRole } from '../controllers/roleController.js';
import { marketingManagerFlag } from '../controllers/marketingEodController.js';

// The one Marketing access rule every Marketing screen uses (audit TM-6 / TM-7 / TM-18): the full-access roles, any role whose
// permission list holds `marketing` (the whole module — a role given only some `marketing.*` screens is not widened here), or a login that is the
// Marketing Manager through the team (its member holds that role this month, or it heads the Marketing department). The
// marketing_manager and marketing_executive roles carry `marketing` by default (roleController DEFAULT_ROLES), so the screens the app
// opens for them answer instead of refusing.
const FULL_ACCESS = new Set(['admin', 'manager', 'marketing_admin']);

export const holdsMarketingPermission = (permissions = []) => permissions.includes('marketing');

export const canManageMarketing = async (u) => {
  if (!u) return false;
  if (FULL_ACCESS.has(String(u.role ?? '').toLowerCase())) return true;
  try {
    if (holdsMarketingPermission(await permissionsForRole(u.role))) return true;
  } catch {
    // fall through to the team check
  }
  return marketingManagerFlag(u);
};
