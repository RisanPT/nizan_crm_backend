import express from 'express';
import {
  getExpenses,
  createExpense,
  verifyExpense,
  deleteExpense,
  updateExpense,
  getFoodCheck,
  getCameramen,
} from '../controllers/expenseController.js';
import { getMealPreview, getArtistDay, getWorkCosts } from '../controllers/workCostController.js';
import { protect, attachRolePermissions } from '../middleware/authMiddleware.js';

const router = express.Router();

router.use(protect);
// the role's granted screens: who may read artist expenses goes by them (utils/expenseRules.js expenseReadScope)
router.use(attachRolePermissions);

router.route('/').get(getExpenses).post(createExpense);
// Food by the time of the meal, put under the work it was eaten for (before '/:id').
router.get('/meal-preview', getMealPreview); //  the artist's preview while adding a meal
router.get('/artist-day', getArtistDay); //      one artist's day as a timeline
router.get('/work-costs', getWorkCosts); //      Accounts: what each work cost
router.get('/food-check', getFoodCheck); //      Accounts: the food limit checks (Food tab)
router.get('/cameramen', getCameramen); //       who a food bill can name as "Cameraman with the team"
router.route('/:id').put(updateExpense).delete(deleteExpense);
router.route('/:id/verify').put(verifyExpense);

export default router;
