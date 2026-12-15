// Who may see the Geography screen and change geography (zones, states, regions, districts, pincodes) — 2026-12-02.
// The same people the app shows the screen to (Access.canSeeServices): admin / manager, and any role given the Services
// permission. Everyone else can still READ the lists (booking forms, the website and pricing need them) but not change them.
// Needs req.user.permissions (mount attachRolePermissions first).
import { hasModule, isFullAccess } from './hrAccess.js';

export const mayEditGeography = (user) => isFullAccess(user) || hasModule(user, 'services');
