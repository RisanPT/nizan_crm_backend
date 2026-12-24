// The AI bot's API (mounted at /api/bot). The bot signs in as a service (a bot client), not as staff; its token has the type 'bot'.
//   POST /login           { clientId, secret } -> { token, expiresInSeconds }
//   POST /leads/upsert    one lead per phone number: created or added to, never duplicated, status never lowered   (scope leads:write)
//                         (the one exception: a Lost lead that writes again is reopened to Contacted; the answer says so)
//   GET  /availability    ?date=YYYY-MM-DD&district=&market= -> { date, bookable, reason, freeCapacity, route }; READ-ONLY, never
//                         reserves or books                                                                       (scope availability:read)
//   POST /alerts          raises an alert for staff                                                               (scope alerts:write)
//   POST /route           the router decision: who handles the next step                                           (scope route:decide)
//   GET  /leads/:id/history  the lead, its latest messages and handovers                                         (scope leads:read)
//   POST /handovers       hands a lead to a person; works while stopped                                           (scope handovers:write)
//   POST /messages        stores an inbound message (always) or a draft (refused when stopped, manual or paused)  (scope messages:write)
//                         Phase B: direction outbound_sent RECORDS a message the agent service sent; 409 SEND_DISABLED unless the
//                         market's sendEnabled is on; idempotent on providerMessageId
//   POST /quotes          a draft quote at the CRM's price, or a handover instead; 409 QUOTES_DISABLED unless quotesEnabled (Phase B)
//   GET  /quotes/:id      the quote, expiry computed on read                                                       (scope quotes:write)
//   GET  /agent-config    ?market= -> { market, model, effort, enabledLanguages, mode, quotesEnabled, sendEnabled, stopped } (settings:read)
//                         Option B: ?market=unknown answers for a lead WITHOUT a market (mode = marketlessLeadMode, manual or hybrid;
//                         both switches false). A missing market stays 400.
// Every route after login is limited per client (429 with Retry-After) and every call is written to the audit log. Leads, availability, route
// and history are refused with 423 while the admin has stopped the sales agent; raising an alert, creating a handover and storing an inbound
// message always work. NOTHING here sends anything to a customer.
import express from 'express';
import asyncHandler from 'express-async-handler';
import { botFunctionRunning, botRateLimit, botScope, protectBot } from '../middleware/botAuthMiddleware.js';
import { decideRoute, getAvailability, getLeadHistory, login, postAlert, postHandover, postMessage, upsertLead } from '../controllers/botController.js';
import { getAgentConfig, getBotQuote, postQuote } from '../controllers/botQuoteController.js';
import botCallsMarketingRoutes from './botCallsMarketingRoutes.js'; // calls and marketing (off by default): /calls, /leads/:id/calls, /marketing/...

const router = express.Router();

router.post('/login', asyncHandler(login));

router.use(asyncHandler(protectBot), botRateLimit);
router.post('/leads/upsert', botScope('leads:write'), asyncHandler(botFunctionRunning('sales', 'bot.leads.upsert')), asyncHandler(upsertLead));
router.get('/availability', botScope('availability:read'), asyncHandler(botFunctionRunning('sales', 'bot.availability.read')), asyncHandler(getAvailability));
router.post('/alerts', botScope('alerts:write'), asyncHandler(postAlert));
router.post('/route', botScope('route:decide'), asyncHandler(botFunctionRunning('sales', 'bot.route.decide')), asyncHandler(decideRoute));
router.get('/leads/:id/history', botScope('leads:read'), asyncHandler(botFunctionRunning('sales', 'bot.leads.history')), asyncHandler(getLeadHistory));
// A DRAFT is refused inside the service (423 stopped, 409 manual mode, 409 paused) and audited as refused; an inbound message is always stored.
router.post('/handovers', botScope('handovers:write'), asyncHandler(postHandover));
router.post('/messages', botScope('messages:write'), asyncHandler(postMessage));
// Phase B (all OFF by default: quotesEnabled per market). The agent config answers while stopped (mode manual), so the service can stand still.
router.post('/quotes', botScope('quotes:write'), asyncHandler(botFunctionRunning('sales', 'bot.quotes.create')), asyncHandler(postQuote));
router.get('/quotes/:id', botScope('quotes:write'), asyncHandler(botFunctionRunning('sales', 'bot.quotes.read')), asyncHandler(getBotQuote));
router.get('/agent-config', botScope('settings:read'), asyncHandler(getAgentConfig));
router.use(botCallsMarketingRoutes);

export default router;
