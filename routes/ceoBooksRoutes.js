import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { getCeoBooks, getCeoBooksSettings, updateCeoBooksSettings } from '../controllers/ceoBooksController.js';

// /api/ceo-books — the CEO dashboard and its setup (who may: controllers/ceoBooksController.js).
const router = express.Router();
router.use(protect);
router.get('/', getCeoBooks);
router.get('/settings', getCeoBooksSettings);
router.put('/settings', updateCeoBooksSettings);

export default router;
