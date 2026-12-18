import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { portfolioLinkGuard } from '../middleware/portfolioLinkGuard.js';
import {
  addPanelPeople, excludePerson, getMine, getMineCount, getPanel, getPanelPeople, getResults, getTaskMedia, includePerson, pausePerson,
  putPanelSettings, putReview, removePanelPerson, sendReels, unpausePerson,
} from '../controllers/reelReviewController.js';

// /api/reel-reviews — the reel review panel (controllers/reelReviewController.js). Every handler checks who may.
const router = express.Router();
router.use(protect, portfolioLinkGuard);

router.get('/mine', getMine);
router.get('/mine/count', getMineCount);
router.get('/tasks/:id/media', getTaskMedia); // the reviewer's own reel, to play — blind (2026-12-17)
router.put('/tasks/:id', putReview);
router.get('/panel', getPanel);
router.get('/panel/people', getPanelPeople);
router.put('/panel/settings', putPanelSettings);
router.post('/panel/people', addPanelPeople);
router.delete('/panel/people/:userId', removePanelPerson);
router.post('/panel/exclude', excludePerson);
router.delete('/panel/exclude/:userId', includePerson);
router.post('/panel/pause', pausePerson);
router.delete('/panel/pause/:userId', unpausePerson);
router.post('/send', sendReels);
router.get('/results', getResults);

export default router;
