// The AI agents' audit log, for staff (mounted at /api/agent-audit).
//   GET /?limit=&actorType=&action=&before=   admin and manager; newest first.
// Read-only on purpose: entries are written by the settings, alert, bot-client and bot code (services/agentAudit.js) and no route
// changes or removes one.
import express from 'express';
import asyncHandler from 'express-async-handler';
import { protect } from '../middleware/authMiddleware.js';
import { staffRoles } from '../middleware/botAuthMiddleware.js';
import { getAudit } from '../controllers/agentAuditController.js';
import { AUDIT_ROLES } from '../utils/agentAccess.js';

const router = express.Router();

router.use(protect, staffRoles(AUDIT_ROLES));
router.get('/', asyncHandler(getAudit));

export default router;
