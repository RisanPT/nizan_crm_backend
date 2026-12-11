import express from 'express';
import {
  deletePincode,
  getPincodeById,
  getPincodes,
  lookupPincode,
  savePincode,
} from '../controllers/pincodeController.js';
import { protect } from '../middleware/authMiddleware.js';
import { geoEditor } from '../middleware/geoEditor.js';

const router = express.Router();

router.get('/', getPincodes);
// One pincode → its place, for the pincode field on forms (before '/:id').
router.get('/lookup/:code', protect, lookupPincode);
router.get('/:id', getPincodeById);

router.use(protect);
router.post('/', geoEditor, savePincode);
router.put('/:id', geoEditor, savePincode);
router.delete('/:id', geoEditor, deletePincode);

export default router;
