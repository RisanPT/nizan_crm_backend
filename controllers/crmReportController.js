import Booking from '../models/Booking.js';
import CrmMonthNote from '../models/CrmMonthNote.js';
import CrmRegisterRow from '../models/CrmRegisterRow.js';
import CrmWeekReport from '../models/CrmWeekReport.js';
import { crmViewerOf } from '../utils/crmAccess.js';
import { REGISTERS, REGISTER_KEYS, cleanCells, companyOf, dupKeyOf, registerSpec, rowDay } from '../utils/crmRegisters.js';
import { cleanWeekInput, countProblems, effectiveCounts, isLockedDay, resolvePeriod, weekCounts, weekPeriod } from '../utils/crmReportFigures.js';
import { roleGroupOf } from '../utils/userAccess.js';
import { istDayKey, isDay } from '../utils/istDate.js';
import { loadRegisters, recordDay, recordExists } from '../services/crmRegisterData.js';
import { dashboardFor, lockedWeeks, weekViewFor } from '../services/crmReport.js';
import { crmReportPdf, crmReportXlsx } from '../services/crmReportExport.js';
import { crmWeekPdf, crmWeekXlsx } from '../services/crmWeekExport.js';
import { fail, isId, route } from './crmHttp.js';

// THE CRM WEEKLY & MONTHLY REPORT (/api/crm-report) — the CRM Head's dashboard (the user's "CRM Report" PDF, 2026-12-14).
//
// Who may do what (the PDF's "User roles"):
//   CRM (the CRM team and its head)   add and edit register rows, fill in and hand in the weekly report
//   manager (the CRM Head, admin)     approve (locks the week), reopen — never their own hand-in unless admin / manager
//   management (admin / manager)      everything, and decide staff requests
//   HR                                reads the staff requests
//   leadership                        reads

const viewerOf = (user) => {
  const v = crmViewerOf(user);
  if (v !== 'none') return v;
  return roleGroupOf(user?.role) === 'hr' || String(user?.role ?? '').toLowerCase() === 'hr' ? 'hr' : 'none';
};
export const crmReportGuard = (req, res, next) => {
  const v = viewerOf(req.user);
  if (v === 'none') return res.status(403).json({ message: 'This is for the CRM team.' });
  req.crmViewer = v;
  next();
};
const canWrite = (v) => v === 'admin' || v === 'head' || v === 'member';
const canApprove = (v) => v === 'admin' || v === 'head';
const isManagement = (v) => v === 'admin';
const mustRead = (req) => {
  if (req.crmViewer === 'hr') fail(403, 'HR sees the staff requests only.');
};
const mustWrite = (req) => {
  if (!canWrite(req.crmViewer)) fail(403, 'This login can only look.');
};
const today = () => istDayKey(new Date());
const actor = (u) => ({ userId: u?._id ?? null, name: u?.name ?? '' });
const register = (key) => {
  if (!REGISTER_KEYS.includes(key)) fail(404, 'No such register.');
  return REGISTERS[key];
};
const periodOf = (q) => {
  const p = resolvePeriod(q, today());
  if (p.error) fail(400, p.error);
  return p;
};
const lockCheck = async (day) => {
  if (isLockedDay(day, await lockedWeeks())) fail(409, 'That week is approved and locked. Ask the CRM Head to reopen it first.');
};
const anyDateIn = (key, row, from, to) =>
  REGISTERS[key].columns.filter((c) => c.type === 'date').some((c) => {
    const d = String(row.cells?.[c.key] ?? '').slice(0, 10);
    return d && d >= from && d <= to;
  });

// @route GET /api/crm-report/dashboard?period=week|month|custom&week=&month=&from=&to=
export const getDashboard = route(async (req, res) => {
  mustRead(req);
  const period = periodOf(req.query);
  const d = await dashboardFor({ period, today: today() });
  res.json({
    figures: d.figures,
    weeks: d.weeks,
    check: d.check,
    changes: d.changes,
    monthRemark: d.monthRemark,
    viewer: req.crmViewer,
    canEdit: canWrite(req.crmViewer),
    canApprove: canApprove(req.crmViewer),
    isManagement: isManagement(req.crmViewer),
  });
});

// @route GET /api/crm-report/registers — every register's columns
export const listRegisters = route(async (req, res) => {
  const keys = req.crmViewer === 'hr' ? ['staff'] : REGISTER_KEYS;
  res.json({ registers: keys.map(registerSpec), canEdit: canWrite(req.crmViewer), isManagement: isManagement(req.crmViewer) });
});

