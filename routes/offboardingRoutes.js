import express from 'express';
import {
  getOffboardings,
  createOffboarding,
  updateOffboarding,
  deleteOffboarding,
  getSettlement,
  createSettlementSlip,
  markExitDocument,
  getClearanceTemplates,
  saveClearanceTemplate,
  deleteClearanceTemplate,
} from '../controllers/offboardingController.js';
import { protect, attachRolePermissions } from '../middleware/authMiddleware.js';

const router = express.Router();

router.use(protect, attachRolePermissions);

router.route('/').get(getOffboardings).post(createOffboarding);
// Exit checklist templates (2026-12-03) — before '/:id'.
router.route('/templates').get(getClearanceTemplates).put(saveClearanceTemplate);
router.delete('/templates/:id', deleteClearanceTemplate);
router.post('/:id/documents/:key', markExitDocument);
router.get('/:id/settlement', getSettlement);
router.post('/:id/settlement/slip', createSettlementSlip);
router.route('/:id').put(updateOffboarding).delete(deleteOffboarding);

export default router;
