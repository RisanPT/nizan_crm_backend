// The AI calling agent's calls, for staff (mounted at /api/agent-calls). Same roles as the handovers; the marketing roles get 403 (customer
// data). Leadership reads only (utils/ceoAccess.js). The CRM places no call and keeps no audio or transcript.
//   GET  /?market=&status=&outcome=&direction=&from=&to=&leadId=&limit=&before=   { items, counts: { byStatus, byOutcome } }
//   GET  /leads/:id                                   the lead's calls, do-not-call state and attempts
//   POST /leads/:id/do-not-call                       { value, reason } on: any of these roles; off: admin or manager only
//   GET  /:id                                         { call, contactPref, attempts }
import express from 'express';
import asyncHandler from 'express-async-handler';
import { protect } from '../middleware/authMiddleware.js';
import { staffRoles } from '../middleware/botAuthMiddleware.js';
import { getCalls, getLeadCallsStaff, getOneCall, postStaffDoNotCall } from '../controllers/agentCallController.js';
import { HANDOVER_ROLES } from '../utils/agentAccess.js';

const router = express.Router();

router.use(protect, staffRoles(HANDOVER_ROLES));
router.get('/', asyncHandler(getCalls));
router.get('/leads/:id', asyncHandler(getLeadCallsStaff));
router.post('/leads/:id/do-not-call', asyncHandler(postStaffDoNotCall));
router.get('/:id', asyncHandler(getOneCall));

export default router;