// @route GET /api/crm-report/registers/:key?period=…&q=&source=erp|hand&page=&limit= — the register's rows in the period (a row is in
// when any of its dates is), newest first; ?source=hand only the rows added by hand (who added each, and why), ?source=erp the ERP's
export const getRegister = route(async (req, res) => {
  const key = req.params.key;
  register(key);
  if (req.crmViewer === 'hr' && key !== 'staff') fail(403, 'HR sees the staff requests only.');
  const period = periodOf(req.query);
  const loaded = await loadRegisters({ keys: [key], from: period.from, to: period.to, today: today() });
  const words = String(req.query.q ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  let rows = loaded[key].filter((r) => key === 'staff' || anyDateIn(key, r, period.from, period.to));
  if (words.length) rows = rows.filter((r) => words.every((w) => Object.values(r.cells).join(' ').toLowerCase().includes(w)));
  const source = String(req.query.source ?? '').trim().toLowerCase();
  if (source && !['erp', 'hand'].includes(source)) fail(400, 'source must be erp or hand.');
  if (source) rows = rows.filter((r) => (source === 'hand' ? r.auto === false : r.auto !== false));
  const locked = await lockedWeeks();
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const page = Math.max(1, Number(req.query.page) || 1);
  const slice = rows.slice((page - 1) * limit, page * limit).map(({ clientKey, ...r }) => ({ ...r, locked: isLockedDay(r.day, locked) }));
  res.json({
    register: registerSpec(key),
    period,
    rows: slice,
    total: rows.length,
    page,
    pages: Math.max(1, Math.ceil(rows.length / limit)),
    canEdit: canWrite(req.crmViewer),
    canAdd: canWrite(req.crmViewer) && REGISTERS[key].typed === true,
    isManagement: isManagement(req.crmViewer),
  });
});

// Why a row was added by hand (what the ERP missed): up to 200 characters.
const reasonOf = (body) => {
  const r = String(body?.reason ?? '').trim();
  if (r.length > 200) fail(400, 'The reason is too long (at most 200 characters).');
  return r;
};

/// A row from the ERP that is the same as [cells] (the same person on the same day) — adding it by hand would count it twice.
const erpTwin = async (key, cells) => {
  const want = dupKeyOf(key, cells);
  const day = rowDay(key, cells);
  if (!want || !day) return null;
  const loaded = await loadRegisters({ keys: [key], from: day, to: day, today: today() });
  return (loaded[key] ?? []).find((r) => r.auto && dupKeyOf(key, r.cells) === want) ?? null;
};

// @route POST /api/crm-report/registers/:key { cells, reason } — a row added by hand (what the ERP missed: who added it is kept, and why)
export const addRow = route(async (req, res) => {
  mustWrite(req);
  const key = req.params.key;
  const r = register(key);
  // (bookings takes Nizan's own works and starting messages typed as a number — utils/crmRegisters.js handBooking)
  if (r.typed !== true && key !== 'bookings') fail(400, 'Leave comes from HR — apply for it in Leave.');
  const input = { ...(req.body?.cells ?? {}) };
  if (key === 'staff') input.decision = isManagement(req.crmViewer) ? input.decision || 'Pending' : 'Pending';
  const out = cleanCells(key, input, { management: isManagement(req.crmViewer) || key === 'staff' });
  if (out.error) fail(400, out.error);
  const cells = { ...out.cells };
  if (key === 'staff' && !isManagement(req.crmViewer)) cells.decision = 'Pending';
  const day = rowDay(key, cells);
  await lockCheck(day);
  const reason = reasonOf(req.body);
  const twin = await erpTwin(key, cells);
  if (twin) fail(409, `This is already in the register from the ERP (${twin.cells.client ?? twin.cells.bride ?? 'the same person'}, ${day}). Fill in that row instead of adding it again.`);
  const doc = await CrmRegisterRow.create({ register: key, refId: '', day, cells, reason, createdBy: req.user._id, createdByName: req.user.name ?? '', updatedBy: req.user._id, updatedByName: req.user.name ?? '' });
  res.status(201).json({ row: { id: String(doc._id), refId: '', auto: false, day, cells, addedBy: doc.createdByName, reason } });
});

// @route PUT /api/crm-report/registers/:key/rows/:id { cells, reason? } — change a typed row (staff decision: management only)
export const updateRow = route(async (req, res) => {
  const key = req.params.key;
  register(key);
  if (!isId(req.params.id)) fail(400, 'Bad row id.');
  const doc = await CrmRegisterRow.findOne({ _id: req.params.id, register: key, refId: '' });
  if (!doc) fail(404, 'Row not found.');
  const management = isManagement(req.crmViewer);
  const onlyDecision = key === 'staff' && Object.keys(req.body?.cells ?? {}).every((k) => k === 'decision');
  if (!(management && onlyDecision)) mustWrite(req);
  const out = cleanCells(key, req.body?.cells ?? {}, { management, existing: doc.cells ?? {} });
  if (out.error) fail(400, out.error);
  await lockCheck(doc.day);
  const cells = { ...(doc.cells ?? {}), ...out.cells };
  const day = rowDay(key, cells);
  await lockCheck(day);
  doc.cells = cells;
  doc.day = day;
  if (req.body?.reason !== undefined) doc.reason = reasonOf(req.body);
  doc.updatedBy = req.user._id;
  doc.updatedByName = req.user.name ?? '';
  doc.markModified('cells');
  await doc.save();
  res.json({ row: { id: String(doc._id), refId: '', auto: false, day, cells, addedBy: doc.createdByName ?? '', reason: doc.reason ?? '' } });
});

// @route DELETE /api/crm-report/registers/:key/rows/:id — remove a typed row
export const deleteRow = route(async (req, res) => {
  mustWrite(req);
  const key = req.params.key;
  register(key);
  if (!isId(req.params.id)) fail(400, 'Bad row id.');
  const doc = await CrmRegisterRow.findOne({ _id: req.params.id, register: key, refId: '' });
  if (!doc) fail(404, 'Row not found.');
  await lockCheck(doc.day);
  await doc.deleteOne();
  res.json({ ok: true });
});

// @route PUT /api/crm-report/registers/:key/notes { refId, cells } — the CRM's own columns on a row from the records. A booking's owner
// is the booking's company (saved on the booking itself).
export const saveNote = route(async (req, res) => {
  mustWrite(req);
  const key = req.params.key;
  register(key);
  const refId = String(req.body?.refId ?? '').trim();
  if (!refId || refId.length > 200) fail(400, 'Which row?');
  if (!(await recordExists(key, refId))) fail(404, 'That record is not in this register.');
  const existing = (await CrmRegisterRow.findOne({ register: key, refId }).lean())?.cells ?? {};
  const out = cleanCells(key, req.body?.cells ?? {}, { auto: true, existing });
  if (out.error) fail(400, out.error);
  const day = await recordDay(key, refId);
  await lockCheck(day);
  const cells = { ...existing, ...out.cells };
  if (key === 'bookings' && 'owner' in out.cells) {
    await Booking.updateOne({ _id: refId }, { $set: { company: companyOf(out.cells.owner) } });
    delete cells.owner; // the booking keeps it
  }
  const doc = await CrmRegisterRow.findOneAndUpdate(
    { register: key, refId },
    { $set: { cells, day, updatedBy: req.user._id, updatedByName: req.user.name ?? '' }, $setOnInsert: { createdBy: req.user._id, createdByName: req.user.name ?? '' } },
    { upsert: true, new: true }
  ).lean();
  res.json({ note: { id: String(doc._id), refId, day, cells: { ...cells, ...('owner' in out.cells ? { owner: out.cells.owner } : {}) } } });
});

// ── the weekly form ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const weekDay = (req) => {
  const d = String(req.query.week ?? req.body?.week ?? '').trim();
  if (d && !isDay(d)) fail(400, 'week must be a day (YYYY-MM-DD).');
  return d || today();
};
const viewJson = (req, v) => {
  const { rows, ...rest } = v;
  const strip = (list) => list.map(({ clientKey, ...r }) => r);
  return {
    ...rest,
    lists: Object.fromEntries(Object.entries(v.lists).map(([k, l]) => [k, strip(l)])),
    canEdit: canWrite(req.crmViewer) && v.status === 'draft',
    canSubmit: canWrite(req.crmViewer) && v.status === 'draft',
    canApprove: canApprove(req.crmViewer) && v.status === 'submitted' && (req.crmViewer === 'admin' || v.preparedById !== String(req.user._id)),
    canReopen: canApprove(req.crmViewer) && v.status !== 'draft',
    viewer: req.crmViewer,
  };
};

