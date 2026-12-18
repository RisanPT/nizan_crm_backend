import express from 'express';
import {
  getSalesDashboard,
  getMarketingDashboard,
  getFinanceDashboard,
} from '../controllers/dashboardController.js';
import { getSalesOverview, getSalesOverviewBookings } from '../controllers/salesOverviewController.js';
import { protect } from '../middleware/authMiddleware.js';

const router = express.Router();

router.use(protect);

router.get('/sales', getSalesDashboard);
// Sales Dashboard screen (redesigned) — every figure computed server-side.
router.get('/sales-overview', getSalesOverview);
// …and the bookings behind its Bookings figure (which count, which are left out and why).
router.get('/sales-overview/bookings', getSalesOverviewBookings);
router.get('/marketing', getMarketingDashboard);
router.get('/finance', getFinanceDashboard);

export default router;
