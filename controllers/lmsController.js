import asyncHandler from 'express-async-handler';
import Course from '../models/Course.js';
import Enrollment from '../models/Enrollment.js';
import Employee from '../models/Employee.js';
import { getHrScope, scopeFilter, canManageEmployee, assertEmployeeInScope, isHrWide } from '../utils/hrDeptScope.js';
import { escapeRegex } from '../utils/escapeRegex.js';
import TrainingAssignment from '../models/TrainingAssignment.js';
import LearningPath from '../models/LearningPath.js';
import { dropboxFileUrl } from '../utils/mediaProxy.js';
import { isYoutubeHost, youtubeVideoUrl } from '../utils/youtubeLink.js';

// Course catalogue fields added for Training & LMS (2026-12-04).
const cleanModules = (mods) => {
  const list = (Array.isArray(mods) ? mods : [])
    .map((m) => ({
      title: String(m?.title || '').trim().slice(0, 200),
      duration: String(m?.duration || '').trim().slice(0, 40),
      videoUrl: String(m?.videoUrl || '').trim().slice(0, 1000),
    }))
    .filter((m) => m.title)
    .slice(0, 60);
  // A module video is a Dropbox link to the video file itself (2026-12-04) or,
  // since 2026-12-17, a YouTube video link (saved as https://www.youtube.com/watch?v=ID).
  for (const m of list) {
    if (!m.videoUrl) continue;
    if (isYoutubeHost(m.videoUrl)) {
      const y = youtubeVideoUrl(m.videoUrl);
      if (y.error) throw `"${m.title}": ${y.error}`;
      m.videoUrl = y.url;
      continue;
    }
    const f = dropboxFileUrl(m.videoUrl);
    if (f.error) throw `"${m.title}": ${f.error === 'Only Dropbox links are played through the app.' ? 'Use a YouTube video link or a Dropbox link to the video file.' : f.error}`;
  }
  return list;
};
const catalogueFieldsOr400 = (b, res) => {
  try {
    return catalogueFields(b);
  } catch (msg) {
    res.status(400);
    throw new Error(String(msg));
  }
};
const catalogueFields = (b) => {
  const out = {};
  if (b.group !== undefined) out.group = String(b.group || 'Operations').trim().slice(0, 80) || 'Operations';
  if (b.subject !== undefined) out.subject = String(b.subject || '').trim().slice(0, 80);
  if (b.durationText !== undefined) out.durationText = String(b.durationText || '').trim().slice(0, 40);
  if (b.level !== undefined) out.level = String(b.level || '').trim().slice(0, 60);
  if (b.modules !== undefined) out.modules = cleanModules(b.modules);
  return out;
};

// Department-head scoping (owner decision 2026-11-06): course and orientation
// PLAN catalogues are company master data (HR-wide only); enrolments and
// orientation assignments are scoped to the department head's own staff.
const HR_KEYS = ['lms'];
const assertHrWide = async (req, res) => {
  if (!(await isHrWide(req, HR_KEYS))) { res.status(403); throw new Error('Only HR can manage this'); }
};

const empPopulate = { path: 'employeeId', select: 'name department' };

const canManage = (user) => {
  const role = String(user?.role || '').toLowerCase();
  if (role === 'admin' || role === 'manager' || role === 'hr') return true;
  if (user?.isDepartmentHead) return true;
  const perms = user?.permissions || [];
  return perms.includes('lms') || perms.includes('staff');
};

// ── Courses ──────────────────────────────────────────────────────────────────
const getCourses = asyncHandler(async (req, res) => {
  const filter = {};
  if (req.query.active === 'true') filter.active = true;
  const rows = await Course.find(filter).sort({ createdAt: -1 }).lean();
  res.json(rows);
});

const createCourse = asyncHandler(async (req, res) => {
  if (!canManage(req.user)) { res.status(403); throw new Error('Not allowed to manage courses'); }
  await assertHrWide(req, res); // course catalogue is company master data
  const title = String(req.body.title || '').trim();
  if (!title) { res.status(400); throw new Error('Please add a course title'); }
  const row = await Course.create({
    title,
    description: String(req.body.description || '').trim(),
    category: req.body.category || 'skills',
    department: String(req.body.department || 'Technology & Systems (IT)').trim(),
    targetRole: String(req.body.targetRole || '').trim(),
    url: String(req.body.url || '').trim(),
    durationHours: Number(req.body.durationHours) || 0,
    active: req.body.active !== false,
    ...catalogueFieldsOr400(req.body, res),
    createdBy: req.user?._id || null,
  });
  res.status(201).json(row);
});

