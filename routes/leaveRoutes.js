import express from 'express';
import { protect, attachRolePermissions } from '../middleware/authMiddleware.js';
import {
  getLeaveTypes,
  createLeaveType,
  updateLeaveType,
  deleteLeaveType,
  seedLeaveTypes,
  getLeaveMasterAccess,
  applyLeave,
  getMyLeave,
  getLeaveRequests,
  cancelLeave,
  getBalances,
  getHolidays,
  createHoliday,
  deleteHoliday,
  getCompOffs,
  createCompOff,
  getLeavePayrollFeed,
  handleExternalLeaveRequest,
  handleExternalLeaveCancel,
  getExternalHolidays,
  decideLeaveDirectly,
  retryLeaveCallback,
  previewEmergencyLeave,
  raiseEmergencyLeave,
} from '../controllers/leaveController.js';
import { listPayReviews, payOptions, reviewPay } from '../controllers/leavePayReviewController.js';

const router = express.Router();

// ── External Webhook Endpoints (Timebox / External App) ──────────────────────
// Authenticated via Bearer token or X-API-Key (does not require CRM user JWT)
router.post('/external-request', handleExternalLeaveRequest);
router.post('/webhook', handleExternalLeaveRequest); // convenience alias
router.post('/external-cancel', handleExternalLeaveCancel); // employee cancels in Timebox
router.get('/external-holidays', getExternalHolidays); // Timebox syncs holidays daily

// ── Authenticated CRM Routes ────────────────────────────────────────────────
// attachRolePermissions so canManageLeave() can honour the `leave`/`staff`
// features an admin granted a custom role (not just hard-coded role keys).
router.use(protect, attachRolePermissions);

// Emergency leave: an artist who can't come today / tomorrow — approved at once, her works open cover cases
router.post('/emergency/preview', previewEmergencyLeave);
router.post('/emergency', raiseEmergencyLeave);
// HR's pay review of an emergency leave (from her balance / loss of pay — a short balance splits it)
router.get('/pay-reviews', listPayReviews);
router.get('/:id/pay-options', payOptions);
router.post('/:id/pay-review', reviewPay);

// External callback retry & direct decision
router.post('/:id/decide', decideLeaveDirectly);
router.post('/:id/retry-callback', retryLeaveCallback);

// Leave types
router.get('/types', getLeaveTypes);
router.get('/types/access', getLeaveMasterAccess);
router.post('/types', createLeaveType);
router.post('/types/seed', seedLeaveTypes);
router.put('/types/:id', updateLeaveType);
router.delete('/types/:id', deleteLeaveType);

// Requests
router.get('/mine', getMyLeave);
router.get('/requests', getLeaveRequests);
router.post('/apply', applyLeave);
router.post('/:id/cancel', cancelLeave);

// Balances
router.get('/balances', getBalances);

// Holidays
router.get('/holidays', getHolidays);
router.post('/holidays', createHoliday);
router.delete('/holidays/:id', deleteHoliday);

// Compensatory off
router.get('/comp-offs', getCompOffs);
router.post('/comp-offs', createCompOff);

// Payroll feed
router.get('/payroll-feed', getLeavePayrollFeed);

export default router;
