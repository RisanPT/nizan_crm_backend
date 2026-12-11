import express from 'express';
import {
  deleteDistrict,
  getDistrictById,
  getDistricts,
  saveDistrict,
} from '../controllers/districtController.js';
import { protect } from '../middleware/authMiddleware.js';
import { geoEditor, geoDeleteGuard } from '../middleware/geoEditor.js';

const router = express.Router();

router.get('/', getDistricts);
router.get('/:id', getDistrictById);

router.use(protect);
router.post('/', geoEditor, saveDistrict);
router.put('/:id', geoEditor, saveDistrict);
router.delete('/:id', geoEditor, geoDeleteGuard('district'), deleteDistrict);

export default router;