const updateCourse = asyncHandler(async (req, res) => {
  if (!canManage(req.user)) { res.status(403); throw new Error('Not allowed to manage courses'); }
  await assertHrWide(req, res); // course catalogue is company master data
  const row = await Course.findById(req.params.id);
  if (!row) { res.status(404); throw new Error('Course not found'); }
  const b = req.body;
  if (b.title !== undefined && String(b.title).trim()) row.title = String(b.title).trim();
  if (b.description !== undefined) row.description = String(b.description).trim();
  if (b.category !== undefined) row.category = b.category;
  if (b.department !== undefined) row.department = String(b.department).trim();
  if (b.targetRole !== undefined) row.targetRole = String(b.targetRole).trim();
  if (b.url !== undefined) row.url = String(b.url).trim();
  if (b.durationHours !== undefined) row.durationHours = Number(b.durationHours) || 0;
  if (b.active !== undefined) row.active = Boolean(b.active);
  Object.assign(row, catalogueFieldsOr400(b, res));
  await row.save();
  res.json(row);
});

const deleteCourse = asyncHandler(async (req, res) => {
  if (!canManage(req.user)) { res.status(403); throw new Error('Not allowed to manage courses'); }
  await assertHrWide(req, res); // course catalogue is company master data
  const inUse = await Enrollment.countDocuments({ courseId: req.params.id });
  if (inUse > 0) { res.status(409); throw new Error(`Cannot delete: ${inUse} enrolment(s) exist`); }
  const trainings = await TrainingAssignment.countDocuments({ courseId: req.params.id });
  if (trainings > 0) { res.status(409); throw new Error(`Cannot delete: ${trainings} training(s) use this course`); }
  const paths = await LearningPath.countDocuments({ courseIds: req.params.id });
  if (paths > 0) { res.status(409); throw new Error(`Cannot delete: it is in ${paths} learning path(s) — remove it there first`); }
  const row = await Course.findByIdAndDelete(req.params.id);
  if (!row) {
    return res.json({ message: 'Course already removed', id: req.params.id });
  }
  res.json({ message: 'Course removed', id: req.params.id });
});

// ── Enrolments ───────────────────────────────────────────────────────────────
const getMyEnrollments = asyncHandler(async (req, res) => {
  const employeeId = req.user.employeeId;
  if (!employeeId) return res.json([]);
  const rows = await Enrollment.find({ employeeId }).sort({ createdAt: -1 }).lean();
  res.json(rows);
});

const getEnrollments = asyncHandler(async (req, res) => {
  if (!canManage(req.user)) { res.status(403); throw new Error('Not allowed'); }
  const filter = {};
  if (req.query.courseId) filter.courseId = req.query.courseId;
  if (req.query.status && req.query.status !== 'all') filter.status = req.query.status;
  Object.assign(filter, await scopeFilter(req, HR_KEYS)); // dept heads: own department's staff
  const rows = await Enrollment.find(filter).populate(empPopulate).sort({ createdAt: -1 }).limit(500);
  res.json(rows);
});

// @route POST /api/lms/enroll  { courseId, employeeId? }  (self or HR-assigned)
const enroll = asyncHandler(async (req, res) => {
  let employeeId = req.user.employeeId;
  const onBehalf = req.body.employeeId && String(req.body.employeeId) !== String(employeeId || '');
  if (onBehalf) {
    if (!canManage(req.user)) { res.status(403); throw new Error('Not allowed to enrol others'); }
    await assertEmployeeInScope(req, res, req.body.employeeId, HR_KEYS);
    employeeId = req.body.employeeId;
  }
  if (!employeeId) { res.status(400); throw new Error('No employee record is linked to your account.'); }

  const course = await Course.findById(req.body.courseId);
  if (!course) { res.status(404); throw new Error('Course not found'); }
  const employee = await Employee.findById(employeeId).select('name');

  const existing = await Enrollment.findOne({ employeeId, courseId: course._id });
  if (existing) { res.status(409); throw new Error('Already enrolled in this course'); }

  const row = await Enrollment.create({
    employeeId,
    employeeName: employee?.name || '',
    courseId: course._id,
    courseTitle: course.title,
    status: 'enrolled',
    progress: 0,
  });
  res.status(201).json(row);
});

