import express from 'express';
import { finalsPage, releasePage, releaseSign, watchAnswer, watchPage } from '../controllers/talentPublicController.js';

// The public talent pages (no login; private token links) — controllers/talentPublicController.js
const router = express.Router();
router.use(express.json({ limit: '20kb' }));
router.get('/release/:token', releasePage);
router.post('/release/:token', releaseSign);
router.get('/watch/:token', watchPage);
router.post('/watch/:token', watchAnswer);
router.get('/finals/:token', finalsPage);
export default router;
