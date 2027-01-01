import express from 'express';
import {
  chooseTyped, createAssociate, deleteAssociate, getAssociates, getBookingAssociates, getCalendar, getOld, getToCollect, getTyped, getWorks, moveOld, payAssociate,
  removeBookingAssociate, removePayment, reviewFee, saveBookingAssociate, updateAssociate,
} from '../controllers/associatesController.js';
import { protect, attachRolePermissions } from '../middleware/authMiddleware.js';

// /api/associates — outside and temporary artists, kept apart from the employees (who may do what is decided in the controller).
const router = express.Router();

router.use(protect, attachRolePermissions);
router.route('/').get(getAssociates).post(createAssociate);
router.get('/works', getWorks);
router.get('/calendar', getCalendar);
router.post('/pay', payAssociate);
router.post('/review', reviewFee);
router.delete('/payments/:expenseId', removePayment);
router.route('/typed').get(getTyped).post(chooseTyped);
router.get('/old', getOld);
router.post('/old/move', moveOld);
router.get('/booking/:bookingId', getBookingAssociates);
router.route('/booking/:bookingId/:associateId').put(saveBookingAssociate).delete(removeBookingAssociate);
router.get('/:id/to-collect', getToCollect);
router.route('/:id').put(updateAssociate).delete(deleteAssociate);

export default router;