// @route PUT /api/lms/enrollments/:id  { progress, status }  (own or HR)
const updateEnrollment = asyncHandler(async (req, res) => {
  const row = await Enrollment.findById(req.params.id);
  if (!row) { res.status(404); throw new Error('Enrolment not found'); }
  const owns = String(row.employeeId) === String(req.user.employeeId || '');
  const managesIt = canManage(req.user) && (await canManageEmployee(req, row.employeeId, HR_KEYS));
  if (!owns && !managesIt) { res.status(403); throw new Error('Not allowed'); }
  // Only a manager in scope may mark an enrolment completed — never the
  // employee on their own record (HR-wide callers excepted).
  const mayComplete = managesIt && (!owns || (await isHrWide(req, HR_KEYS)));
  const wasCompleted = row.status === 'completed';

  if (req.body.progress !== undefined) {
    row.progress = Math.max(0, Math.min(100, Number(req.body.progress) || 0));
  }
  if (req.body.status !== undefined) row.status = req.body.status;
  // Derive status from progress unless explicitly set.
  if (req.body.status === undefined) {
    if (row.progress >= 100) row.status = 'completed';
    else if (row.progress > 0) row.status = 'in_progress';
  }
  if (row.status === 'completed' && !wasCompleted && !mayComplete) {
    res.status(403);
    throw new Error('Completion must be confirmed by your manager or HR');
  }
  if (row.status === 'completed') {
    row.progress = 100;
    row.completedOn = row.completedOn || new Date();
  } else {
    row.completedOn = null;
  }
  await row.save();
  res.json(row);
});

const deleteEnrollment = asyncHandler(async (req, res) => {
  const row = await Enrollment.findById(req.params.id);
  if (!row) { res.status(404); throw new Error('Enrolment not found'); }
  const owns = String(row.employeeId) === String(req.user.employeeId || '');
  if (!owns && !(canManage(req.user) && (await canManageEmployee(req, row.employeeId, HR_KEYS)))) {
    res.status(403); throw new Error('Not allowed');
  }
  await row.deleteOne();
  res.json({ message: 'Enrolment removed', id: req.params.id });
});

// ── Orientation Plans & 1-Week Job Role Syllabus (FR-3.2, FR-3.4) ────────────
import OrientationPlan from '../models/OrientationPlan.js';
import { uploadOrientationPdf, destroyOrientationPdf, isOurOrientationUrl, fetchOrientationPdf } from '../utils/orientationMedia.js';
import { normalizePlanDays, normalizeChecklist, normalizeFollowUps, createAssignmentFromPlan } from '../utils/orientationAssign.js';
import { parseOrientationPdf } from '../utils/orientationPdfParse.js';

// HR-edited days / checklist / follow-ups (2026-12-02). Bad input → 400 with the reason.
const cleanPlanParts = (b, res) => {
  const out = {};
  try {
    if (Array.isArray(b.days)) out.days = normalizePlanDays(b.days);
  } catch (msg) {
    res.status(400);
    throw new Error(String(msg));
  }
  if (b.successChecklist !== undefined) out.successChecklist = normalizeChecklist(b.successChecklist);
  if (b.followUps !== undefined) out.followUps = normalizeFollowUps(b.followUps);
  return out;
};
import OrientationAssignment from '../models/OrientationAssignment.js';

// No seeded plans or courses (owner decision 2026-11-24): the old generic
// corporate set (DevOps, CTO-style roles, cloud courses) was re-created on every
// load and could not be deleted. HR creates the plans and courses it needs.

const getOrientationPlans = asyncHandler(async (req, res) => {
  const plans = await OrientationPlan.find({}).sort({ department: 1, roleTitle: 1 });
  res.json(plans);
});

