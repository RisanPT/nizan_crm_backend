// Handovers: a lead the AI passed to a person (mounted at /api/agent-handovers). Roles: admin, manager, sales manager, regional manager, sales,
// sales executive; the marketing roles get 403 (customer data). Assigning is for the managers. Nothing here sends anything to a customer.
//   GET  /?status=&reason=&market=&assignedTo=&limit=&before=   { items, counts: { byStatus, byReason } }
//   GET  /:id
//   POST /:id/assign        { userId, note? }   (managers)
//   POST /:id/take-over     { note? }
//   POST /:id/return-to-ai  { note }            (the assignee, or a manager)
//   POST /:id/resolve       { note, outcome? }  (the assignee, or a manager)
import express from 'express';
import asyncHandler from 'express-async-handler';
import { protect } from '../middleware/authMiddleware.js';
import { staffRoles } from '../middleware/botAuthMiddleware.js';
import { assign, getHandovers, getOneHandover, resolve, returnToAiAction, takeOver } from '../controllers/agentHandoverController.js';
import { HANDOVER_ROLES, MANAGER_ROLES } from '../utils/agentAccess.js';

const router = express.Router();

router.use(protect, staffRoles(HANDOVER_ROLES));
router.get('/', asyncHandler(getHandovers));
router.get('/:id', asyncHandler(getOneHandover));
router.post('/:id/assign', staffRoles(MANAGER_ROLES), asyncHandler(assign));
router.post('/:id/take-over', asyncHandler(takeOver));
router.post('/:id/return-to-ai', asyncHandler(returnToAiAction));
router.post('/:id/resolve', asyncHandler(resolve));

export default router;
