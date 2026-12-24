// The AI bot's quotes, for staff (mounted at /api/agent-quotes). Same roles as the handovers; the marketing roles get 403 (customer data).
//   GET  /?status=&market=&leadId=&limit=&before=   { items, counts } (status is the effective one: a live quote past validUntil is expired)
//   GET  /packages                                  the CRM packages, and whether the admin has listed each for the AI (quotePackageIds)
//   POST /:id/expire                                { reason? } ends a live quote now
// A quote holds no date and nothing here sends anything to a customer. Expiry is computed on read: there is no scheduler.
import express from 'express';
import asyncHandler from 'express-async-handler';
import { protect } from '../middleware/authMiddleware.js';
import { staffRoles } from '../middleware/botAuthMiddleware.js';
import { expire, getQuotablePackages, getQuotes } from '../controllers/agentQuoteController.js';
import { HANDOVER_ROLES } from '../utils/agentAccess.js';

const router = express.Router();

router.use(protect, staffRoles(HANDOVER_ROLES));
router.get('/', asyncHandler(getQuotes));
router.get('/packages', asyncHandler(getQuotablePackages));
router.post('/:id/expire', asyncHandler(expire));

export default router;