const createOrientationPlan = asyncHandler(async (req, res) => {
  if (!canManage(req.user)) { res.status(403); throw new Error('Not allowed'); }
  await assertHrWide(req, res); // orientation plans are company master data
  const roleTitle = String(req.body.roleTitle || '').trim();
  const department = String(req.body.department || '').trim();
  if (!roleTitle || !department) { res.status(400); throw new Error('Role title and department required'); }
  const parts = cleanPlanParts(req.body, res);

  const plan = await OrientationPlan.create({
    roleTitle,
    department,
    trainerName: req.body.trainerName || 'Department Lead',
    overview: req.body.overview || '',
    documentUrl: req.body.documentUrl || '',
    documentContent: req.body.documentContent || '',
    days: parts.days || undefined,
    successChecklist: parts.successChecklist || [],
    followUps: parts.followUps || [],
    status: req.body.status || 'Active',
    createdBy: req.user?._id || null,
  });
  res.status(201).json(plan);
});

const updateOrientationPlan = asyncHandler(async (req, res) => {
  if (!canManage(req.user)) { res.status(403); throw new Error('Not allowed'); }
  await assertHrWide(req, res); // orientation plans are company master data
  const plan = await OrientationPlan.findById(req.params.id);
  if (!plan) { res.status(404); throw new Error('Plan not found'); }
  const b = req.body;
  if (b.roleTitle !== undefined) plan.roleTitle = String(b.roleTitle).trim();
  if (b.department !== undefined) plan.department = String(b.department).trim();
  if (b.trainerName !== undefined) plan.trainerName = String(b.trainerName).trim();
  if (b.overview !== undefined) plan.overview = String(b.overview).trim();
  if (b.documentUrl !== undefined) plan.documentUrl = String(b.documentUrl).trim();
  if (b.documentContent !== undefined) plan.documentContent = String(b.documentContent).trim();
  const parts = cleanPlanParts(b, res);
  if (parts.days) plan.days = parts.days;
  if (parts.successChecklist) plan.successChecklist = parts.successChecklist;
  if (parts.followUps) plan.followUps = parts.followUps;
  if (b.status !== undefined) plan.status = b.status;
  await plan.save();
  res.json(plan);
});

const deleteOrientationPlan = asyncHandler(async (req, res) => {
  if (!canManage(req.user)) { res.status(403); throw new Error('Not allowed'); }
  await assertHrWide(req, res); // orientation plans are company master data
  const plan = await OrientationPlan.findById(req.params.id);
  if (!plan) { res.status(404); throw new Error('Plan not found'); }
  await plan.deleteOne();
  if (plan.documentUrl) await destroyOrientationPdf(plan.documentUrl);
  res.json({ message: 'Orientation plan deleted', id: req.params.id });
});

// ── Orientation plan PDF (2026-12-02) ───────────────────────────────────────
// Each department's orientation programme as a PDF. HR uploads / replaces /
// removes it; anyone signed in can open it (plans are visible to all staff).

// POST /lms/orientations/plans/:id/document  (multipart `file`, PDF)
const uploadOrientationDocument = asyncHandler(async (req, res) => {
  if (!canManage(req.user)) { res.status(403); throw new Error('Not allowed'); }
  await assertHrWide(req, res);
  const plan = await OrientationPlan.findById(req.params.id);
  if (!plan) { res.status(404); throw new Error('Plan not found'); }
  let stored;
  try {
    stored = await uploadOrientationPdf(req.file);
  } catch (err) {
    console.warn('[Orientation] PDF upload failed:', err?.message || err);
    res.status(502); throw new Error('The PDF could not be uploaded. Please try again.');
  }
  const previous = plan.documentUrl;
  plan.documentUrl = stored.url;
  plan.documentName = stored.name;
  plan.documentSize = stored.size;
  plan.documentUploadedAt = new Date();
  plan.documentUploadedBy = String(req.user?.name || '').trim();
  await plan.save();
  if (previous && previous !== stored.url) await destroyOrientationPdf(previous);
  res.json(plan);
});

// DELETE /lms/orientations/plans/:id/document
const removeOrientationDocument = asyncHandler(async (req, res) => {
  if (!canManage(req.user)) { res.status(403); throw new Error('Not allowed'); }
  await assertHrWide(req, res);
  const plan = await OrientationPlan.findById(req.params.id);
  if (!plan) { res.status(404); throw new Error('Plan not found'); }
  const previous = plan.documentUrl;
  plan.documentUrl = '';
  plan.documentName = '';
  plan.documentSize = 0;
  plan.documentUploadedAt = null;
  plan.documentUploadedBy = '';
  await plan.save();
  if (previous) await destroyOrientationPdf(previous);
  res.json(plan);
});

