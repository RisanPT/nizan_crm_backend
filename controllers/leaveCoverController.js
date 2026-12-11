import asyncHandler from 'express-async-handler';
import { AllocationRefusal } from '../services/artistAllocation.js';
import { assignCover, closeCase, coverCandidates, coverReport, coverSummary, fleetChecked, fleetList, listCases, markClientTold, myCover } from '../services/leaveCover.js';

// /api/leave-cover — works that need another artist because hers is on leave (services/leaveCover.js). Refusals carry the server's
// words and a code (ARTIST_CONFLICT → the app asks "assign anyway?"; COVER_CLOSED / BOOKING_CHANGED → refresh).

const run = (fn) =>
  asyncHandler(async (req, res) => {
    try {
      await fn(req, res);
    } catch (e) {
      if (!(e instanceof AllocationRefusal)) throw e;
      res.status(e.status).json({ message: e.message, code: e.code, ...e.extra });
    }
  });

// GET /api/leave-cover?status=open|done
export const getCases = run(async (req, res) => {
  res.json(await listCases({ user: req.user, status: req.query.status === 'done' ? 'done' : 'open' }));
});

// GET /api/leave-cover/summary — the banner on the Allocation Board and the Artist Head's dashboard
export const getSummary = run(async (req, res) => {
  res.json(await coverSummary(req.user));
});

// GET /api/leave-cover/mine — the signed-in artist's emergency leaves still running (My Works)
export const getMine = run(async (req, res) => {
  res.json(await myCover(req.user));
});

// GET /api/leave-cover/:id/candidates
export const getCandidates = run(async (req, res) => {
  res.json(await coverCandidates(req.params.id, req.user));
});

// POST /api/leave-cover/:id/assign { employeeId } (+ X-Confirm-Artist-Conflict: 1 to assign past a clash)
export const postAssign = run(async (req, res) => {
  const confirmConflicts = String(req.get('x-confirm-artist-conflict') ?? '') === '1' || req.body?.confirmConflicts === true;
  res.json(await assignCover({ caseId: req.params.id, employeeId: req.body?.employeeId, user: req.user, confirmConflicts }));
});

// POST /api/leave-cover/:id/close { note }
export const postClose = run(async (req, res) => {
  res.json({ case: await closeCase({ caseId: req.params.id, note: req.body?.note, user: req.user }) });
});

// POST /api/leave-cover/:id/client-told — the client was told of the new artist (from the person's own WhatsApp)
export const postClientTold = run(async (req, res) => {
  res.json({ case: await markClientTold({ caseId: req.params.id, user: req.user }) });
});

// GET /api/leave-cover/fleet — works with a driver / vehicle whose artist is on leave or changed (Fleet → Assignments)
export const getFleet = run(async (req, res) => {
  res.json(await fleetList(req.user));
});

// POST /api/leave-cover/:id/fleet-checked
export const postFleetChecked = run(async (req, res) => {
  res.json({ case: await fleetChecked({ caseId: req.params.id, user: req.user }) });
});

// GET /api/leave-cover/report?from=YYYY-MM-DD&to=YYYY-MM-DD — emergency leaves per artist, with how the works went
export const getReport = run(async (req, res) => {
  res.json(await coverReport({ from: String(req.query.from ?? ''), to: String(req.query.to ?? ''), user: req.user }));
});
