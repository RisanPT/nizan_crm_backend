import express from 'express';
import {
  getDay,
  startTrip,
  sendArrivalWhatsApp,
  verifyArrival,
  bypass,
  completeWork,
  sendReviewWhatsApp,
  closeWork,
  getInstantReviewPage,
  submitInstantReview,
  getWorkTimeReport,
} from '../controllers/workVisitController.js';
import { protect } from '../middleware/authMiddleware.js';

// The day-of work flow (controllers/workVisitController.js).
const router = express.Router();

// Public — the client's instant review page (no login; the 48-character token is the key).
router.get('/review/:token', getInstantReviewPage);
router.post('/review/:token', submitInstantReview);

// Staff — the lead artist (or admin / manager / artist head acting for her).
router.use(protect);
router.get('/report', getWorkTimeReport); // the work-time report (an artist: her own; admin / manager / Artist Head: everyone)
router.get('/booking/:bookingId', getDay);
router.post('/start', startTrip);
router.post('/:id/arrival-whatsapp', sendArrivalWhatsApp);
router.post('/:id/arrival', verifyArrival);
router.post('/:id/bypass', bypass);
router.post('/:id/complete', completeWork);
router.post('/:id/review-whatsapp', sendReviewWhatsApp);
router.post('/:id/close', closeWork);

export default router;
