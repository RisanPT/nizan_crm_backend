import { createBotClient, disableBotClient, listBotClients } from '../services/agentBotClients.js';
import { recordAudit } from '../services/agentAudit.js';
import { ipOf, staffActor } from '../utils/agentAudit.js';

const refuse = (res, r) => res.status(r.status ?? 400).json({ message: r.errors.join(' '), errors: r.errors });

// @route GET /api/agent-bot-clients (admin) — { items: [client] }; the secret is never returned again.
export const getClients = async (req, res) => {
  res.json(await listBotClients());
};

// @route POST /api/agent-bot-clients (admin) — body { name, scopes: ['leads:write', ...] }; returns { client, secret } with the secret ONCE.
export const addClient = async (req, res) => {
  const r = await createBotClient(req.body ?? {}, req.user);
  await recordAudit({
    ...staffActor(req.user),
    action: 'bot_client.create',
    targetType: 'bot_client',
    targetId: r.ok ? r.client.id : '',
    summary: r.ok ? `Created bot client "${r.client.name}" with scopes ${r.client.scopes.join(', ')}` : `Refused: ${r.errors.join(' ')}`,
    result: r.ok ? 'ok' : 'refused',
    ip: ipOf(req),
  });
  if (!r.ok) return refuse(res, r);
  res.set('Cache-Control', 'no-store');
  return res.status(201).json({ client: r.client, secret: r.secret });
};

// @route POST /api/agent-bot-clients/:id/disable (admin) — switches the client off at once.
export const disableClient = async (req, res) => {
  const r = await disableBotClient(req.params.id, req.user);
  await recordAudit({
    ...staffActor(req.user),
    action: 'bot_client.disable',
    targetType: 'bot_client',
    targetId: String(req.params.id ?? ''),
    summary: r.ok ? `Disabled bot client "${r.client.name}"${r.alreadyDisabled ? ' (it was already disabled)' : ''}` : `Refused: ${r.errors.join(' ')}`,
    result: r.ok ? 'ok' : 'refused',
    ip: ipOf(req),
  });
  return r.ok ? res.json({ client: r.client }) : refuse(res, r);
};
