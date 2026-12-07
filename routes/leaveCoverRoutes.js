import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { getCandidates, getCases, getMine, getSummary, postAssign, postClose } from '../controllers/leaveCoverController.js';

// /api/leave-cover — works that need another artist because hers is on leave (controllers/leaveCoverController.js). Who may do what is
// checked inside (utils/allocationAccess.js): the Artist Head, CRM and managers see and assign; leadership reads; an artist reads her own.
const router = express.Router();
router.use(protect);
router.get('/mine', getMine);
router.get('/summary', getSummary);
router.get('/', getCases);
router.get('/:id/candidates', getCandidates);
router.post('/:id/assign', postAssign);
router.post('/:id/close', postClose);

export default router;
