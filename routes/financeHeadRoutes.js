import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { getFinanceHeadActivity, getFinanceHeadDepartments, getFinanceHeadSummary } from '../controllers/financeHeadController.js';

// /api/finance-head — the Finance Head dashboard (who may: controllers/financeHeadController.js).
const router = express.Router();
router.use(protect);
router.get('/summary', getFinanceHeadSummary);
router.get('/activity', getFinanceHeadActivity);
router.get('/departments', getFinanceHeadDepartments);

export default router;
