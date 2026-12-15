import express from 'express';
import multer from 'multer';
import {
  getBookingFormForBooking,
  getBookingFormPage,
  getLeadBookingForm,
  getLeadBookingFormLink,
  retryFormBooking,
  saveQuoteToLead,
  submitBookingForm,
  trackBookingForm,
} from '../controllers/bookingFormController.js';
import { protect } from '../middleware/authMiddleware.js';

const router = express.Router();

export const MAX_PROOF_BYTES = 8 * 1024 * 1024;

// The payment screenshot arrives in memory (one image, at most 8 MB) and goes
// to Cloudinary from the controller. A wrong file is reported on the form's
// screenshot field instead of failing the request.
const proofUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PROOF_BYTES, files: 1, fields: 20 },
  fileFilter: (req, file, cb) => {
    if (/^image\//i.test(file.mimetype || '')) return cb(null, true);
    req.uploadError = 'Please upload a picture (screenshot) of the payment.';
    return cb(null, false);
  },
}).single('screenshot');

const screenshot = (req, res, next) =>
  proofUpload(req, res, (err) => {
    if (err) {
      req.uploadError = err.code === 'LIMIT_FILE_SIZE'
        ? 'This picture is too large (over 8 MB). Please upload a screenshot.'
        : 'Could not read the screenshot. Please try again.';
    }
    next();
  });

// Staff (login). Declared first so '/quote', '/lead/…' and '/booking/…' are
// never read as a form link.
router.post('/quote', protect, saveQuoteToLead);
router.get('/lead/:leadId', protect, getLeadBookingForm);
router.post('/lead/:leadId/link', protect, getLeadBookingFormLink);
router.post('/lead/:leadId/create-booking', protect, retryFormBooking);
router.get('/booking/:bookingId', protect, getBookingFormForBooking);

// Public — the bride opens and submits the form (no login).
router.get('/:token', getBookingFormPage);
router.post('/:token/submit', screenshot, submitBookingForm);
router.post('/:token/track', trackBookingForm);

export default router;
