// Decisions on the bot's drafts (mounted at /api/agent-messages). Status changes ONLY: approving a draft sends NOTHING to a customer.
//   POST /:id/approve        POST /:id/edit-approve { text }        POST /:id/reject { reason? }
import express from 'express';
import asyncHandler from 'express-async-handler';
import { protect } from '../middleware/authMiddleware.js';
import { staffRoles } from '../middleware/botAuthMiddleware.js';
import { approve, editApprove, reject } from '../controllers/agentConversationController.js';
import { HANDOVER_ROLES } from '../utils/agentAccess.js';

const router = express.Router();

router.use(protect, staffRoles(HANDOVER_ROLES));
router.post('/:id/approve', asyncHandler(approve));
router.post('/:id/edit-approve', asyncHandler(editApprove));
router.post('/:id/reject', asyncHandler(reject));

export default router;
