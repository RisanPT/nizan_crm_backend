// Bot clients — the database side (the rules: utils/botAuth.js).
//  • createBotClient: makes the client and its secret; only the bcrypt hash is stored, and the secret is returned this once.
//  • loginBot: checks the secret and issues a short-lived token (type 'bot'). The same answer for an unknown client, a wrong secret and a
//    disabled client, and a hash is always compared, so the reply does not show which client ids exist.
//  • disableBotClient: switches a client off (its tokens stop working at once: protectBot looks the client up on every call).
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import AgentBotClient from '../models/AgentBotClient.js';
import { generateSecret, signBotToken, tokenTtlSeconds, validateScopes } from '../utils/botAuth.js';

const BCRYPT_COST = 10;
let dummyHash;
const getDummyHash = async () => (dummyHash ??= await bcrypt.hash('not-a-real-secret', BCRYPT_COST));

export const toClientView = (c) => ({
  id: String(c._id),
  name: c.name,
  scopes: c.scopes ?? [],
  active: c.active !== false,
  createdAt: c.createdAt,
  createdByName: c.createdByName ?? '',
  lastLoginAt: c.lastLoginAt ?? null,
  disabledAt: c.disabledAt ?? null,
});

export const listBotClients = async () => {
  const rows = await AgentBotClient.find().sort({ createdAt: -1 }).lean();
  return { items: rows.map(toClientView) };
};

export const createBotClient = async ({ name, scopes }, user) => {
  const cleanName = String(name ?? '').trim().slice(0, 80);
  const errors = [];
  if (cleanName.length < 2) errors.push('Give the client a name.');
  const sc = validateScopes(scopes);
  errors.push(...sc.errors);
  if (errors.length) return { ok: false, status: 400, errors };
  const secret = generateSecret();
  const client = await AgentBotClient.create({
    name: cleanName,
    scopes: sc.scopes,
    secretHash: await bcrypt.hash(secret, BCRYPT_COST),
    createdBy: user?._id ?? null,
    createdByName: user?.name ?? '',
  });
  return { ok: true, client: toClientView(client), secret };
};

export const disableBotClient = async (id, user) => {
  if (!mongoose.isValidObjectId(id)) return { ok: false, status: 404, errors: ['Bot client not found.'] };
  const client = await AgentBotClient.findOneAndUpdate(
    { _id: id, active: true },
    { $set: { active: false, disabledAt: new Date(), disabledByName: user?.name ?? '' } },
    { new: true },
  );
  if (client) return { ok: true, client: toClientView(client) };
  const existing = await AgentBotClient.findById(id).lean();
  return existing ? { ok: true, client: toClientView(existing), alreadyDisabled: true } : { ok: false, status: 404, errors: ['Bot client not found.'] };
};

/** The active client of this id (without its hash), or null. */
export const findActiveBotClient = async (id) => {
  if (!mongoose.isValidObjectId(id)) return null;
  const client = await AgentBotClient.findById(id).lean();
  return client && client.active !== false ? client : null;
};

export const loginBot = async (clientId, secret) => {
  const row = mongoose.isValidObjectId(clientId) ? await AgentBotClient.findById(clientId).select('+secretHash') : null;
  const hash = row?.secretHash ?? (await getDummyHash());
  const match = typeof secret === 'string' && secret.length > 0 && (await bcrypt.compare(secret, hash));
  if (!row || !match || row.active === false) return { ok: false, client: row ? toClientView(row) : null };
  await AgentBotClient.updateOne({ _id: row._id }, { $set: { lastLoginAt: new Date() } });
  const expiresInSeconds = tokenTtlSeconds();
  return { ok: true, client: toClientView(row), token: signBotToken(row._id, process.env.JWT_SECRET, expiresInSeconds), expiresInSeconds };
};
