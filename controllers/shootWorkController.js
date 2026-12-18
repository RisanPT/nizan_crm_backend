// A marketing shoot booked as a work ↔ its shoot plan (services/shootWork.js): what the booking forms need to pick the plan.
import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import MarketingShoot from '../models/MarketingShoot.js';
import { planBrief, shootOptions } from '../services/shootWork.js';

/**
 * GET /api/bookings/shoot-options?dates=YYYY-MM-DD,…&bookingId= — the shoot plans a marketing-shoot work on those days could be linked
 * to (not cancelled or completed, no work of their own), and the plan the booking has now. Only a plan's number, title, day and status.
 */
export const getShootOptions = async (req, res) => {
  try {
    const days = String(req.query.dates ?? '').split(',').map((d) => d.trim()).filter(Boolean);
    const bookingId = mongoose.isValidObjectId(req.query.bookingId) ? String(req.query.bookingId) : null;
    const booking = bookingId ? await Booking.findById(bookingId).select('shootId').lean() : null;
    const linked = booking?.shootId ? await MarketingShoot.findById(booking.shootId).select('code title shootDate startTime status').lean() : null;
    res.json({ linked: planBrief(linked), options: await shootOptions({ days, bookingId }) });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
};
