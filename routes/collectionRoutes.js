import express from 'express';
import {
  getCollections,
  getPaymentsReceived,
  createCollection,
  verifyCollection,
  deleteCollection,
  updateCollection,
  getEntered,
  getMonthCheck,
  verifyCollectionsBulk,
  remindCollections,
} from '../controllers/collectionController.js';
import { protect, attachRolePermissions } from '../middleware/authMiddleware.js';
import { canReadPaymentsReceived, onlyIf } from '../utils/financeAccess.js';

const router = express.Router();

router.use(protect);

// Every client's advance and collections: never an artist's login (utils/financeAccess.js).
router.get('/payments-received', attachRolePermissions, onlyIf(canReadPaymentsReceived), getPaymentsReceived);
// Artist Finance → Month check: every work of a month, logged or not; "Verify all"; remind the artists who have not logged.
router.get('/month-check', getMonthCheck);
router.post('/month-check/remind', remindCollections);
router.post('/verify-bulk', verifyCollectionsBulk);
// What the whole team has entered for a work: an artist asks it for their own works (one balance per work).
router.get('/entered', getEntered);
router.route('/').get(getCollections).post(createCollection);
router.route('/:id').put(updateCollection).delete(deleteCollection);
router.route('/:id/verify').put(verifyCollection);

export default router;

