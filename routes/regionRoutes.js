import express from 'express';
import {
  deleteRegion,
  getRegionById,
  getRegions,
  saveRegion,
} from '../controllers/regionController.js';
import { protect } from '../middleware/authMiddleware.js';
import { geoEditor, geoDeleteGuard } from '../middleware/geoEditor.js';

const router = express.Router();

router.get('/', getRegions);
router.get('/:id', getRegionById);

router.use(protect);
router.post('/', geoEditor, saveRegion);
router.put('/:id', geoEditor, saveRegion);
router.delete('/:id', geoEditor, geoDeleteGuard('region'), deleteRegion);

export default router;