// @route GET /api/crm-report/week?week=<any day of it> (default: this week)
export const getWeek = route(async (req, res) => {
  mustRead(req);
  res.json(viewJson(req, await weekViewFor({ day: weekDay(req), today: today() })));
});

// @route PUT /api/crm-report/week { week, notes?, mainPendingReason?, staffAllocatedUpTo? } — save the draft. The counts are not typed:
// they come from the register rows (overrides sent by an older app are ignored; the ones typed before are kept as history).
export const saveWeek = route(async (req, res) => {
  mustWrite(req);
  const week = weekPeriod(weekDay(req));
  const out = cleanWeekInput(req.body ?? {});
  if (out.error) fail(400, out.error);
  const doc = (await CrmWeekReport.findOne({ weekFrom: week.from })) ?? new CrmWeekReport({ weekFrom: week.from, weekTo: week.to });
  if (doc.status !== 'draft') fail(409, doc.status === 'approved' ? 'This week is approved and locked.' : 'This week is handed in. Reopen it to change it.');
  const typed = doc.typed?.toObject?.() ?? doc.typed ?? {};
  const next = {
    overrides: { ...(typed.overrides ?? {}) },
    notes: { ...(typed.notes ?? {}), ...(out.typed.notes ?? {}) },
    mainPendingReason: out.typed.mainPendingReason ?? typed.mainPendingReason ?? '',
    staffAllocatedUpTo: out.typed.staffAllocatedUpTo ?? typed.staffAllocatedUpTo ?? '',
  };
  const v = await weekViewFor({ day: week.from, today: today() });
  const problem = countProblems(effectiveCounts(v.records));
  if (problem) fail(400, problem);
  doc.typed = next;
  doc.markModified('typed');
  doc.history.push({ action: 'saved', by: req.user._id, byName: req.user.name ?? '' });
  if (doc.history.length > 200) doc.history = doc.history.slice(-200);
  await doc.save();
  res.json(viewJson(req, await weekViewFor({ day: week.from, today: today() })));
});

