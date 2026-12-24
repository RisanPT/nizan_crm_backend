// The AI bot's login: its secret, its scopes and its short-lived token. The bot is a service, not a staff member: its token has the type
// 'bot' (a staff token never satisfies a bot route, and a bot token never satisfies a staff route — middleware/authMiddleware.js refuses
// it). The database side is services/agentBotClients.js.
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

export const BOT_TOKEN_TYPE = 'bot';
export const BOT_TOKEN_TTL_DEFAULT = 900; // 15 minutes

/** What a client may do. Raising an alert is the one thing that still works while a function is stopped. */
export const BOT_SCOPES = ['leads:write', 'availability:read', 'alerts:write', 'route:decide', 'leads:read', 'handovers:write', 'messages:write', 'quotes:write', 'settings:read', 'calls:write', 'calls:read', 'marketing:write'];

/** Whole seconds a token lives (BOT_TOKEN_TTL_SECONDS, 60 to 3600). */
export const tokenTtlSeconds = (env = process.env) => {
  const n = Math.floor(Number(env.BOT_TOKEN_TTL_SECONDS));
  return Number.isFinite(n) && n >= 60 && n <= 3600 ? n : BOT_TOKEN_TTL_DEFAULT;
};

/** Checks the scopes asked for: { ok, scopes, errors }. At least one, each known, no repeats. */
export const validateScopes = (scopes) => {
  if (!Array.isArray(scopes) || !scopes.length) return { ok: false, scopes: [], errors: [`Give at least one scope (${BOT_SCOPES.join(', ')}).`] };
  const unknown = scopes.filter((s) => !BOT_SCOPES.includes(s));
  if (unknown.length) return { ok: false, scopes: [], errors: [`Unknown scope: ${unknown.join(', ')}. Use ${BOT_SCOPES.join(', ')}.`] };
  return { ok: true, scopes: [...new Set(scopes)], errors: [] };
};

export const hasScope = (client, scope) => Array.isArray(client?.scopes) && client.scopes.includes(scope);

/** A new secret: 32 random bytes, shown once to the admin; only its hash is stored. */
export const generateSecret = () => `nzb_${crypto.randomBytes(32).toString('hex')}`;

export const signBotToken = (clientId, secret, ttlSeconds) => jwt.sign({ typ: BOT_TOKEN_TYPE, cid: String(clientId) }, secret, { expiresIn: ttlSeconds });

/** The client id inside a valid bot token, or null (wrong type, expired, forged, a staff token). */
export const readBotToken = (token, secret) => {
  try {
    const d = jwt.verify(String(token ?? ''), secret);
    return d.typ === BOT_TOKEN_TYPE && typeof d.cid === 'string' && d.cid ? d.cid : null;
  } catch {
    return null;
  }
};

export const bearerOf = (req) => {
  const h = req?.headers?.authorization ?? '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
};
