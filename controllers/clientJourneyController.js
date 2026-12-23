// The client's journey messages of a booking (staff): what was sent + "Send again". Sending: services/clientJourney.js. Her booking page and
// what she fills in: controllers/bridalDetailsController.js. Routes: routes/clientJourneyRoutes.js.
import mongoose from 'mongoose';
import ClientMessage from '../models/ClientMessage.js';
import { resendVerification, journeyConfig } from '../services/clientJourney.js';

const NO_ACCESS = new Set(['artist', 'driver']);

// @route GET /api/client-journey/booking/:bookingId (staff) → the messages, newest first, + what is switched on
export const getBookingMessages = async (req, res) => {
  try {
    if (NO_ACCESS.has(String(req.user?.role ?? '').toLowerCase())) return res.status(403).json({ message: 'Not allowed.' });
    if (!mongoose.isValidObjectId(req.params.bookingId)) return res.status(400).json({ message: 'Invalid booking.' });
    const rows = await ClientMessage.find({ booking: req.params.bookingId }).sort({ createdAt: -1 }).lean();
    const cfg = journeyConfig();
    res.json({
      on: Boolean(cfg.goLive),
      goLive: cfg.goLive,
      whatsapp: Object.fromEntries(Object.entries(cfg.whatsapp).map(([k, v]) => [k, v.enabled])),
      messages: rows.map((m) => ({
        id: String(m._id),
        kind: m.kind,
        key: m.key,
        status: m.status,
        updated: Boolean(m.updated),
        attempts: m.attempts,
        lastTriedAt: m.lastTriedAt,
        sends: (m.sends ?? []).map((s) => ({ via: s.via, ok: s.ok, error: s.ok ? '' : s.error, at: s.at })),
        response: m.response?.answer ? { answer: m.response.answer, note: m.response.note ?? '', at: m.response.at } : null,
        caseId: m.caseId ? String(m.caseId) : '',
      })),
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route POST /api/client-journey/booking/:bookingId/resend-verification (staff)
export const postResendVerification = async (req, res) => {
  try {
    if (NO_ACCESS.has(String(req.user?.role ?? '').toLowerCase())) return res.status(403).json({ message: 'Not allowed.' });
    if (!mongoose.isValidObjectId(req.params.bookingId)) return res.status(400).json({ message: 'Invalid booking.' });
    const r = await resendVerification(req.params.bookingId, req.user);
    res.status(r.status).json({ message: r.message });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};
