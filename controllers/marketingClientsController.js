// GET /api/marketing/clients — the Marketing team's client list with the review form answers (utils/marketingClients.js).
// Marketing roles only (the Campaigns hub's gate); phones and emails stay masked unless the client agreed to be contacted.
import asyncHandler from 'express-async-handler';
import { canManageMarketing } from './contentController.js';
import { toDateStr } from './marketingEodController.js';
import { cleanClientsQuery } from '../utils/marketingClients.js';
import { marketingClients } from '../services/marketingClients.js';

export const getClients = asyncHandler(async (req, res) => {
  if (!(await canManageMarketing(req.user))) return res.status(403).json({ message: 'Only the Marketing team can open this.' });
  const q = cleanClientsQuery(req.query, toDateStr());
  if (!q.ok) return res.status(400).json({ message: q.message, field: q.field });
  res.json(await marketingClients(q.value));
});
