// The calling agent's and the marketing bot's routes, used INSIDE routes/botRoutes.js after the bot login check and the rate limit (so every
// route here already has a valid bot client and is limited per client). Everything is OFF by default.
//   POST  /calls                    record a call (inbound always; outbound refused while stopped, off, do-not-call, outside hours, past attempts)  (calls:write)
//   PATCH /calls/:id                the call's later facts; works while stopped                                                                    (calls:write)
//   GET   /leads/:id/calls          the lead's calls, do-not-call and attempts; 423 while sales is stopped                                       (calls:read)
//   POST  /leads/:id/do-not-call    put the lead on the do-not-call list (never off); works while stopped                                         (calls:write)
//   GET   /marketing/briefs?status=new         briefs for the bot                     ┐
//   POST  /marketing/briefs/:id/claim          new -> drafting (atomic)                ├ (marketing:write) 423 while marketing is stopped, then
//   POST  /marketing/briefs/:id/drafts         drafts for review; brief -> drafted     ┘ 409 MARKETING_OFF unless marketingMode is 'drafts'
//   POST  /marketing/briefs/:id/fail           drafting -> failed; always works        (marketing:write)
// The CRM places no call, keeps no audio or transcript, and nothing goes to Meta.
import express from 'express';
import asyncHandler from 'express-async-handler';
import { botFunctionRunning, botScope } from '../middleware/botAuthMiddleware.js';
import { getLeadCalls, patchCall, postCall, postDoNotCall } from '../controllers/botCallController.js';
import { claim, draftsCreate, fail, listBriefsForBot, marketingDraftsOn } from '../controllers/botMarketingController.js';

const router = express.Router();

// Calls: the stop (423) and the switches are checked inside the service, for OUTBOUND calls only.
router.post('/calls', botScope('calls:write'), asyncHandler(postCall));
router.patch('/calls/:id', botScope('calls:write'), asyncHandler(patchCall));
router.get('/leads/:id/calls', botScope('calls:read'), asyncHandler(botFunctionRunning('sales', 'bot.calls.read')), asyncHandler(getLeadCalls));
router.post('/leads/:id/do-not-call', botScope('calls:write'), asyncHandler(postDoNotCall));

// Marketing (drafts only).
const on = (action) => [botScope('marketing:write'), asyncHandler(botFunctionRunning('marketing', action)), asyncHandler(marketingDraftsOn(action))];
router.get('/marketing/briefs', ...on('bot.marketing.briefs.list'), asyncHandler(listBriefsForBot));
router.post('/marketing/briefs/:id/claim', ...on('bot.marketing.briefs.claim'), asyncHandler(claim));
router.post('/marketing/briefs/:id/drafts', ...on('bot.marketing.drafts.create'), asyncHandler(draftsCreate));
router.post('/marketing/briefs/:id/fail', botScope('marketing:write'), asyncHandler(fail));

export default router;
