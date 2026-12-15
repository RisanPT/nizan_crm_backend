// Guards of the bot API (routes/botRoutes.js) and of the staff-only agent routes.
//  • protectBot: a valid, unexpired token of type 'bot' for a client that is still active. A staff token is refused (wrong type) and a bot
//    token is refused by the staff `protect` (middleware/authMiddleware.js).
//  • botRateLimit: per client, sliding window, 429 with Retry-After.
//  • botScope: the client must hold the scope for the route.
//  • botFunctionRunning: refuses (423) while the admin has stopped the function in the agent settings.
//  • staffRoles: the signed-in staff member must hold one of the roles.
import { findActiveBotClient } from '../services/agentBotClients.js';
import { loadAgentSettings } from '../services/agentSettings.js';
import { recordAudit } from '../services/agentAudit.js';
import { ipOf } from '../utils/agentAudit.js';
import { bearerOf, hasScope, readBotToken } from '../utils/botAuth.js';
import { createRateLimiter, rateLimitConfig } from '../utils/botRateLimiter.js';
import { roleAllowed } from '../utils/agentAccess.js';

const config = rateLimitConfig();
export const apiLimiter = createRateLimiter(config.api);
export const loginLimiter = createRateLimiter(config.login); // per client id
// Per address, five times as generous: several people may share one office address, but one address may not try every client id.
export const loginIpLimiter = createRateLimiter({ ...config.login, limit: config.login.limit * 5 });

export const botActor = (client) => ({ actorType: 'bot', actorId: String(client?._id ?? client?.id ?? ''), actorName: client?.name ?? '' });

/** Answers 429 and says how long to wait, when the limiter refuses. Returns true when it answered. */
export const tooMany = (res, hit) => {
  if (hit.allowed) return false;
  res.set('Retry-After', String(hit.retryAfterSeconds));
  res.status(429).json({ message: `Too many requests. Try again in ${hit.retryAfterSeconds} seconds.`, retryAfterSeconds: hit.retryAfterSeconds });
  return true;
};

export const protectBot = async (req, res, next) => {
  const token = bearerOf(req);
  if (!token) return res.status(401).json({ message: 'Not authorized, token missing' });
  const clientId = readBotToken(token, process.env.JWT_SECRET);
  const client = clientId ? await findActiveBotClient(clientId) : null;
  if (!client) return res.status(401).json({ message: 'Not authorized' });
  req.botClient = client;
  next();
};

export const botRateLimit = (req, res, next) => {
  if (tooMany(res, apiLimiter.hit(String(req.botClient._id)))) return;
  next();
};

export const botScope = (scope) => (req, res, next) => {
  if (hasScope(req.botClient, scope)) return next();
  return res.status(403).json({ message: `This bot client does not have the "${scope}" scope.` });
};

/** fn: 'sales' or 'marketing'. `action` names the audit entry written when the call is refused. */
export const botFunctionRunning = (fn, action) => async (req, res, next) => {
  const { settings } = await loadAgentSettings();
  if (settings.stopped?.[fn] !== true) return next();
  const message = `The ${fn} agent is stopped by an administrator. Nothing was done.`;
  await recordAudit({ ...botActor(req.botClient), action, summary: message, result: 'refused', ip: ipOf(req) });
  return res.status(423).json({ message, code: 'AGENT_STOPPED' });
};

export const staffRoles = (roles) => (req, res, next) =>
  roleAllowed(req.user, roles) ? next() : res.status(403).json({ message: 'Not authorized for this role.' });
