import express from 'express';
import {
  getCollections,
  getPaymentsReceived,
  createCollection,
  verifyCollection,
  deleteCollection,
  updateCollection,
  getMonthCheck,
  verifyCollectionsBulk,
  remindCollections,
} from '../controllers/collectionController.js';
import { protect } from '../middleware/authMiddleware.js';

const router = express.Router();

router.use(protect);

router.get('/payments-received', getPaymentsReceived);
// Artist Finance → Month check: every work of a month, logged or not; "Verify all"; remind the artists who have not logged.
router.get('/month-check', getMonthCheck);
router.post('/month-check/remind', remindCollections);
router.post('/verify-bulk', verifyCollectionsBulk);
router.route('/').get(getCollections).post(createCollection);
router.route('/:id').put(updateCollection).delete(deleteCollection);
router.route('/:id/verify').put(verifyCollection);

export default router;