// @route POST /api/crm-report/week/submit { week } — hand the week in (Monday: the CRM adds reasons and remarks, then submits last week)
export const submitWeek = route(async (req, res) => {
  mustWrite(req);
  const week = weekPeriod(weekDay(req));
  const v = await weekViewFor({ day: week.from, today: today() });
  if (v.status !== 'draft') fail(409, 'This week is already handed in.');
  if (v.missing.length) return res.status(400).json({ message: v.missing[0], missing: v.missing });
  const snapshot = { figures: v.figures, records: v.records };
  const doc = await CrmWeekReport.findOneAndUpdate(
    { weekFrom: week.from, status: 'draft' },
    {
      $set: { weekTo: week.to, status: 'submitted', snapshot, preparedBy: actor(req.user), submittedAt: new Date(), reviewedBy: { userId: null, name: '' }, approvedAt: null },
      $push: { history: { action: 'submitted', by: req.user._id, byName: req.user.name ?? '' } },
      $setOnInsert: { typed: { overrides: {}, notes: {}, mainPendingReason: '', staffAllocatedUpTo: '' } },
    },
    { upsert: true, new: true }
  ).catch((e) => (e?.code === 11000 ? null : Promise.reject(e)));
  if (!doc) fail(409, 'Someone changed this week just now. Open it again.');
  res.json(viewJson(req, await weekViewFor({ day: week.from, today: today() })));
});

// @route POST /api/crm-report/week/approve { week } — the manager approves: the week is locked
export const approveWeek = route(async (req, res) => {
  if (!canApprove(req.crmViewer)) fail(403, 'Only the CRM Head or management approves a week.');
  const week = weekPeriod(weekDay(req));
  const doc = await CrmWeekReport.findOne({ weekFrom: week.from });
  if (!doc || doc.status !== 'submitted') fail(409, 'Only a handed-in week can be approved.');
  if (req.crmViewer !== 'admin' && String(doc.preparedBy?.userId ?? '') === String(req.user._id)) fail(403, 'You handed this week in — management approves it.');
  const done = await CrmWeekReport.updateOne(
    { _id: doc._id, status: 'submitted' },
    { $set: { status: 'approved', reviewedBy: actor(req.user), approvedAt: new Date() }, $push: { history: { action: 'approved', by: req.user._id, byName: req.user.name ?? '' } } }
  );
  if (!done.modifiedCount) fail(409, 'Someone changed this week just now. Open it again.');
  res.json(viewJson(req, await weekViewFor({ day: week.from, today: today() })));
});

