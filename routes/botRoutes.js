// The AI bot's API (mounted at /api/bot). The bot signs in as a service (a bot client), not as staff; its token has the type 'bot'.
//   POST /login           { clientId, secret } -> { token, expiresInSeconds }
//   POST /leads/upsert    one lead per phone number: created or added to, never duplicated, status never lowered   (scope leads:write)
//   GET  /availability    ?date=YYYY-MM-DD&district=&market= -> { date, bookable, reason, freeCapacity, route }; READ-ONLY, never
//                         reserves or books                                                                       (scope availability:read)
//   POST /alerts          raises an alert for staff                                                               (scope alerts:write)
// Every route after login is limited per client (429 with Retry-After) and every call is written to the audit log. Leads and
// availability are refused with 423 while the admin has stopped the sales agent; raising an alert always works.
import express from 'express';
import asyncHandler from 'express-async-handler';
import { botFunctionRunning, botRateLimit, botScope, protectBot } from '../middleware/botAuthMiddleware.js';
import { getAvailability, login, postAlert, upsertLead } from '../controllers/botController.js';

const router = express.Router();

router.post('/login', asyncHandler(login));

router.use(asyncHandler(protectBot), botRateLimit);
router.post('/leads/upsert', botScope('leads:write'), asyncHandler(botFunctionRunning('sales', 'bot.leads.upsert')), asyncHandler(upsertLead));
router.get('/availability', botScope('availability:read'), asyncHandler(botFunctionRunning('sales', 'bot.availability.read')), asyncHandler(getAvailability));
router.post('/alerts', botScope('alerts:write'), asyncHandler(postAlert));

export default router;
