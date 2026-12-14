// The bot clients (the service logins of the AI bots), admin only (mounted at /api/agent-bot-clients).
//   GET  /               the clients (never their secrets)
//   POST /               { name, scopes } -> { client, secret }; the secret is shown ONCE and only its hash is stored
//   POST /:id/disable    switches a client off at once
// There is no delete and no way to read a secret back. Every change is written to the audit log.
import express from 'express';
import asyncHandler from 'express-async-handler';
import { admin, protect } from '../middleware/authMiddleware.js';
import { addClient, disableClient, getClients } from '../controllers/agentBotClientController.js';

const router = express.Router();

router.use(protect, admin);
router.get('/', asyncHandler(getClients));
router.post('/', asyncHandler(addClient));
router.post('/:id/disable', asyncHandler(disableClient));

export default router;
