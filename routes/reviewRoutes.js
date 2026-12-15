import express from 'express';
import {
  getReviewForm,
  submitReview,
  getReviews,
  getReviewAnalytics,
  getArtistReviewPerformance,
  getReviewById,
  updateReview,
  createReviewForBooking,
  trackReview,
  resendReview,
} from '../controllers/reviewController.js';
import { protect, attachRolePermissions } from '../middleware/authMiddleware.js';

const router = express.Router();

// Public — the client opens and submits the form (no login).
router.get('/form/:token', getReviewForm);
router.post('/submit/:token', submitReview);
router.post('/track/:token', trackReview); // form opened / question answered

// Staff — everything below requires auth.
router.use(protect);
// who may read is decided per handler (utils/reviewAccess.js) — a role granted the Sales screens counts, so the permissions are needed
router.use(attachRolePermissions);
router.get('/', getReviews);
// '/analytics' must precede '/:id' so it isn't captured as an id.
router.get('/analytics', getReviewAnalytics);
router.get('/artist/:employeeId', getArtistReviewPerformance);
router.post('/for-booking/:bookingId', createReviewForBooking);
router.post('/:id/resend', resendReview); // Not submitted → Resend through TeamN Chat
router.get('/:id', getReviewById);
router.put('/:id', updateReview);

export default router;
