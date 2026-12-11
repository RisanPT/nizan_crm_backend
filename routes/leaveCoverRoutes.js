import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { getCandidates, getCases, getFleet, getMine, getReport, getSummary, postAssign, postClientTold, postClose, postFleetChecked } from '../controllers/leaveCoverController.js';

// /api/leave-cover — works that need another artist because hers is on leave (controllers/leaveCoverController.js). Who may do what is
// checked inside (utils/allocationAccess.js): the Artist Head, CRM and managers see and assign; leadership reads; an artist reads her own.
const router = express.Router();
router.use(protect);
router.get('/mine', getMine);
router.get('/summary', getSummary);
router.get('/fleet', getFleet);
router.get('/report', getReport);
router.get('/', getCases);
router.get('/:id/candidates', getCandidates);
router.post('/:id/assign', postAssign);
router.post('/:id/close', postClose);
router.post('/:id/client-told', postClientTold);
router.post('/:id/fleet-checked', postFleetChecked);

export default router;
