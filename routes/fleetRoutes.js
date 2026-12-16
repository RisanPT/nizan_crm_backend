import express from "express";
import {
  getDriverJobs,
  startTripWithInspection,
  startNextTrip,
  completeJob,
  verifyArtistOtp,
  reportAccident,
  submitDriverReview,
  getDriverReviews,
  getAccidentReports,
  getCompletedWorks,
  getKmReport,
  getServiceReminders,
  addServiceReminder,
  completeServiceReminder
} from "../controllers/fleetController.js";
import { getDriverDaySheet, getManagerDaySheet } from "../controllers/fleetDayController.js";
import { fleetRolesOnly } from "../controllers/vehicleEfficiencyController.js";
import { protect } from "../middleware/authMiddleware.js";
import { readsOpsReports } from "../utils/opsReportReaders.js";

const router = express.Router();

// Guard: allow fleet_manager or admin
const fleetManagerOrAdmin = (req, res, next) => {
  if (req.user && (req.user.role === 'admin' || req.user.role === 'fleet_manager')) {
    return next();
  }
  return res.status(403).json({ message: 'Not authorized as fleet manager or admin' });
};

// ── Driver routes ───────────────────────────────────────────────
router.get("/driver/jobs", protect, getDriverJobs);
router.post("/driver/inspection/:jobId", protect, startTripWithInspection);
router.post("/driver/start-next/:jobId", protect, startNextTrip);
router.post("/driver/complete/:jobId", protect, completeJob);
router.post("/driver/verify-otp/:jobId", protect, verifyArtistOtp); // artist OTP during the trip
router.post("/driver/accident", protect, reportAccident);
router.get("/driver/day-sheet", protect, getDriverDaySheet);

// ── Artist route ────────────────────────────────────────────────
router.post("/review", protect, submitDriverReview);

// ── Fleet Manager / Admin routes ────────────────────────────────
router.get("/manager/reviews", protect, fleetManagerOrAdmin, getDriverReviews);
router.get("/manager/accidents", protect, fleetManagerOrAdmin, getAccidentReports);
router.get("/manager/completed-works", protect, fleetManagerOrAdmin, getCompletedWorks);
// the CRM Head downloads the Km Report too (read only — utils/opsReportReaders.js)
router.get("/manager/km-report", protect, (req, res, next) => (readsOpsReports(req.user) ? next() : fleetManagerOrAdmin(req, res, next)), getKmReport);
// fleet_manager / admin / manager — same set as the vehicle efficiency endpoints.
router.get("/manager/day-sheet", protect, fleetRolesOnly, getManagerDaySheet);
router.get("/manager/service-reminders", protect, fleetManagerOrAdmin, getServiceReminders);
router.post("/manager/service-reminders", protect, fleetManagerOrAdmin, addServiceReminder);
router.post("/manager/service-reminders/:id/complete", protect, fleetManagerOrAdmin, completeServiceReminder);

export default router;
