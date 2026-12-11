// My Training (2026-12-08): GET /api/lms/training/mine — the signed-in employee's own trainings (an artist's above all: what was set,
// when, with whom, why), and the open ones they give as the trainer. Every signed-in staff member; only ever their own.
import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import { myTraining } from '../services/myTraining.js';

export const getMyTraining = asyncHandler(async (req, res) => {
  const me = String(req.user?.employeeId?._id ?? req.user?.employeeId ?? '');
  if (!mongoose.isValidObjectId(me)) {
    return res.json({ linked: false, today: '', taking: { open: [], done: [] }, giving: [], orientations: [], counts: { open: 0, done: 0, giving: 0, orientations: 0 } });
  }
  res.json({ linked: true, ...(await myTraining(me)) });
});
