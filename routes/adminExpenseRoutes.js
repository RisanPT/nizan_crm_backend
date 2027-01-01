import express from 'express';
import {
  getAdminExpenses,
  getAdminExpenseStats,
  getExpenseHeads,
  createExpenseHead,
  updateExpenseHead,
  deleteExpenseHead,
  getAdminExpenseById,
  createAdminExpense,
  updateAdminExpense,
  verifyAdminExpense,
  deleteAdminExpense,
} from '../controllers/adminExpenseController.js';
import {
  getFixedExpenses,
  createFixedExpense,
  updateFixedExpense,
  deleteFixedExpense,
  setFixedMonth,
  getBillChoices,
  pickBill,
  unpickBill,
} from '../controllers/fixedExpenseController.js';
import { protect } from '../middleware/authMiddleware.js';

const router = express.Router();

router.use(protect);

router.route('/stats').get(getAdminExpenseStats);
router.route('/heads').get(getExpenseHeads).post(createExpenseHead);
router.route('/heads/:id').put(updateExpenseHead).delete(deleteExpenseHead);
// Fixed expenses: the costs that come back every month and their forecast (before '/:id')
router.route('/fixed').get(getFixedExpenses).post(createFixedExpense);
router.route('/fixed/:id').put(updateFixedExpense).delete(deleteFixedExpense);
router.route('/fixed/:id/month').put(setFixedMonth);
router.route('/fixed/:id/bills').get(getBillChoices).put(pickBill);
router.route('/fixed/:id/bills/:expenseId').delete(unpickBill);
router.route('/').get(getAdminExpenses).post(createAdminExpense);
router.route('/:id').get(getAdminExpenseById).put(updateAdminExpense).delete(deleteAdminExpense);
router.route('/:id/verify').put(verifyAdminExpense);

export default router;
