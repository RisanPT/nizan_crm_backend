import express from 'express';
import multer from 'multer';
import { getBookingMessages, postResendVerification } from '../controllers/clientJourneyController.js';
import {
  brideGuard, deleteVoice, getConfirmPage, getDetails, getWorkDetails, postAddon, postApprove, postChange, postCheck,
  listVerifications, postDetails, postPhoto, postPhotoStatus, postRemovePhoto, postVoice,
} from '../controllers/bridalDetailsController.js';
import { chatUpload } from '../middleware/chatUpload.js';
import { protect } from '../middleware/authMiddleware.js';
import { crmGuard } from '../controllers/crmHttp.js';

// The client's journey: her booking page (public), the messages sent to her, the CRM's approval + voice notes, the artists' view.
const router = express.Router();

// One photo, at most 10 MB, in memory; read only after brideGuard accepted the link.
const photoUpload = (req, res, next) =>
  multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 5 },
    fileFilter: (_req, file, cb) => cb(null, /^image\/(jpe?g|png|webp|heic|heif)$/i.test(file.mimetype || '')),
  }).single('photo')(req, res, (err) => {
    if (!err) return next();
    return res.status(400).json({ message: err.code === 'LIMIT_FILE_SIZE' ? 'This photo is too large (over 10 MB).' : 'Could not read the photo. Please try again.' });
  });

// Public — the 48-character token in the link is the key.
router.get('/confirm/:token', getConfirmPage);
router.post('/confirm/:token/:bookingId/details', brideGuard, postDetails);
router.post('/confirm/:token/:bookingId/change', brideGuard, postChange);
router.post('/confirm/:token/:bookingId/addon', brideGuard, postAddon);
router.post('/confirm/:token/:bookingId/photo', brideGuard, photoUpload, postPhoto);
router.post('/confirm/:token/:bookingId/photo/remove', brideGuard, postRemovePhoto);

// Staff.
router.use(protect);
router.get('/verifications', crmGuard, listVerifications);
router.get('/booking/:bookingId', getBookingMessages);
router.post('/booking/:bookingId/resend-verification', postResendVerification);
router.get('/booking/:bookingId/details', crmGuard, getDetails);
router.post('/booking/:bookingId/details/approve', crmGuard, postApprove);
router.post('/booking/:bookingId/details/photos/:photoId', crmGuard, postPhotoStatus);
router.post('/booking/:bookingId/voices', crmGuard, chatUpload, postVoice);
router.delete('/booking/:bookingId/voices/:voiceId', crmGuard, deleteVoice);

// The booking's artists (checked in the controller).
router.get('/booking/:bookingId/work-details', getWorkDetails);
router.post('/booking/:bookingId/work-details/check', postCheck);

export default router;
