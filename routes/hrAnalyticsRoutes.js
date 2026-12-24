import express from 'express';
import { getSummary, getMetrics, getSnapshots, saveSnapshot } from '../controllers/hrAnalyticsController.js';
import { protect, attachRolePermissions } from '../middleware/authMiddleware.js';

const router = express.Router();

router.use(protect, attachRolePermissions);

router.get('/summary', getSummary);
router.get('/metrics', getMetrics);
router.route('/metrics/snapshots').get(getSnapshots).post(saveSnapshot);

export default router;
