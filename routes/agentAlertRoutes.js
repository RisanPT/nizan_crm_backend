// The alerts the AI agents raise, for staff (mounted at /api/agent-alerts). Roles: admin, manager, sales manager, regional manager.
//   GET  /?status=&kind=&limit=   { items, counts: { open, acknowledged, resolved } }
//   GET  /:id                     one alert with its timeline
//   POST /:id/acknowledge         { note? }
//   POST /:id/resolve             { note, resolution }; the note is required.
// Resolving only records the note and the resolution. It never moves money and never touches a booking; a refund is only requested.
// Every action is written to the audit log.
import express from 'express';
import asyncHandler from 'express-async-handler';
import { protect } from '../middleware/authMiddleware.js';
import { staffRoles } from '../middleware/botAuthMiddleware.js';
import { acknowledge, getAlerts, getOneAlert, resolve } from '../controllers/agentAlertController.js';
import { ALERT_ROLES } from '../utils/agentAccess.js';

const router = express.Router();

router.use(protect, staffRoles(ALERT_ROLES));
router.get('/', asyncHandler(getAlerts));
router.get('/:id', asyncHandler(getOneAlert));
router.post('/:id/acknowledge', asyncHandler(acknowledge));
router.post('/:id/resolve', asyncHandler(resolve));

export default router;
