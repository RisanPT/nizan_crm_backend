import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import { artistTraining, artistTrainingPerson } from '../services/artistTraining.js';
import { artistTrainingScope } from '../utils/artistTrainingAccess.js';
import { MEDIA_TYPES } from '../utils/artistTraining.js';
import { ITEM_REJECTION_REASONS } from '../utils/portfolioRejection.js';
import { isDay, todayIst, addDays } from '../utils/istDate.js';

// HRMS → Artist Training (the user, 2026-12-08: "separate the training screen of artist training — when a portfolio video is added to
// the rejected category, that artist and assistant and their details show, with the video"). Every photo / video the Creative Director
// or the Artist Head kept out of the gallery as Rejected (for training), the artists and assistants on it, their details and whether
// each has had a training since (models/TrainingAssignment.js — HR assigns one with POST /api/lms/training). HR company-wide and the
// Artist Head see everyone's work, a department head their own people's (utils/artistTrainingAccess.js).

const bad = (res, message, status = 400) => {
  res.status(status);
  throw new Error(message);
};

/** ?from=&to= — the last 90 days when not given; at most two years. */
const period = (req, res) => {
  const today = todayIst();
  const to = req.query.to ?? today;
  const from = req.query.from ?? addDays(to, -89);
  if (!isDay(from) || !isDay(to)) bad(res, 'Pick the days as YYYY-MM-DD.');
  if (from > to) bad(res, 'The start day is after the end day.');
  if (addDays(from, 731) <= to) bad(res, 'Pick at most two years at a time.');
  return { from, to, today };
};

const scopeOr403 = async (req, res) => {
  const scope = await artistTrainingScope(req);
  if (!scope) bad(res, "Artist Training is for HR, the Artist Head and the artists' department head.", 403);
  return scope;
};

/** ?type=video|image &reason=<key> &person=<employee id> &untrained=1 — the list's filters (the figures ignore them). */
const filterOf = (req, res) => {
  const type = String(req.query.type ?? '');
  const reason = String(req.query.reason ?? '');
  const person = String(req.query.person ?? '');
  if (type && !MEDIA_TYPES.includes(type)) bad(res, 'The type is video or image.');
  if (reason && !ITEM_REJECTION_REASONS.some((r) => r.key === reason)) bad(res, 'That reason is not one of the rejection reasons.');
  if (person && !mongoose.isValidObjectId(person)) bad(res, 'That person was not found.');
  return { type, reason, person, untrained: req.query.untrained === '1' || req.query.untrained === 'true' };
};

/**
 * GET /api/lms/artist-training?from=&to=&type=&reason=&person=&untrained= — the period's rejected photos / videos (newest first), each
 * with the artists and assistants on it, their details and their training since; the figures, the reasons and the people.
 */
export const getArtistTraining = asyncHandler(async (req, res) => {
  const scope = await scopeOr403(req, res);
  const { from, to, today } = period(req, res);
  const filter = filterOf(req, res);
  const out = await artistTraining({ from, to, ids: scope.all ? null : scope.ids, filter });
  res.json({ from, to, today, ...out, reasonList: ITEM_REJECTION_REASONS.map(({ key, label }) => ({ key, label })) });
});

/** GET /api/lms/artist-training/person/:employeeId?from=&to= — one artist / assistant: her details, rejected work, trainings. */
export const getArtistTrainingPerson = asyncHandler(async (req, res) => {
  const scope = await scopeOr403(req, res);
  const id = String(req.params.employeeId ?? '');
  if (!mongoose.isValidObjectId(id)) bad(res, 'That person was not found.', 404);
  if (!scope.all && !scope.ids.includes(id)) bad(res, 'This person is not in your department.', 403);
  const { from, to, today } = period(req, res);
  // co-workers outside her department: name and role only (audit 2026-12-17)
  const out = await artistTrainingPerson({ employeeId: id, from, to, today, ids: scope.all ? null : scope.ids });
  if (!out) bad(res, 'That person was not found.', 404);
  res.json({ from, to, today, ...out });
});
