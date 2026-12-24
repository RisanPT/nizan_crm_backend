import express from 'express';
import {
  getBookings,
  getBookingById,
  getPaginatedBookings,
  getPublicBookings,
  createBooking,
  updateBooking,
  deleteBooking,
} from '../controllers/bookingController.js';
import { protect, attachRolePermissions } from '../middleware/authMiddleware.js';
import { getShootOptions } from '../controllers/shootWorkController.js';
import { getPostConsent, putPostConsent } from '../controllers/postConsentController.js';
import { getClientMedia, getClientMediaFile, getRecentClientMedia, postClientMediaLink } from '../controllers/clientMediaController.js';
import { getSalesExcludedCreatorsHandler } from '../utils/salesRules.js';
import { getBookingMap } from '../controllers/bookingMapController.js';
import { getNextWorkHints, getMyWorks, getDayRoutes } from '../controllers/artistDayController.js';
import { fleetAssignmentGuard } from '../middleware/fleetAssignmentGuard.js';
import { artistAssignmentGuard } from '../middleware/artistAssignmentGuard.js';
import { artistEditPermission } from '../middleware/artistEditPermission.js';

const router = express.Router();

router.get('/public', getPublicBookings);
router.post('/public', createBooking);

router.use(protect);
router.get('/paged', getPaginatedBookings);
// Users whose entered bookings are left out of sales totals (before '/:id').
router.get('/sales-excluded-creators', getSalesExcludedCreatorsHandler);
// Booking Map: bookings grouped by place with coordinates (before '/:id').
router.get('/map', getBookingMap);
// An artist's works screen: where each work falls in their day + the road to the next one (before '/:id').
router.get('/next-work', getNextWorkHints);
// The Calendar's day: each artist's works with the road into each — from the office, then work to work (before '/:id').
router.get('/day-routes', getDayRoutes);
// An artist's works, one row per work day, in date order — upcoming / completed (before '/:id').
router.get('/my-works', getMyWorks);
// The brides who sent their own photos / videos through the upload link, newest first (before '/:id').
router.get('/client-media', attachRolePermissions, getRecentClientMedia);
// A marketing shoot booked as a work: the shoot plans of its days it could be linked to, and the one it has (before '/:id').
router.get('/shoot-options', getShootOptions);
// A driver / vehicle that is already on another work then (or unavailable) needs a confirmation.
// An artist put on a NEW booking who is already on another work then, on leave, or out of slots needs one too (artistAssignmentGuard).
router.route('/').get(getBookings).post(fleetAssignmentGuard, artistAssignmentGuard, createBooking);
// A salesperson changes a booking's artists only at booking time (artistEditPermission) — after that, CRM / the Artist Head.
// "Client OK to post": may we post the bride's photos / videos (controllers/postConsentController.js)
router.route('/:id/post-consent').get(attachRolePermissions, getPostConsent).put(attachRolePermissions, putPostConsent);
// The bride's own photos / videos of her day: a Dropbox upload link into the work's folder (controllers/clientMediaController.js)
router.route('/:id/client-media').get(attachRolePermissions, getClientMedia).post(attachRolePermissions, postClientMediaLink);
router.get('/:id/client-media/file', attachRolePermissions, getClientMediaFile);
router.route('/:id').get(getBookingById).put(artistEditPermission, fleetAssignmentGuard, artistAssignmentGuard, updateBooking).delete(deleteBooking);

export default router;
