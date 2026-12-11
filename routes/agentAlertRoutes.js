// The alerts the AI agents raise, for staff (mounted at /api/agent-alerts). Roles: admin, manager, sales manager, regional manager, or a holder
// of an alert duty (payment_alert_owner, payment_alert_backup, refund_approver).
//   GET  /?status=&kind=&limit=   { items, counts: { open, acknowledged, resolved } }
//   GET  /:id                     one alert with its timeline
//   POST /:id/acknowledge         { note? }
//   POST /:id/resolve             { note, resolution }; the note is required.
// Resolving only records the note and the resolution. It never moves money and never touches a booking; a refund is only requested.
// Every action is written to the audit log.
import express from 'express';
import asyncHandler from 'express-async-handler';
import { protect } from '../middleware/authMiddleware.js';
import { alertAccess } from '../middleware/agentAlertAccess.js';
import { acknowledge, approveRefund, getAlerts, getOneAlert, rejectRefund, resolve } from '../controllers/agentAlertController.js';

const router = express.Router();

router.use(protect, asyncHandler(alertAccess));
router.get('/', asyncHandler(getAlerts));
router.get('/:id', asyncHandler(getOneAlert));
router.post('/:id/acknowledge', asyncHandler(acknowledge));
router.post('/:id/resolve', asyncHandler(resolve));
// A refund is only REQUESTED by resolving with refund_requested; a refund approver (duty), manager or admin decides it. No money moves.
router.post('/:id/refund/approve', asyncHandler(approveRefund));
router.post('/:id/refund/reject', asyncHandler(rejectRefund));

export default router;
