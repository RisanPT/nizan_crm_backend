import express from 'express';
import {
  getCourses,
  createCourse,
  updateCourse,
  deleteCourse,
  getMyEnrollments,
  getEnrollments,
  enroll,
  updateEnrollment,
  deleteEnrollment,
  getOrientationPlans,
  createOrientationPlan,
  updateOrientationPlan,
  deleteOrientationPlan,
  uploadOrientationDocument,
  removeOrientationDocument,
  openOrientationDocument,
  parseOrientationDocument,
  getActiveOrientations,
  assignOrientation,
  updateOrientationProgress,
} from '../controllers/lmsController.js';
import { protect, attachRolePermissions } from '../middleware/authMiddleware.js';
import { lmsImageUpload, lmsPresentationUpload } from '../middleware/lmsUpload.js';
import {
  getModuleVideo,
  uploadCourseCover,
  uploadCoursePresentation,
  removeCoursePresentation,
  openCoursePresentation,
  getTrainings,
  createTrainings,
  advanceTraining,
  resendWhatsApp,
  resendTrainerWhatsAppRoute,
  reopenTraining,
  addTrainingPhoto,
  removeTrainingPhoto,
  deleteTraining,
  getPaths,
  createPath,
  updatePath,
  deletePath,
  assignPath,
} from '../controllers/trainingController.js';
import { orientationDocUpload } from '../middleware/orientationDocUpload.js';
import { getArtistTraining, getArtistTrainingPerson } from '../controllers/artistTrainingController.js';
import { getMyTraining } from '../controllers/myTrainingController.js';
import { portfolioLinkGuard } from '../middleware/portfolioLinkGuard.js';

const router = express.Router();

router.use(protect, attachRolePermissions);

router.route('/courses').get(getCourses).post(createCourse);
router.route('/courses/:id').put(updateCourse).delete(deleteCourse);
// Training & LMS (2026-12-04)
router.post('/courses/:id/cover', lmsImageUpload, uploadCourseCover);
router.get('/courses/:id/modules/:index/video', getModuleVideo);
router.route('/courses/:id/presentation')
  .get(openCoursePresentation)
  .post(lmsPresentationUpload, uploadCoursePresentation)
  .delete(removeCoursePresentation);
// My Training (2026-12-08): the signed-in employee's own trainings (and the ones they give)
router.get('/training/mine', portfolioLinkGuard, getMyTraining); // her rejected work: without its Dropbox link
router.route('/training').get(getTrainings).post(createTrainings);
router.delete('/training/:id', deleteTraining);
router.post('/training/:id/advance', advanceTraining); // { from }: the step the caller saw — 409 when it moved on (2026-12-17)
router.post('/training/:id/whatsapp', resendWhatsApp);
router.post('/training/:id/whatsapp-trainer', resendTrainerWhatsAppRoute);
router.post('/training/:id/reopen', reopenTraining);
router.route('/training/:id/photos').post(lmsImageUpload, addTrainingPhoto).delete(removeTrainingPhoto);
router.route('/paths').get(getPaths).post(createPath);
router.route('/paths/:id').put(updatePath).delete(deletePath);
router.post('/paths/:id/assign', assignPath);
// Artist Training (2026-12-08): the photos / videos rejected for training, the artists and assistants on them, their training
router.get('/artist-training', portfolioLinkGuard, getArtistTraining);
router.get('/artist-training/person/:employeeId', portfolioLinkGuard, getArtistTrainingPerson);

router.get('/enrollments/mine', getMyEnrollments);
router.get('/enrollments', getEnrollments);
router.post('/enroll', enroll);
router.route('/enrollments/:id').put(updateEnrollment).delete(deleteEnrollment);

// ── Orientation Plans (1-Week Doc & Syllabus) & Active Tracking
router.route('/orientations/plans').get(getOrientationPlans).post(createOrientationPlan);
router.route('/orientations/plans/:id').put(updateOrientationPlan).delete(deleteOrientationPlan);
// The department's orientation PDF (2026-12-02): HR uploads / replaces / removes, everyone opens.
// Auto-fill a plan from its PDF (2026-12-03): returns the content, saves nothing.
router.post('/orientations/parse-pdf', orientationDocUpload, parseOrientationDocument);
router.route('/orientations/plans/:id/document')
  .get(openOrientationDocument)
  .post(orientationDocUpload, uploadOrientationDocument)
  .delete(removeOrientationDocument);
router.route('/orientations/active').get(getActiveOrientations);
router.route('/orientations/assign').post(assignOrientation);
router.route('/orientations/active/:id').put(updateOrientationProgress);

export default router;
