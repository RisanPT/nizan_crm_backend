import express from 'express';
import {
  getOnboardings,
  createOnboarding,
  updateOnboarding,
  deleteOnboarding,
  getOnboardingTemplates,
  saveOnboardingTemplate,
  deleteOnboardingTemplate,
} from '../controllers/onboardingController.js';
import { protect, attachRolePermissions } from '../middleware/authMiddleware.js';

const router = express.Router();

router.use(protect, attachRolePermissions);

router.route('/').get(getOnboardings).post(createOnboarding);
// HR-editable templates (2026-12-02) — before '/:id' so "templates" isn't read as an id.
router.route('/templates').get(getOnboardingTemplates).put(saveOnboardingTemplate);
router.route('/templates/:id').delete(deleteOnboardingTemplate);
router.route('/:id').put(updateOnboarding).delete(deleteOnboarding);

export default router;
