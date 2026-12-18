import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import PostConsent from '../models/PostConsent.js';
import { canEnterCreative } from './contentController.js';
import { hasModule, isFullAccess } from '../utils/hrAccess.js';
import { isLeadership } from '../utils/leadership.js';
import { opensPortfolioOutside } from '../utils/portfolioAccess.js';
import { cleanConsent } from '../utils/postConsent.js';
import { consentWithHistory } from '../services/postConsent.js';
import { refreshRightsOfBooking } from '../services/talent.js';

// "Client OK to post" on a booking (utils/postConsent.js): /api/bookings/:id/post-consent.

const lc = (v) => String(v ?? '').trim().toLowerCase();
// the roles that see bookings in the app (Flutter AppRole.canSeeBookings), or the 'bookings' permission
const BOOKING_ROLES = ['crm', 'sales', 'accounts', 'artist_head'];

/** Records her answer: whoever works the bookings (not leadership: they look, they do not edit). */
export const mayRecordConsent = (u) => !isLeadership(u) && (isFullAccess(u) || BOOKING_ROLES.includes(lc(u?.role)) || hasModule(u, 'bookings'));

/** Reads it: those, and whoever may take a video out of the app (the Creative Director, Marketing, leadership). */
export const mayReadConsent = async (u) => mayRecordConsent(u) || opensPortfolioOutside(u, { creative: await canEnterCreative(u) });

const bookingOr404 = async (res, id) => {
  if (!mongoose.isValidObjectId(id)) {
    res.status(404);
    throw new Error('That booking was not found.');
  }
  const b = await Booking.findById(id).select('_id').lean();
  if (!b) {
    res.status(404);
    throw new Error('That booking was not found.');
  }
  return b;
};

// @route GET /api/bookings/:id/post-consent → { state, source, at, byName, note, mayTag, history, mayRecord }
export const getPostConsent = asyncHandler(async (req, res) => {
  if (!(await mayReadConsent(req.user))) {
    res.status(403);
    throw new Error('Only the booking team, the Creative Director, Marketing and management see this.');
  }
  const b = await bookingOr404(res, req.params.id);
  res.json({ ...(await consentWithHistory(b._id)), mayRecord: mayRecordConsent(req.user) });
});

// @route PUT /api/bookings/:id/post-consent { answer: 'yes' | 'no', note } — what she said; kept with who wrote it and when
export const putPostConsent = asyncHandler(async (req, res) => {
  if (!mayRecordConsent(req.user)) {
    res.status(403);
    throw new Error('Only the booking team and management record this.');
  }
  const b = await bookingOr404(res, req.params.id);
  const c = cleanConsent(req.body);
  if (!c.ok) {
    res.status(400);
    throw new Error(c.message);
  }
  await PostConsent.create({ booking: b._id, ...c.value, by: req.user?._id ?? null, byName: req.user?.name ?? '', at: new Date() });
  await refreshRightsOfBooking(b._id); // her shoots' outputs follow her answer (a "no" holds them back)
  res.json({ ...(await consentWithHistory(b._id)), mayRecord: true });
});
