import express from 'express';
import {
  getScheduleFood,
  getFoodRules,
  updateFoodRules,
  changeFoodAmount,
  createFoodRequest,
  updateFoodRequest,
  deleteFoodRequest,
} from '../controllers/scheduleFoodController.js';
import { attachRolePermissions, protect } from '../middleware/authMiddleware.js';

// The Artist Food screen: food by schedule (controllers/scheduleFoodController.js). Accounts, the Finance Head and admins.
const router = express.Router();
router.use(protect, attachRolePermissions); // the role's permissions: "Accounts dashboard" opens it, as it does Work Profit
router.get('/', getScheduleFood);
router.route('/rules').get(getFoodRules).put(updateFoodRules);
router.put('/amount', changeFoodAmount); // one person's meal on one work, typed by Accounts with a reason
router.post('/requests', createFoodRequest);
router.route('/requests/:id').put(updateFoodRequest).delete(deleteFoodRequest);

export default router;
