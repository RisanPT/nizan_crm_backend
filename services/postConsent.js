// "Client OK to post" from the database (utils/postConsent.js has the rules): her review-form tick and what staff recorded, per booking.
import mongoose from 'mongoose';
import PostConsent from '../models/PostConsent.js';
import PortfolioItem from '../models/PortfolioItem.js';
import Review from '../models/Review.js';
import { consentAnswers, consentOf, dropboxWorksIn } from '../utils/postConsent.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const validIds = (ids) => [...new Set(ids.map(String))].filter((id) => mongoose.isValidObjectId(id));

/** Everything said about posting on [bookingIds] → Map(booking id → { staff, reviews }). */
const answersFor = async (bookingIds) => {
  const ids = validIds(bookingIds);
  const by = new Map(ids.map((id) => [id, { staff: [], reviews: [] }]));
  if (!ids.length) return by;
  const [staff, reviews] = await Promise.all([
    PostConsent.find({ booking: { $in: ids } }).select('booking answer note at byName').lean(),
    Review.find({ booking: { $in: ids }, status: 'submitted' }).select('booking status submittedAt marketingConsent tagConsent').lean(),
  ]);
  for (const s of staff) by.get(idOf(s.booking))?.staff.push(s);
  for (const r of reviews) by.get(idOf(r.booking))?.reviews.push(r);
  return by;
};

/** Where posting stands on each of [bookingIds] → Map(booking id → consentOf view). */
export const consentForBookings = async (bookingIds) => {
  const by = await answersFor(bookingIds);
  return new Map([...by].map(([id, input]) => [id, consentOf(input)]));
};

/** One booking: where it stands, and every answer (the newest first). */
export const consentWithHistory = async (bookingId) => {
  const input = (await answersFor([bookingId])).get(String(bookingId)) ?? { staff: [], reviews: [] };
  return { ...consentOf(input), history: consentAnswers(input) };
};

/**
 * Puts `consent` on every Dropbox work in [body] (a handler's answer) — by its booking, or (the Reels, which never carry the booking)
 * by the work itself. → the same body. A work whose booking is unknown gets nothing.
 */
export const withPostConsent = async (body) => {
  const works = dropboxWorksIn(body);
  if (!works.length) return body;
  const lacking = validIds(works.filter((w) => !w.bookingId && w.itemId).map((w) => w.itemId));
  const itemBooking = new Map(
    (lacking.length ? await PortfolioItem.find({ _id: { $in: lacking } }).select('bookingId').lean() : []).map((i) => [idOf(i), idOf(i.bookingId)]),
  );
  for (const w of works) if (!w.bookingId) w.bookingId = itemBooking.get(w.itemId) ?? '';
  const consent = await consentForBookings(works.map((w) => w.bookingId).filter(Boolean));
  for (const w of works) {
    const c = consent.get(w.bookingId);
    if (c) w.node.consent = c;
  }
  return body;
};
