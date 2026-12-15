import express from 'express';
import { getCeoInbox, getCeoSignals, getCeoSales, getCeoSalesReports, getCeoSalesOptions, getCeoSalesSummary } from '../controllers/ceoController.js';
import {
  getDecisions,
  createDecision,
  updateDecision,
  deleteDecision,
} from '../controllers/ceoDecisionController.js';
import { protect } from '../middleware/authMiddleware.js';

const router = express.Router();

router.use(protect);
router.get('/inbox', getCeoInbox);
router.get('/signals', getCeoSignals);
// the CEO's sales dashboard (read-only)
router.get('/sales', getCeoSales);
router.get('/sales/summary', getCeoSalesSummary);
router.get('/sales/reports', getCeoSalesReports);
router.get('/sales/options', getCeoSalesOptions);

// CEO decisions endpoints mirror
router.route('/decisions')
  .get(getDecisions)
  .post(createDecision);

router.route('/decisions/:id')
  .put(updateDecision)
  .patch(updateDecision)
  .delete(deleteDecision);

export default router;
