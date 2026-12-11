// The reason a lead did not book (mounted at /api/agent-leads).
//   PUT /:id/not-booked-reason          { code, text? }   (handover staff)
//   GET /not-booked-reasons?market=&from=&to=             (managers) { items: [{ code, count }] }
import express from 'express';
import asyncHandler from 'express-async-handler';
import { protect } from '../middleware/authMiddleware.js';
import { staffRoles } from '../middleware/botAuthMiddleware.js';
import { getReasonReport, putNotBookedReason } from '../controllers/agentLeadController.js';
import { HANDOVER_ROLES, MANAGER_ROLES } from '../utils/agentAccess.js';

const router = express.Router();

router.use(protect);
router.get('/not-booked-reasons', staffRoles(MANAGER_ROLES), asyncHandler(getReasonReport));
router.put('/:id/not-booked-reason', staffRoles(HANDOVER_ROLES), asyncHandler(putNotBookedReason));

export default router;
