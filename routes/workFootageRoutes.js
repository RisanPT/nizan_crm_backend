import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { attachMarketingAccess } from '../controllers/marketingEodController.js';
import { addFootageLink, checkUpload, getBookingFootage, getInbox, removeFootageLink, setFootageStatus, uploadPage } from '../controllers/workFootageController.js';
import {
  addEditVersion, getDayEdits, getEdit, getEditRaw, getEditSetup, listEdits, reviewEdit, splitDay, startEdit, updateEdit,
} from '../controllers/workEditController.js';
import { startWorkEditUpload } from '../controllers/portfolioUploadController.js';

// /api/work-footage — footage from works: the artists of a booking hand in its Dropbox link (or upload through the work's Dropbox upload
// page); Marketing sees it all in Creative Portfolio → Footage. Each handler checks who may (the booking's artists, or Marketing).
const router = express.Router();
router.use(protect);
router.use(attachMarketingAccess);

router.get('/inbox', getInbox);
// the edit jobs of a work day (controllers/workEditController.js): the Marketing head splits the raw footage among the editors, each
// editor sends the edited file (a link, or uploaded in pieces — PUT/POST /api/artist-portfolio/uploads/:id), the head approves it into
// the artists' portfolios or sends it back. Before '/:id' so 'edits' is never read as a footage id.
router.get('/edits/setup', getEditSetup);
router.get('/edits', listEdits);
router.get('/edits/:editId', getEdit);
router.put('/edits/:editId', updateEdit);
router.post('/edits/:editId/start', startEdit);
router.get('/edits/:editId/raw', getEditRaw);
router.post('/edits/:editId/version', addEditVersion);
router.post('/edits/:editId/upload', startWorkEditUpload);
router.put('/edits/:editId/review', reviewEdit);
router.get('/:id/edits', getDayEdits);
router.post('/:id/edits', splitDay);
router.get('/booking/:bookingId', getBookingFootage);
router.post('/booking/:bookingId/links', addFootageLink);
router.delete('/booking/:bookingId/links/:linkId', removeFootageLink);
router.post('/booking/:bookingId/upload-page', uploadPage);
router.post('/booking/:bookingId/check', checkUpload);
router.patch('/:id', setFootageStatus);

export default router;
