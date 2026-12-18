import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import Course from '../models/Course.js';
import Employee from '../models/Employee.js';
import TrainingAssignment from '../models/TrainingAssignment.js';
import LearningPath from '../models/LearningPath.js';
import PortfolioItem from '../models/PortfolioItem.js';
import { notifyTrainingsAssigned, notifyTrainingSubmitted } from '../services/trainingNotify.js';
import { sendTrainingsAssignedWhatsApp, sendTrainersAssignedWhatsApp, resendTrainingWhatsApp, resendTrainerWhatsApp } from '../services/trainingWhatsApp.js';
import { isOwnSession, isOwnTraining, photosLocked, rowForTrainer, TRAINING_CHANGED } from '../utils/myTraining.js';
import { scopeFilter, canManageEmployee, isHrWide } from '../utils/hrDeptScope.js';
import { uploadLmsImage, uploadLmsPresentation, destroyLmsFile, isOurLmsUrl, fetchLmsFile } from '../utils/lmsMedia.js';
import { getMediaLink } from './marketingMediaController.js';
import { isArtistHead } from '../utils/allocationAccess.js';
import { youtubeVideoId } from '../utils/youtubeLink.js';

// Training & LMS (2026-12-04): course files, the training assignment sheet and
// learning paths. HR (the `lms` keys, HR-wide) runs it; a department head for
// their own staff; the trainer moves their own trainings along; a trainee only
// sees theirs.
// 2026-12-14: the Artist Head assigns most trainings — they assign, run,
// remove and report on trainings for any staff member, but the course
// catalogue and learning paths stay with HR.

const HR_KEYS = ['lms'];
const idOk = (v) => mongoose.Types.ObjectId.isValid(String(v || ''));
const myEmp = (req) => String(req.user?.employeeId || '');

const canManage = (user) => {
  const role = String(user?.role || '').toLowerCase();
  if (role === 'admin' || role === 'manager' || role === 'hr') return true;
  if (user?.isDepartmentHead) return true;
  if (isArtistHead(user)) return true;
  const perms = user?.permissions || [];
  return perms.includes('lms') || perms.includes('staff');
};
const assertHrWide = async (req, res) => {
  if (!(canManage(req.user) && (await isHrWide(req, HR_KEYS)))) {
    res.status(403);
    throw new Error('Only HR can manage the course catalogue');
  }
};

// ── Course files ─────────────────────────────────────────────────────────────

const courseOr404 = async (req, res) => {
  const c = await Course.findById(req.params.id);
  if (!c) { res.status(404); throw new Error('Course not found'); }
  return c;
};

// POST /lms/courses/:id/cover (image)
const uploadCourseCover = asyncHandler(async (req, res) => {
  await assertHrWide(req, res);
  const c = await courseOr404(req, res);
  let url;
  try {
    url = await uploadLmsImage(req.file, 'covers');
  } catch (err) {
    console.warn('[LMS] cover upload failed:', err?.message || err);
    res.status(502); throw new Error('The photo could not be uploaded. Please try again.');
  }
  const old = c.coverUrl;
  c.coverUrl = url;
  await c.save();
  if (old && old !== url) await destroyLmsFile(old);
  res.json(c);
});

// POST /lms/courses/:id/presentation (PDF / PPT / PPTX)
const uploadCoursePresentation = asyncHandler(async (req, res) => {
  await assertHrWide(req, res);
  const c = await courseOr404(req, res);
  let stored;
  try {
    stored = await uploadLmsPresentation(req.file);
  } catch (err) {
    console.warn('[LMS] presentation upload failed:', err?.message || err);
    res.status(502); throw new Error('The file could not be uploaded. Please try again.');
  }
  const old = c.presentationUrl;
  c.presentationUrl = stored.url;
  c.presentationName = stored.name;
  await c.save();
  if (old && old !== stored.url) await destroyLmsFile(old);
  res.json(c);
});

// DELETE /lms/courses/:id/presentation
const removeCoursePresentation = asyncHandler(async (req, res) => {
  await assertHrWide(req, res);
  const c = await courseOr404(req, res);
  const old = c.presentationUrl;
  c.presentationUrl = '';
  c.presentationName = '';
  await c.save();
  if (old) await destroyLmsFile(old);
  res.json(c);
});

