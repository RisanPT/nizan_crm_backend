// Geography changes (add / edit / move / delete a zone, state, region, district or pincode) only by the people who manage it
// (utils/geoAccess.js), and a place still in use is never deleted (services/geographyAdmin.js geoUsage) — 2026-12-02.
import { attachRolePermissions } from './authMiddleware.js';
import { mayEditGeography } from '../utils/geoAccess.js';
import { geoUsage } from '../services/geographyAdmin.js';

const NAMES = { zone: 'zone', state: 'state', region: 'region', district: 'district' };

const onlyEditors = (req, res, next) => {
  if (mayEditGeography(req.user)) return next();
  return res.status(403).json({ code: 'GEO_EDIT_NOT_ALLOWED', message: 'Only admin, managers and staff with the Services permission can change geography.' });
};

/** After protect: the role's permissions, then the editors' check. */
export const geoEditor = [attachRolePermissions, onlyEditors];

/** Before a delete: refuse (409) while anything still uses the place — move those first, or deactivate it instead. */
export const geoDeleteGuard = (level) => async (req, res, next) => {
  try {
    const usage = await geoUsage(level, req.params.id);
    if (!usage.total) return next();
    return res.status(409).json({
      code: 'GEO_IN_USE',
      message: `This ${NAMES[level] ?? 'place'} is still used by ${usage.text}. Make it inactive instead, or move those first.`,
      uses: usage.uses,
    });
  } catch (err) {
    return next(err);
  }
};
