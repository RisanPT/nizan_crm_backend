// The marketing console for staff (mounted at /api/agent-marketing). Drafts only: nothing here calls Meta, publishes or spends.
// Read: admin, the marketing roles and the managers (manager, sales_manager, regional_manager). Write: admin and the marketing roles only.
// Any other role: 403. Leadership reads only (utils/ceoAccess.js).
//   GET  /briefs?status=&market=&limit=&before=   { items, counts }
//   POST /briefs                                  create a brief (write)
//   GET  /briefs/:id                              the brief
//   GET  /briefs/:id/drafts                       { brief, items }
//   POST /briefs/:id/redraft  { note? }           back to the bot (write)
//   POST /briefs/:id/close    { reason? }         (write)
//   POST /drafts/:id/approve | reject | request-changes   { comment } (write; status only)
//   GET  /demand-map?market=&months=12 | /lead-times?market= | /sources?market=&from=&to=   counts only (read)
import express from 'express';
import asyncHandler from 'express-async-handler';
import { protect } from '../middleware/authMiddleware.js';
import { staffRoles } from '../middleware/botAuthMiddleware.js';
import {
  close,
  decide,
  getBriefDrafts,
  getBriefs,
  getDemandMap,
  getLeadTimes,
  getOneBrief,
  getSources,
  postBrief,
  redraft,
} from '../controllers/agentMarketingController.js';
import { MARKETING_READ_ROLES, MARKETING_WRITE_ROLES } from '../utils/agentMarketing.js';

const router = express.Router();
const write = staffRoles(MARKETING_WRITE_ROLES);

router.use(protect, staffRoles(MARKETING_READ_ROLES));
router.get('/briefs', asyncHandler(getBriefs));
router.post('/briefs', write, asyncHandler(postBrief));
router.get('/briefs/:id', asyncHandler(getOneBrief));
router.get('/briefs/:id/drafts', asyncHandler(getBriefDrafts));
router.post('/briefs/:id/redraft', write, asyncHandler(redraft));
router.post('/briefs/:id/close', write, asyncHandler(close));
router.post('/drafts/:id/approve', write, asyncHandler(decide('approve')));
router.post('/drafts/:id/reject', write, asyncHandler(decide('reject')));
router.post('/drafts/:id/request-changes', write, asyncHandler(decide('request-changes')));
router.get('/demand-map', asyncHandler(getDemandMap));
router.get('/lead-times', asyncHandler(getLeadTimes));
router.get('/sources', asyncHandler(getSources));

export default router;
