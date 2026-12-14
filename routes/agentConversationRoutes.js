// Conversations of the AI agent, for staff (mounted at /api/agent-conversations). Same roles as the handovers; the marketing roles get 403.
//   GET  /?botStatus=&market=&hasDrafts=&q=&limit=&before=   one row per lead with messages (names masked for some roles, never the phone)
//   GET  /:leadId/messages?limit=&before=                    the thread with the full name and phone
//   POST /:leadId/notes                                       { text } an internal note
import express from 'express';
import asyncHandler from 'express-async-handler';
import { protect } from '../middleware/authMiddleware.js';
import { staffRoles } from '../middleware/botAuthMiddleware.js';
import { getConversations, getMessages, postNote } from '../controllers/agentConversationController.js';
import { HANDOVER_ROLES } from '../utils/agentAccess.js';

const router = express.Router();

router.use(protect, staffRoles(HANDOVER_ROLES));
router.get('/', asyncHandler(getConversations));
router.get('/:leadId/messages', asyncHandler(getMessages));
router.post('/:leadId/notes', asyncHandler(postNote));

export default router;
