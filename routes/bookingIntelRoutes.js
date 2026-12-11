// Booking intelligence (2026-12-02): capacity grid, date levels, dead slots, the open-dates worklist, waitlist, settings, auspicious days.
import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import * as C from '../controllers/bookingIntelController.js';

const router = express.Router();
router.use(protect);

router.get('/grid', C.getGrid);
router.get('/works', C.getWorks);
router.post('/day-status', C.postDayStatus);
router.get('/dead-slots', C.getDeadSlots);
router.post('/dead-slots/bulk', C.postDeadSlotsBulk);
router.post('/dead-slots/:id/action', C.postDeadSlotAction);
router.get('/today', C.getToday);
router.get('/results', C.getResults);
router.get('/health', C.getHealth);
router.post('/sweep', C.postSweep);
router.get('/open-date-leads', C.getOpenDateLeads);
router.post('/leads/:id/offered', C.postLeadOffered);
router.post('/leads/:id/waitlist', C.postLeadWaitlist);
router.get('/shadow', C.getShadow);
router.route('/settings').get(C.getSettings).put(C.putSettings);
router.route('/auspicious').get(C.getAuspicious).post(C.postAuspicious);
router.delete('/auspicious/:day', C.deleteAuspicious);

export default router;
