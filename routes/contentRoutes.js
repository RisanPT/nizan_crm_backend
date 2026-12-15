import express from 'express';
import {
  getContentItems, createContentItem, updateContentItem, deleteContentItem, getContentStats, getContentCredit, getCreditArtists,
} from '../controllers/contentController.js';
import { protect } from '../middleware/authMiddleware.js';

const router = express.Router();
router.use(protect);

router.get('/stats', getContentStats); // before /:id
router.get('/credit-artists', getCreditArtists); // before /:id
router.get('/:id/credit', getContentCredit);
router.route('/').get(getContentItems).post(createContentItem);
router.route('/:id').put(updateContentItem).delete(deleteContentItem);

export default router;