// POST /lms/orientations/parse-pdf (multipart `file`) — auto-fill (2026-12-03): reads an
// orientation PDF into days / objectives / sessions / checklist / follow-ups for the plan
// editor. Saves nothing; HR reviews the result and saves the plan.
const parseOrientationDocument = asyncHandler(async (req, res) => {
  if (!canManage(req.user)) { res.status(403); throw new Error('Not allowed'); }
  await assertHrWide(req, res);
  let parsed;
  try {
    parsed = await parseOrientationPdf(req.file.buffer);
  } catch (err) {
    console.warn('[Orientation] PDF parse failed:', err?.message || err);
    res.status(422); throw new Error('This PDF could not be read. Fill the days in by hand, or try another copy of the file.');
  }
  // Same limits the plan save applies, so what HR sees is what will be saved.
  let days = [];
  try {
    days = parsed.days.length ? normalizePlanDays(parsed.days) : [];
  } catch (msg) {
    parsed.warnings.push(String(msg));
    days = parsed.days.length ? normalizePlanDays(parsed.days.slice(0, 31)) : [];
  }
  res.json({
    roleTitle: parsed.roleTitle,
    overview: parsed.overview,
    days,
    successChecklist: normalizeChecklist(parsed.successChecklist),
    followUps: normalizeFollowUps(parsed.followUps),
    warnings: parsed.warnings,
  });
});

