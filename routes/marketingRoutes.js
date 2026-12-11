import express from 'express';
import {
  getCompetitors,
  createCompetitor,
  updateCompetitor,
  deleteCompetitor,
  upsertSnapshot,
  getSnapshots,
  importCompetitors,
  getRankings,
  getScoringConfig,
  updateScoringConfig,
  getScoreTrend,
} from '../controllers/marketingController.js';
import {
  getMarketingInsights,
  getReEngagement,
  getBookingCalendar,
} from '../controllers/marketingInsightsController.js';
import {
  getCampaigns,
  getCampaignOptions,
  createCampaign,
  updateCampaign,
  deleteCampaign,
} from '../controllers/campaignController.js';
import { getClients } from '../controllers/marketingClientsController.js';
import { protect } from '../middleware/authMiddleware.js';

const router = express.Router();

router.use(protect);

// Marketing Intelligence — customer NPS/CSAT, utilization, FY slot utilization,
// segment breakdowns, and the re-engagement worklist.
router.get('/insights', getMarketingInsights);
router.get('/re-engagement', getReEngagement);
router.get('/calendar', getBookingCalendar);

// Clients — every live booking of the period with its review form answers; contact masked unless she agreed (utils/marketingClients.js).
router.get('/clients', getClients);

// Campaigns — ad spend + production cost + ROI.
router.route('/campaigns').get(getCampaigns).post(createCampaign);
// Names only, for the lead form picker — open to every logged-in user.
router.get('/campaigns/options', getCampaignOptions);
router.route('/campaigns/:id').put(updateCampaign).delete(deleteCampaign);

router.route('/competitors').get(getCompetitors).post(createCompetitor);
router.post('/competitors/import', importCompetitors);
router.route('/competitors/:id').put(updateCompetitor).delete(deleteCompetitor);
router.post('/competitors/:id/snapshot', upsertSnapshot);

router.get('/snapshots', getSnapshots);
router.get('/rankings', getRankings);
router.get('/competitors/:id/trend', getScoreTrend);
router.route('/scoring-config').get(getScoringConfig).put(updateScoringConfig);

export default router;
