import express from 'express';
import { admin, protect } from '../middleware/authMiddleware.js';
import { staffRoles } from '../middleware/botAuthMiddleware.js';
import { MANAGER_ROLES } from '../utils/agentAccess.js';
import { getAssignableUsers, getHistory, getSettings, resumeAgents, stopAgents, updateSettings } from '../controllers/agentSettingsController.js';

const router = express.Router();

router.use(protect);

// Read (any signed-in staff).
router.get('/', getSettings);
router.get('/history', getHistory);
// The staff list for the duty pickers (admin) and for the handover assign dialog (every manager level role, so a manager can assign). Sales: 403.
router.get('/assignable-users', staffRoles(MANAGER_ROLES), getAssignableUsers);

// Change, stop and resume (admin only; every change needs a written reason and is kept in the history).
router.put('/', admin, updateSettings);
router.post('/stop', admin, stopAgents);
router.post('/resume', admin, resumeAgents);

export default router;