const MIME = { pdf: 'application/pdf', ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };

// GET /lms/courses/:id/presentation[?token=] — PDFs open in the browser, PPT/PPTX download.
const openCoursePresentation = asyncHandler(async (req, res) => {
  const c = await Course.findById(req.params.id).select('presentationUrl presentationName title').lean();
  if (!c?.presentationUrl || !isOurLmsUrl(c.presentationUrl)) {
    res.status(404); throw new Error('No presentation uploaded for this course');
  }
  let upstream;
  try {
    upstream = await fetchLmsFile(c.presentationUrl);
  } catch (err) {
    res.status(502); throw new Error('The file could not be loaded. Please try again.');
  }
  if (!upstream.ok) { res.status(502); throw new Error(`The file could not be loaded (HTTP ${upstream.status}).`); }
  const buf = Buffer.from(await upstream.arrayBuffer());
  const name = String(c.presentationName || `${c.title}.pdf`).replace(/["\\\r\n]/g, '_');
  const ext = name.split('.').pop().toLowerCase();
  const inline = ext === 'pdf' && String(req.query.download || '') !== '1';
  res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.setHeader('Content-Length', buf.length);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.end(buf);
});

// GET /lms/courses/:id/modules/:index/video[?probe=1] — a module's Dropbox video for the player
// (2026-12-04). Same answer as the Creative Portfolio's /marketing/media/link (a signed stream
// token, a direct Dropbox link when the file is in the connected Dropbox, or why Dropbox refuses),
// but only ever for a link saved on a course, so any signed-in staff member may ask.
const getModuleVideo = asyncHandler(async (req, res) => {
  const c = idOk(req.params.id) ? await Course.findById(req.params.id).select('modules').lean() : null;
  const m = c?.modules?.[Number(req.params.index)];
  if (!m || !m.videoUrl) { res.status(404); throw new Error('This module has no video'); }
  // A YouTube video plays in YouTube's own player in the app — only its id is sent (2026-12-17).
  const yt = youtubeVideoId(m.videoUrl);
  if (yt) return res.json({ ok: true, kind: 'youtube', youtubeId: yt });
  req.query = { url: m.videoUrl, ...(String(req.query?.probe || '') === '1' ? { probe: '1' } : {}) };
  await getMediaLink(req, res);
});

// ── Training assignments ────────────────────────────────────────────────────

const NEXT = { assigned: 'in_training', in_training: 'submitted', submitted: 'approved' };
const TRAINER_NOT_TRAINEE = 'The trainer can’t also be one of the trainees — choose another trainer';

/// May assign / manage trainings of this employee: the Artist Head (anyone),
/// HR, or a department head for their own staff.
const mayTrain = async (req, employeeId) =>
  isArtistHead(req.user) || (canManage(req.user) && (await canManageEmployee(req, employeeId, HR_KEYS)));

/// HR / Artist Head / dept head in scope of the trainee, or the trainer of this row.
const mayRun = async (req, row) => {
  if (myEmp(req) && String(row.trainerId) === myEmp(req)) return true;
  return mayTrain(req, row.traineeId);
};
/// Approve a submitted training, or send one back: HR / a head over the trainee / the Artist Head — never the trainer of this session
/// (2026-12-08: she runs it from My Training; a fellow artist is not its quality check), never its trainee (2026-12-17: not even HR or a
/// head approves her own training). 2026-12-17: the Artist Head approves any — an artist flagged as head too, as mayTrain lets her run it.
const mayApprove = async (req, row) => {
  if (isOwnSession(row, myEmp(req)) || isOwnTraining(row, myEmp(req))) return false;
  return isArtistHead(req.user) || (canManage(req.user) && (await canManageEmployee(req, row.traineeId, HR_KEYS)));
};
/// Why [mayApprove] said no — [does]: 'approves' / 'sends back'.
const notYours = (req, row, does) =>
  isOwnTraining(row, myEmp(req))
    ? `HR or the Artist Head ${does} your training — not you`
    : does === 'approves'
      ? 'HR or the Artist Head approves a training — never the trainer of that session'
      : 'HR or the Artist Head sends a training back — never its trainer';
/// [row] as the caller gets it: whole — unless she is only its trainer (not its trainee, not HR / a head over the trainee); then without
/// the rejected work it answers, and its note without whose work that was (2026-12-17: a fellow artist is not told).
const viewFor = async (req, row) => {
  const me = myEmp(req);
  if (!isOwnSession(row, me) || isOwnTraining(row, me) || (await mayTrain(req, row.traineeId))) return row;
  return rowForTrainer(row);
};
/// The step the caller saw ({ from } in the body; an old app sends none) is not where the training is now → 409 (2026-12-17).
const assertFrom = (req, res, row) => {
  const from = req.body?.from;
  if (from == null || from === '') return;
  if (String(from) !== row.status) { res.status(409); throw new Error(TRAINING_CHANGED); }
};
const rowOr404 = async (req, res) => {
  if (!idOk(req.params.id)) { res.status(404); throw new Error('Training not found'); }
  const row = await TrainingAssignment.findById(req.params.id);
  if (!row) { res.status(404); throw new Error('Training not found'); }
  return row;
};

// GET /lms/training — HR: everyone in scope; others: trainings they give or take.
const getTrainings = asyncHandler(async (req, res) => {
  let filter;
  if (isArtistHead(req.user)) {
    filter = {};
  } else if (canManage(req.user)) {
    const scope = await scopeFilter(req, HR_KEYS, 'traineeId');
    filter = myEmp(req) && Object.keys(scope).length ? { $or: [scope, { trainerId: myEmp(req) }] } : scope;
  } else if (myEmp(req)) {
    filter = { $or: [{ traineeId: myEmp(req) }, { trainerId: myEmp(req) }] };
  } else {
    return res.json([]);
  }
  const rows = await TrainingAssignment.find(filter).sort({ date: -1, time: -1 }).limit(1000).lean();
  res.json(await Promise.all(rows.map((r) => viewFor(req, r))));
});

// POST /lms/training { courseId, trainerId, traineeIds: [], date, time, notes?, portfolioItemId? (the rejected work it answers) }
const createTrainings = asyncHandler(async (req, res) => {
  if (!canManage(req.user)) { res.status(403); throw new Error('Not allowed to assign training'); }
  const b = req.body || {};
  const traineeIds = [...new Set((Array.isArray(b.traineeIds) ? b.traineeIds : []).map(String))].filter(idOk);
  if (!idOk(b.courseId) || !idOk(b.trainerId)) { res.status(400); throw new Error('Choose a course and a trainer'); }
  if (!traineeIds.length) { res.status(400); throw new Error('Choose at least one trainee'); }
  if (traineeIds.length > 200) { res.status(400); throw new Error('At most 200 trainees at a time'); }
  // 2026-12-17: she would run — and send for approval — her own training
  if (traineeIds.includes(String(b.trainerId))) { res.status(400); throw new Error(TRAINER_NOT_TRAINEE); }
  const date = b.date ? new Date(b.date) : null;
  if (!date || Number.isNaN(date.getTime())) { res.status(400); throw new Error('Choose a date'); }
  const time = /^\d{1,2}:\d{2}$/.test(String(b.time || '')) ? String(b.time) : '';
  // Artist Training (2026-12-08): assigned from a rejected photo / video — kept on the training so the trainee sees why
  let portfolioItemId = null;
  if (b.portfolioItemId) {
    if (!idOk(b.portfolioItemId) || !(await PortfolioItem.exists({ _id: b.portfolioItemId, status: 'rejected' }))) {
      res.status(400); throw new Error('That rejected photo or video was not found');
    }
    portfolioItemId = b.portfolioItemId;
  }

  const [course, trainer, trainees] = await Promise.all([
    Course.findById(b.courseId).select('title subject').lean(),
    Employee.findById(b.trainerId).select('name').lean(),
    Employee.find({ _id: { $in: traineeIds } }).select('name').lean(),
  ]);
  if (!course) { res.status(404); throw new Error('Course not found'); }
  if (!trainer) { res.status(404); throw new Error('Trainer not found'); }
  for (const t of trainees) {
    if (!(await mayTrain(req, t._id))) {
      res.status(403); throw new Error(`${t.name} is not in your department`);
    }
  }
  const docs = trainees.map((t) => ({
    courseId: course._id,
    courseTitle: course.title,
    subject: course.subject || '',
    trainerId: trainer._id,
    trainerName: trainer.name,
    traineeId: t._id,
    traineeName: t.name,
    date,
    time,
    notes: String(b.notes || '').trim().slice(0, 1000),
    portfolioItemId,
    createdBy: req.user?._id || null,
  }));
  const rows = await TrainingAssignment.insertMany(docs);
  await notifyTrainingsAssigned(rows, { actor: req.user }); // the trainee(s) and the trainer are told (2026-12-08)
  void sendTrainingsAssignedWhatsApp(rows, { actor: req.user }); // 2026-12-17: WhatsApp to each trainee, after the reply; off unless TRAINING_WHATSAPP_ENABLED
  void sendTrainersAssignedWhatsApp(rows, { actor: req.user }); // …and one to the trainer; off unless TRAINING_TRAINER_WHATSAPP_ENABLED
  res.status(201).json({ message: `Training assigned to ${rows.length} trainee${rows.length === 1 ? '' : 's'}`, rows });
});

// POST /lms/training/:id/advance { from? } — next step; Submitted needs at least one result photo.
// 2026-12-17: [from] is the step the caller saw. A stale button (a Start on a training already submitted) or a double tap used to move
// it on regardless — approved without anyone seeing the photos, or a step skipped. Now it is 409 when the training is not at [from], and
// the step is written only if it is still where it was read (an old app, sending no [from], gets that guard too).
const advanceTraining = asyncHandler(async (req, res) => {
  const row = await rowOr404(req, res);
  if (!(await mayRun(req, row))) { res.status(403); throw new Error('Only the trainer or HR can update this training'); }
  assertFrom(req, res, row);
  const next = NEXT[row.status];
  if (!next) { res.status(400); throw new Error('This training is already approved'); }
  if (next === 'submitted' && !(row.photos || []).length) {
    res.status(400); throw new Error('Upload at least one result photo first');
  }
  if (next === 'approved' && !(await mayApprove(req, row))) {
    res.status(403); throw new Error(notYours(req, row, 'approves'));
  }
  const set = { status: next };
  if (next === 'approved') {
    set.approvedByName = String(req.user?.name || '');
    set.approvedAt = new Date();
  }
  const done = await TrainingAssignment.findOneAndUpdate(
    { _id: row._id, status: row.status, ...(next === 'submitted' ? { 'photos.0': { $exists: true } } : {}) },
    { $set: set },
    { new: true },
  );
  if (!done) { res.status(409); throw new Error(TRAINING_CHANGED); }
  if (next === 'submitted') await notifyTrainingSubmitted(done, { actor: req.user }); // HR: one to approve
  res.json(await viewFor(req, done));
});

// POST /lms/training/:id/whatsapp — send the "training assigned" WhatsApp again (e.g. after the number was fixed on the profile).
const resendWhatsApp = asyncHandler(async (req, res) => {
  const row = await rowOr404(req, res);
  if (!(await mayTrain(req, row.traineeId))) { res.status(403); throw new Error('Only HR or the Artist Head can resend this'); }
  const out = await resendTrainingWhatsApp({ row, user: req.user });
  res.status(out.status).json(out.body);
});

// POST /lms/training/:id/whatsapp-trainer — the trainer's "training assigned" WhatsApp again (names every trainee of that course + slot).
const resendTrainerWhatsAppRoute = asyncHandler(async (req, res) => {
  const row = await rowOr404(req, res);
  if (!(await mayTrain(req, row.traineeId))) { res.status(403); throw new Error('Only HR or the Artist Head can resend this'); }
  const out = await resendTrainerWhatsApp({ row, user: req.user });
  res.status(out.status).json(out.body);
});

// POST /lms/training/:id/reopen { from? } — back to In training (e.g. the practical needs redoing). [from] as for advance (2026-12-17).
const reopenTraining = asyncHandler(async (req, res) => {
  const row = await rowOr404(req, res);
  if (!(await mayApprove(req, row))) { res.status(403); throw new Error(notYours(req, row, 'sends back')); }
  assertFrom(req, res, row);
  if (!['submitted', 'approved'].includes(row.status)) { res.status(400); throw new Error('Only a submitted or approved training can be reopened'); }
  const done = await TrainingAssignment.findOneAndUpdate(
    { _id: row._id, status: row.status },
    { $set: { status: 'in_training', approvedByName: '', approvedAt: null } },
    { new: true },
  );
  if (!done) { res.status(409); throw new Error(TRAINING_CHANGED); }
  res.json(await viewFor(req, done));
});

// POST /lms/training/:id/photos (image) — a practical result photo. Only while In training (2026-12-17: once it is sent for approval
// the photos are what HR / the Artist Head approves — they can't change under them; send it back to redo).
const addTrainingPhoto = asyncHandler(async (req, res) => {
  const row = await rowOr404(req, res);
  if (!(await mayRun(req, row))) { res.status(403); throw new Error('Only the trainer or HR can add result photos'); }
  const locked = photosLocked(row.status);
  if (locked) { res.status(409); throw new Error(locked); }
  if ((row.photos || []).length >= 20) { res.status(400); throw new Error('At most 20 photos per training'); }
  let url;
  try {
    url = await uploadLmsImage(req.file, 'results');
  } catch (err) {
    console.warn('[LMS] result photo upload failed:', err?.message || err);
    res.status(502); throw new Error('The photo could not be uploaded. Please try again.');
  }
  // still In training (it may have been submitted while the photo went up), still room
  const done = await TrainingAssignment.findOneAndUpdate(
    { _id: row._id, status: 'in_training', 'photos.19': { $exists: false } },
    { $push: { photos: { url, uploadedAt: new Date(), byName: String(req.user?.name || '') } } },
    { new: true },
  );
  if (!done) {
    await destroyLmsFile(url);
    res.status(409); throw new Error(TRAINING_CHANGED);
  }
  res.json(await viewFor(req, done));
});

// DELETE /lms/training/:id/photos { url } — only while In training (2026-12-17).
const removeTrainingPhoto = asyncHandler(async (req, res) => {
  const row = await rowOr404(req, res);
  if (!(await mayRun(req, row))) { res.status(403); throw new Error('Only the trainer or HR can remove result photos'); }
  const locked = photosLocked(row.status);
  if (locked) { res.status(409); throw new Error(locked); }
  const url = String(req.body?.url || req.query?.url || '');
  if (!(row.photos || []).some((p) => p.url === url)) { res.status(404); throw new Error('Photo not found'); }
  const done = await TrainingAssignment.findOneAndUpdate(
    { _id: row._id, status: 'in_training', 'photos.url': url },
    { $pull: { photos: { url } } },
    { new: true },
  );
  if (!done) { res.status(409); throw new Error(TRAINING_CHANGED); }
  await destroyLmsFile(url);
  res.json(await viewFor(req, done));
});

// DELETE /lms/training/:id
const deleteTraining = asyncHandler(async (req, res) => {
  const row = await rowOr404(req, res);
  if (!(await mayTrain(req, row.traineeId))) {
    res.status(403); throw new Error('Only HR or the Artist Head can delete a training');
  }
  await row.deleteOne();
  for (const p of row.photos || []) await destroyLmsFile(p.url);
  res.json({ message: 'Training removed', id: req.params.id });
});

// ── Learning paths ──────────────────────────────────────────────────────────

const cleanPath = async (b, res) => {
  const title = String(b.title || '').trim().slice(0, 120);
  if (!title) { res.status(400); throw new Error('Give the path a title'); }
  const courseIds = [...new Set((Array.isArray(b.courseIds) ? b.courseIds : []).map(String))].filter(idOk);
  if (!courseIds.length) { res.status(400); throw new Error('Add at least one course to the path'); }
  const found = await Course.countDocuments({ _id: { $in: courseIds } });
  if (found !== courseIds.length) { res.status(400); throw new Error('A course in this path no longer exists'); }
  return { title, role: String(b.role || '').trim().slice(0, 120), description: String(b.description || '').trim().slice(0, 1000), courseIds };
};

const getPaths = asyncHandler(async (req, res) => {
  res.json(await LearningPath.find({}).sort({ title: 1 }).lean());
});
const createPath = asyncHandler(async (req, res) => {
  await assertHrWide(req, res);
  const row = await LearningPath.create({ ...(await cleanPath(req.body || {}, res)), createdBy: req.user?._id || null });
  res.status(201).json(row);
});
const updatePath = asyncHandler(async (req, res) => {
  await assertHrWide(req, res);
  const row = idOk(req.params.id) ? await LearningPath.findById(req.params.id) : null;
  if (!row) { res.status(404); throw new Error('Learning path not found'); }
  Object.assign(row, await cleanPath(req.body || {}, res));
  await row.save();
  res.json(row);
});
const deletePath = asyncHandler(async (req, res) => {
  await assertHrWide(req, res);
  const row = idOk(req.params.id) ? await LearningPath.findByIdAndDelete(req.params.id) : null;
  if (!row) { res.status(404); throw new Error('Learning path not found'); }
  res.json({ message: 'Learning path removed', id: req.params.id });
});

// POST /lms/paths/:id/assign { traineeIds, trainerId, date, time } — one training per
// course of the path, on consecutive days from `date`.
const assignPath = asyncHandler(async (req, res) => {
  if (!canManage(req.user)) { res.status(403); throw new Error('Not allowed to assign training'); }
  const path = idOk(req.params.id) ? await LearningPath.findById(req.params.id).lean() : null;
  if (!path) { res.status(404); throw new Error('Learning path not found'); }
  const b = req.body || {};
  const traineeIds = [...new Set((Array.isArray(b.traineeIds) ? b.traineeIds : []).map(String))].filter(idOk);
  if (!traineeIds.length || !idOk(b.trainerId)) { res.status(400); throw new Error('Choose a trainer and at least one trainee'); }
  if (traineeIds.includes(String(b.trainerId))) { res.status(400); throw new Error(TRAINER_NOT_TRAINEE); } // as for one course (2026-12-17)
  const start = b.date ? new Date(b.date) : null;
  if (!start || Number.isNaN(start.getTime())) { res.status(400); throw new Error('Choose a start date'); }
  const time = /^\d{1,2}:\d{2}$/.test(String(b.time || '')) ? String(b.time) : '';
  const [courses, trainer, trainees] = await Promise.all([
    Course.find({ _id: { $in: path.courseIds } }).select('title subject').lean(),
    Employee.findById(b.trainerId).select('name').lean(),
    Employee.find({ _id: { $in: traineeIds } }).select('name').lean(),
  ]);
  if (!trainer) { res.status(404); throw new Error('Trainer not found'); }
  for (const t of trainees) {
    if (!(await mayTrain(req, t._id))) { res.status(403); throw new Error(`${t.name} is not in your department`); }
  }
  const byId = new Map(courses.map((c) => [String(c._id), c]));
  const ordered = path.courseIds.map((id) => byId.get(String(id))).filter(Boolean);
  const docs = [];
  for (const t of trainees) {
    ordered.forEach((c, i) => {
      const date = new Date(start);
      date.setDate(date.getDate() + i);
      docs.push({
        courseId: c._id, courseTitle: c.title, subject: c.subject || '',
        trainerId: trainer._id, trainerName: trainer.name,
        traineeId: t._id, traineeName: t.name,
        date, time, pathId: path._id, createdBy: req.user?._id || null,
      });
    });
  }
  const rows = await TrainingAssignment.insertMany(docs);
  await notifyTrainingsAssigned(rows, { actor: req.user, pathTitle: path.title }); // one notice per trainee / trainer (2026-12-08)
  void sendTrainingsAssignedWhatsApp(rows, { actor: req.user }); // 2026-12-17
  void sendTrainersAssignedWhatsApp(rows, { actor: req.user });
  res.status(201).json({ message: `${path.title}: ${rows.length} training${rows.length === 1 ? '' : 's'} assigned`, rows });
});

export {
  getModuleVideo,
  uploadCourseCover,
  uploadCoursePresentation,
  removeCoursePresentation,
  openCoursePresentation,
  getTrainings,
  createTrainings,
  advanceTraining,
  resendWhatsApp,
  resendTrainerWhatsAppRoute,
  reopenTraining,
  addTrainingPhoto,
  removeTrainingPhoto,
  deleteTraining,
  getPaths,
  createPath,
  updatePath,
  deletePath,
  assignPath,
};
