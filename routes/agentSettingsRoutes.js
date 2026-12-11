import express from 'express';
import { admin, protect } from '../middleware/authMiddleware.js';
import { getHistory, getSettings, resumeAgents, stopAgents, updateSettings } from '../controllers/agentSettingsController.js';

const router = express.Router();

router.use(protect);

// Read (any signed-in staff).
router.get('/', getSettings);
router.get('/history', getHistory);

// Change, stop and resume (admin only; every change needs a written reason and is kept in the history).
router.put('/', admin, updateSettings);
router.post('/stop', admin, stopAgents);
router.post('/resume', admin, resumeAgents);

export default router;
