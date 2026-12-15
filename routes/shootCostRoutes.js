import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { decideShootCost, listPendingShootCosts } from '../controllers/shootCostController.js';

// /api/shoot-costs — Finance → Project budgets → Marketing shoots: the shoot costs waiting for the Finance Head, and the decision.
// Who may do what is checked in the controller (Finance and leadership see; the Finance Head decides — never a cost they sent).
const router = express.Router();
router.use(protect);
router.get('/pending', listPendingShootCosts);
router.post('/:id/decision', decideShootCost);

export default router;