// @route POST /api/crm-report/week/reopen { week, note? } — back to draft (unlocks the week)
export const reopenWeek = route(async (req, res) => {
  if (!canApprove(req.crmViewer)) fail(403, 'Only the CRM Head or management reopens a week.');
  const week = weekPeriod(weekDay(req));
  const doc = await CrmWeekReport.findOne({ weekFrom: week.from });
  if (!doc || doc.status === 'draft') fail(409, 'This week is not handed in.');
  doc.status = 'draft';
  doc.snapshot = null;
  doc.approvedAt = null;
  doc.reviewedBy = { userId: null, name: '' };
  doc.history.push({ action: 'reopened', by: req.user._id, byName: req.user.name ?? '', note: String(req.body?.note ?? '').trim().slice(0, 500) });
  await doc.save();
  res.json(viewJson(req, await weekViewFor({ day: week.from, today: today() })));
});

// @route PUT /api/crm-report/month-note { month: 'YYYY-MM', remark }
export const saveMonthNote = route(async (req, res) => {
  mustWrite(req);
  const month = String(req.body?.month ?? '').trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) fail(400, 'month must be YYYY-MM.');
  const remark = String(req.body?.remark ?? '').trim();
  if (remark.length > 4000) fail(400, 'The remark is too long (at most 4000 characters).');
  await CrmMonthNote.findOneAndUpdate({ month }, { $set: { remark, updatedBy: req.user._id, updatedByName: req.user.name ?? '' } }, { upsert: true });
  res.json({ month, remark });
});

// who prepared and approved the weeks of a dashboard, and who exports it — the report file's header line
const reportMeta = (req, d) => ({
  preparedBy: [...new Set(d.weeks.map((w) => w.preparedBy).filter(Boolean))].join(', '),
  approvedBy: [...new Set(d.weeks.filter((w) => w.status === 'approved').map((w) => w.reviewedBy).filter(Boolean))].join(', '),
  exportedOn: today(),
  exportedBy: req.user?.name ?? '',
  check: d.check ?? null,
  changes: d.changes ?? [],
});

// @route GET /api/crm-report/export?format=pdf|xlsx&period=… — "CRM_Report_Week48_2026.pdf" / "CRM_Report_Nov_2026.xlsx"
export const exportReport = route(async (req, res) => {
  mustRead(req);
  const format = String(req.query.format ?? 'pdf').toLowerCase();
  if (!['pdf', 'xlsx'].includes(format)) fail(400, 'format must be pdf or xlsx.');
  const period = periodOf(req.query);
  const d = await dashboardFor({ period, today: today() });
  const meta = reportMeta(req, d);
  const name = `CRM_Report_${period.fileTag}.${format}`;
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  if (format === 'xlsx') {
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return res.send(await crmReportXlsx({ figures: d.figures, rows: d.rows, period, meta, weekCounts: period.kind === 'week' ? weekCounts(d.figures) : null }));
  }
  res.setHeader('Content-Type', 'application/pdf');
  const pdf = crmReportPdf({ figures: d.figures, period, meta });
  pdf.pipe(res);
  pdf.end();
});

// @route GET /api/crm-report/week/export?week=<any day of it>&format=pdf|xlsx — one week's form as it was entered (the typed figures,
// the Auto ones, the notes and the week's rows), to download; the PDF starts with that week's dashboard (the Report tab's pages)
export const exportWeek = route(async (req, res) => {
  mustRead(req);
  const format = String(req.query.format ?? 'pdf').toLowerCase();
  if (!['pdf', 'xlsx'].includes(format)) fail(400, 'format must be pdf or xlsx.');
  const v = await weekViewFor({ day: weekDay(req), today: today() });
  const meta = { exportedOn: today(), exportedBy: req.user?.name ?? '' };
  const period = weekPeriod(v.week.from);
  const dash = format === 'pdf' ? await dashboardFor({ period, today: today() }) : null;
  const name = `CRM_Weekly_Report_${v.week.fileTag}.${format}`;
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  if (format === 'xlsx') {
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return res.send(await crmWeekXlsx(v, meta));
  }
  res.setHeader('Content-Type', 'application/pdf');
  const pdf = crmWeekPdf(v, meta, { figures: dash.figures, period, meta: reportMeta(req, dash) });
  pdf.pipe(res);
  pdf.end();
});
