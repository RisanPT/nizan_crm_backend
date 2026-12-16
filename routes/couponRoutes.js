import express from 'express';
import { getCoupons, saveCoupon, deleteCoupon } from '../controllers/couponController.js';
import { protect } from '../middleware/authMiddleware.js';

const router = express.Router();

router.use(protect);
router.route('/').get(getCoupons).post(saveCoupon);
router.route('/:id').put(saveCoupon).delete(deleteCoupon);

export default router;
