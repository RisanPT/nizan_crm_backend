import asyncHandler from 'express-async-handler';
import { isLeadership } from '../utils/leadership.js';
import { OUTPUT_STATES } from '../utils/shootPosting.js';
import { answerOutput, outputsList } from '../services/shootPosting.js';
import { canManageCreative } from './marketingEodController.js';

// Ready to post → Shoot outputs (2026-12-17): the approved outputs of shoots, for Marketing to post on Instagram. Behind the Portfolio
// guard (routes/marketingPortfolioRoutes.js); leadership reads, never answers.
const bad = (res, message, status = 400) => {
  res.status(status);
  throw new Error(message);
};

// @route GET /outputs?state=ready|posted|skipped|expired&page=&brand=
export const getOutputs = asyncHandler(async (req, res) => {
  const state = String(req.query.state ?? 'ready');
  if (!OUTPUT_STATES.includes(state)) bad(res, 'Choose To post, Posted, Not posting or Rights ended.');
  const page = Math.max(1, Math.min(200, Number.parseInt(String(req.query.page ?? '1'), 10) || 1));
  const brand = ['main', 'kerala'].includes(req.query.brand) ? req.query.brand : 'all';
  res.json(await outputsList({ state, page, brand }));
});

// @route PUT /outputs/:id/post { action: 'posted', link, day? } | { action: 'skip', note? } | { action: 'undo' }
export const setOutputPost = asyncHandler(async (req, res) => {
  if (isLeadership(req.user)) bad(res, 'Leadership sees the outputs; Marketing posts them.', 403);
  const r = await answerOutput(req.params.id, req.body ?? {}, req.user, { isManager: canManageCreative(req.user) });
  if (!r.ok) return res.status(r.code ?? 400).json({ message: r.message, reasons: r.reasons ?? [] });
  res.json(r.view);
});