// GET /lms/orientations/plans/:id/document[?download=1][&token=] — streams the PDF so it
// opens in the browser (the plain Cloudinary link may be refused for PDFs).
const openOrientationDocument = asyncHandler(async (req, res) => {
  const plan = await OrientationPlan.findById(req.params.id).select('documentUrl documentName roleTitle').lean();
  if (!plan || !plan.documentUrl || !isOurOrientationUrl(plan.documentUrl)) {
    res.status(404); throw new Error('No orientation PDF uploaded for this plan');
  }
  let upstream;
  try {
    upstream = await fetchOrientationPdf(plan.documentUrl);
  } catch (err) {
    console.warn('[Orientation] PDF fetch failed:', err?.message || err);
    res.status(502); throw new Error('The PDF could not be loaded. Please try again.');
  }
  if (!upstream.ok) {
    console.warn(`[Orientation] PDF fetch HTTP ${upstream.status}: ${plan.documentUrl}`);
    res.status(502); throw new Error(`The PDF could not be loaded (HTTP ${upstream.status}).`);
  }
  const buf = Buffer.from(await upstream.arrayBuffer());
  const name = String(plan.documentName || `${plan.roleTitle || 'orientation'}.pdf`).replace(/["\\\r\n]/g, '_');
  const asciiName = name.replace(/[^\x20-\x7e]/g, '_');
  const disposition = String(req.query.download || '') === '1' ? 'attachment' : 'inline';
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.setHeader('Content-Length', buf.length);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.end(buf);
});

const getActiveOrientations = asyncHandler(async (req, res) => {
  // HR sees every orientation; anyone else only their own. (The old demo
  // seeding of sample trainees on every load has been removed.)
  // Department heads see their own department's (plus their own).
  if (canManage(req.user)) {
    const scope = await getHrScope(req, HR_KEYS);
    if (scope.wide) return res.json(await OrientationAssignment.find({}).sort({ createdAt: -1 }));
    const or = [await scopeFilter(req, HR_KEYS)];
    if (req.user?.employeeId) or.push({ employeeId: req.user.employeeId });
    return res.json(await OrientationAssignment.find({ $or: or }).sort({ createdAt: -1 }));
  }
  if (!req.user?.employeeId) return res.json([]);
  const list = await OrientationAssignment.find({ employeeId: req.user.employeeId }).sort({ createdAt: -1 });
  res.json(list);
});

const assignOrientation = asyncHandler(async (req, res) => {
  if (!canManage(req.user)) { res.status(403); throw new Error('Not allowed'); }
  const { employeeId, planId } = req.body;
  if (!employeeId) { res.status(400); throw new Error('Employee required'); }
  await assertEmployeeInScope(req, res, employeeId, HR_KEYS);

  const employee = await Employee.findById(employeeId);
  if (!employee) { res.status(404); throw new Error('Employee not found'); }

  // HR picks the plan. With none chosen, the department's plan is used only
  // when it is the one plan for that department; otherwise ask HR to choose
  // (the old "any plan in the department" guess could assign the wrong syllabus).
  let plan = null;
  if (planId) {
    plan = await OrientationPlan.findById(planId);
    if (!plan) { res.status(404); throw new Error('Orientation plan not found'); }
  } else {
    const dept = String(employee.department || '').trim();
    const deptPlans = dept
      ? await OrientationPlan.find({ department: new RegExp(`^${escapeRegex(dept)}$`, 'i') }).limit(2)
      : [];
    if (deptPlans.length > 1) {
      res.status(400);
      throw new Error(`There are several orientation plans for ${dept}. Please choose the plan to assign.`);
    }
    plan = deptPlans[0] || null;
  }

  if (!plan || !Array.isArray(plan.days) || plan.days.length === 0) {
    res.status(400);
    throw new Error('No orientation plan for this role or department yet. Create one under Orientation Plans first.');
  }
  // HR's chosen trainer wins; the plan's default trainer is the fallback.
  const assignment = await createAssignmentFromPlan({
    employee,
    plan,
    trainerName: req.body.trainerName,
    userId: req.user?._id || null,
  });

  res.status(201).json(assignment);
});

const updateOrientationProgress = asyncHandler(async (req, res) => {
  if (!canManage(req.user)) { res.status(403); throw new Error('Not allowed'); }
  const assignment = await OrientationAssignment.findById(req.params.id);
  if (!assignment) { res.status(404); throw new Error('Orientation not found'); }
  await assertEmployeeInScope(req, res, assignment.employeeId, HR_KEYS);

  const b = req.body;
  if (b.status !== undefined) assignment.status = b.status;
  // Only the sign-off fields come from the app (2026-12-02): the day's title,
  // objective and sessions stay as assigned, so an older app can't wipe them.
  if (Array.isArray(b.days)) {
    for (const incoming of b.days) {
      const day = assignment.days.find((d) => d.dayNumber === Number(incoming?.dayNumber));
      if (!day) continue;
      if (incoming.signedOff !== undefined) day.signedOff = incoming.signedOff === true;
      if (incoming.signedOffBy !== undefined) day.signedOffBy = String(incoming.signedOffBy || '');
      if (incoming.signedOffAt !== undefined) day.signedOffAt = incoming.signedOffAt ? new Date(incoming.signedOffAt) : null;
      if (incoming.status !== undefined && ['Signed', 'In progress', 'Upcoming', 'Pending'].includes(incoming.status)) day.status = incoming.status;
      if (incoming.notes !== undefined) day.notes = String(incoming.notes || '');
    }
  }
  if (b.currentDay !== undefined) {
    assignment.currentDay = Math.max(1, Math.min(assignment.days.length || 1, Number(b.currentDay) || 1));
  }

  // Sign off a specific day
  if (b.signOffDay !== undefined) {
    const dayNum = Number(b.signOffDay);
    const day = assignment.days.find((d) => d.dayNumber === dayNum);
    if (day) {
      day.signedOff = b.signedOff !== false;
      day.signedOffBy = req.user.name || 'HR Lead';
      day.signedOffAt = new Date();
      day.status = day.signedOff ? 'Signed' : 'In progress';
    }
  }

  // Status follows the sign-offs: Completed once every day is signed, and
  // back on track if a day is un-signed later.
  const allDays = Array.isArray(assignment.days) ? assignment.days : [];
  const allSigned = allDays.length > 0 && allDays.every((d) => d.signedOff);
  if (allSigned) assignment.status = 'Completed';
  else if (assignment.status === 'Completed') assignment.status = 'On track';

  await assignment.save();
  res.json(assignment);
});

export {
  getCourses,
  createCourse,
  updateCourse,
  deleteCourse,
  getMyEnrollments,
  getEnrollments,
  enroll,
  updateEnrollment,
  deleteEnrollment,
  getOrientationPlans,
  createOrientationPlan,
  updateOrientationPlan,
  deleteOrientationPlan,
  uploadOrientationDocument,
  removeOrientationDocument,
  openOrientationDocument,
  parseOrientationDocument,
  getActiveOrientations,
  assignOrientation,
  updateOrientationProgress,
};
