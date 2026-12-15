import express from 'express';
import {
  deleteZone,
  getZoneById,
  getZones,
  saveZone,
} from '../controllers/zoneController.js';
import { protect } from '../middleware/authMiddleware.js';
import { geoEditor, geoDeleteGuard } from '../middleware/geoEditor.js';

const router = express.Router();

router.get('/', getZones);
router.get('/:id', getZoneById);

router.use(protect);
router.post('/', geoEditor, saveZone);
router.put('/:id', geoEditor, saveZone);
router.delete('/:id', geoEditor, geoDeleteGuard('zone'), deleteZone);

export default router;
