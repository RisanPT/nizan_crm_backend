import express from 'express';
import {
  deleteState,
  getStateById,
  getStates,
  saveState,
} from '../controllers/stateController.js';
import { protect } from '../middleware/authMiddleware.js';
import { geoEditor, geoDeleteGuard } from '../middleware/geoEditor.js';

const router = express.Router();

router.get('/', getStates);
router.get('/:id', getStateById);

router.use(protect);
router.post('/', geoEditor, saveState);
router.put('/:id', geoEditor, saveState);
router.delete('/:id', geoEditor, geoDeleteGuard('state'), deleteState);

export default router;
