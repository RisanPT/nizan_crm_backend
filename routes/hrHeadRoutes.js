import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { getHrHeadSummary, getHrHeadToday } from '../controllers/hrHeadController.js';

// /api/hr-head — the HR Head dashboard (who may: controllers/hrHeadController.js).
const router = express.Router();
router.use(protect);
router.get('/summary', getHrHeadSummary);
router.get('/today', getHrHeadToday); // today's check-ins and leave (waits on Timebox, so apart from the rest)

export default router;
