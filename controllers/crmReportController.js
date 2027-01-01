import Booking from '../models/Booking.js';
import CrmMonthNote from '../models/CrmMonthNote.js';
import CrmRegisterRow from '../models/CrmRegisterRow.js';
import CrmWeekReport from '../models/CrmWeekReport.js';
import { crmViewerOf } from '../utils/crmAccess.js';
import { REGISTERS, REGISTER_KEYS, changedCells, cleanCells, companyOf, registerSpec, rowDay } from '../utils/crmRegisters.js';
import { boxesOf, cleanWeekInput, resolvePeriod, savedLine, typedChanges, weekCounts, weekPeriod } from '../utils/crmReportFigures.js';
import { roleGroupOf } from '../utils/userAccess.js';
import { istDayKey, isRealDay } from '../utils/istDate.js';
import { erpTwin, loadRegisters, recordExists, recordRow } from '../services/crmRegisterData.js';
import { dashboardFor, monthViewFor, weekViewFor } from '../services/crmReport.js';
import { crmReportPdf, crmReportXlsx } from '../services/crmReportExport.js';
import { crmWeekPdf, crmWeekXlsx } from '../services/crmWeekExport.js';
import { fail, isId, route } from './crmHttp.js';

// THE CRM WEEKLY & MONTHLY REPORT (/api/crm-report) — the CRM Head's dashboard (the user's "CRM Report" PDF, 2026-12-14).
//
// Who may do what (the PDF's "User roles"):
//   CRM (the CRM team and its head)   add and edit register rows, fill in the weekly and the monthly report
//   management (admin / manager)      everything, and decide staff requests
//   HR                                reads the staff requests
//   leadership                        reads
//
// What is added is saved and counts at once: no form is handed in, approved or locked (the user, 2027-01-01: "no need the submission
// logic"), so any day can be put right later. Who added and who last changed a row is kept with it.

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
const isManagement = (v) => v === 'admin';
const mustRead = (req) => {
  if (req.crmViewer === 'hr') fail(403, 'HR sees the staff requests only.');
};
const mustWrite = (req) => {
  if (!canWrite(req.crmViewer)) fail(403, 'This login can only look.');
};
const today = () => istDayKey(new Date());
const register = (key) => {
  if (!REGISTER_KEYS.includes(key)) fail(404, 'No such register.');
  return REGISTERS[key];
};
const periodOf = (q) => {
  const p = resolvePeriod(q, today());
  if (p.error) fail(400, p.error);
  return p;
};
const dayIn = (v) => String(v ?? '').trim().slice(0, 10);
/// A staff request management has answered: only management changes or removes it.
const decidedCheck = (key, doc, management) => {
  if (key === 'staff' && !management && ['Approved', 'Rejected'].includes(String(doc.cells?.decision ?? ''))) {
    fail(409, 'Management has already answered this request. Add a new request instead.');
  }
};
/// A count cannot be on a day that has not come: [changed] are the columns being typed into the bookings register.
const notAhead = (key, cells, changed) => {
  if (key !== 'bookings') return;
  const ahead = (k) => changed.includes(k) && dayIn(cells[k]) > today();
  if (ahead('workDate')) fail(400, 'That day has not come yet: a completed work is added once it is done.');
  if (ahead('bookedOn')) fail(400, 'That day has not come yet: give the day it was booked.');
  if (ahead('startMsgOn')) fail(400, 'That day has not come yet: give the day the message was sent.');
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
    monthRemark: d.monthRemark,
    viewer: req.crmViewer,
    canEdit: canWrite(req.crmViewer),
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
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const page = Math.max(1, Number(req.query.page) || 1);
  const slice = rows.slice((page - 1) * limit, page * limit).map(({ clientKey, ...r }) => r);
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

// @route POST /api/crm-report/registers/:key { cells, reason } — a row added by hand (what the ERP missed: who added it is kept, and why)
export const addRow = route(async (req, res) => {
  mustWrite(req);
  const key = req.params.key;
  const r = register(key);
  // (bookings takes Nizan's own works and starting messages typed as a number — utils/crmRegisters.js handBooking)
  if (r.typed !== true && key !== 'bookings') fail(400, key === 'leave' ? 'Leave comes from HR — apply for it in Leave.' : 'Trials come from the ERP — add the trial in Trials.');
  const input = { ...(req.body?.cells ?? {}) };
  if (key === 'staff') input.decision = isManagement(req.crmViewer) ? input.decision || 'Pending' : 'Pending';
  const out = cleanCells(key, input, { management: isManagement(req.crmViewer) || key === 'staff' });
  if (out.error) fail(400, out.error);
  const cells = { ...out.cells };
  if (key === 'staff' && !isManagement(req.crmViewer)) cells.decision = 'Pending';
  const day = rowDay(key, cells);
  notAhead(key, cells, Object.keys(cells));
  const reason = reasonOf(req.body);
  const twin = await erpTwin(key, cells, today());
  if (twin) fail(409, `This is already in the register from the ERP (${twin.cells.client ?? twin.cells.bride ?? 'the same person'}, ${rowDay(key, twin.cells) || day}). Fill in that row instead of adding it again.`);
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
  const cells = { ...(doc.cells ?? {}), ...out.cells };
  const day = rowDay(key, cells);
  const changed = changedCells(out.cells, doc.cells ?? {});
  const reason = req.body?.reason === undefined ? (doc.reason ?? '') : reasonOf(req.body);
  if (changed.length) decidedCheck(key, doc, management);
  notAhead(key, cells, changed);
  doc.cells = cells;
  doc.day = day;
  doc.reason = reason;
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
  decidedCheck(key, doc, isManagement(req.crmViewer));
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
  // the row as the register shows it: only what is different from it is a change (and is kept)
  const { day, row } = await recordRow(key, refId, today());
  const was = row?.cells ?? existing;
  const out = cleanCells(key, req.body?.cells ?? {}, { auto: true, existing: was });
  if (out.error) fail(400, out.error);
  const changed = changedCells(out.cells, was);
  notAhead(key, out.cells, changed);
  const cells = { ...existing, ...Object.fromEntries(changed.map((k) => [k, out.cells[k]])) };
  if (key === 'bookings' && changed.includes('owner')) await Booking.updateOne({ _id: refId }, { $set: { company: companyOf(out.cells.owner) } });
  if (key === 'bookings') delete cells.owner; // the booking keeps it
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
  if (d && !isRealDay(d)) fail(400, 'week must be a day (YYYY-MM-DD).');
  return d || today();
};
const viewJson = (req, v) => {
  const { rows, ...rest } = v;
  const strip = (list) => list.map(({ clientKey, ...r }) => r);
  return {
    ...rest,
    lists: Object.fromEntries(Object.entries(v.lists).map(([k, l]) => [k, strip(l)])),
    canEdit: canWrite(req.crmViewer),
    viewer: req.crmViewer,
  };
};

// @route GET /api/crm-report/week?week=<any day of it> (default: this week)
export const getWeek = route(async (req, res) => {
  mustRead(req);
  res.json(viewJson(req, await weekViewFor({ day: weekDay(req), today: today() })));
});

/**
 * Saves the boxes typed into a week's or a month's form ([input]: { notes, mainPendingReason, staffAllocatedUpTo, base }). Only the boxes that
 * change are written, and each only while it still holds what was read, so two people in one form never wipe each other's typing. When
 * somebody else changed a box since this form was opened ([input].base: what it showed), nothing is saved: 409 with { conflicts: [{ key,
 * label, saved }], changedBy }, and the app shows both texts.
 *   [find] the form · [savedOf](doc) its typed boxes · [pathOf](box) where a box is kept · [set] / [create] more to save, always / on a form
 *   that is saved for the first time
 */
const saveBoxes = async (req, input, { Model, find, savedOf, pathOf, set = {}, create = {} }) => {
  const out = cleanWeekInput(input);
  if (out.error) fail(400, out.error);
  const base = input.base && typeof input.base === 'object' ? boxesOf(input.base) : null;
  for (let go = 0; go < 6; go += 1) {
    const doc = await Model.findOne(find).lean();
    const saved = doc ? savedOf(doc) : {};
    const { changed, conflicts } = typedChanges(saved, boxesOf(out.typed), base);
    if (conflicts.length) {
      const labels = conflicts.map((c) => c.label);
      const last = [...(doc.history ?? [])].reverse().find((h) => h.action === 'saved' && labels.some((l) => String(h.note ?? '').split(' · ').includes(l)));
      const who = last?.byName || 'Someone else';
      fail(409, `${who} changed “${labels.join('”, “')}” while you were typing. Nothing was saved: look at both texts, then save again.`, { conflicts, changedBy: last?.byName ?? '' });
    }
    const keys = Object.keys(changed);
    if (!keys.length) return;
    // (many saves at the same moment: the later tries add a line of their own, which never has to wait for another)
    const { line, place, was } = savedLine(go < 3 ? (doc?.history ?? []) : [], { by: req.user._id, byName: req.user.name ?? '', boxes: keys, now: new Date() });
    const isAsRead = Object.fromEntries(keys.map((k) => [pathOf(k), saved[k] ? saved[k] : { $in: [null, ''] }]));
    const values = { ...set, ...Object.fromEntries(keys.map((k) => [pathOf(k), changed[k]])) };
    try {
      const done =
        place === null
          ? await Model.updateOne(
              { ...find, ...isAsRead },
              { $set: values, $push: { history: { $each: [line], $slice: -200 } }, ...(Object.keys(create).length ? { $setOnInsert: create } : {}) },
              { upsert: true, setDefaultsOnInsert: false }
            )
          : await Model.updateOne({ ...find, ...isAsRead, [`history.${place}.at`]: was }, { $set: { ...values, [`history.${place}`]: line } });
      if (done.matchedCount || done.upsertedCount) return;
    } catch (e) {
      if (e?.code !== 11000) throw e; // somebody saved it just now: read it again
    }
  }
  fail(409, 'Someone else is saving this form right now. Try again.');
};
const formBox = (k) => (k === 'mainPendingReason' || k === 'staffAllocatedUpTo' ? `typed.${k}` : `typed.notes.${k}`);

// @route PUT /api/crm-report/week { week, notes?, mainPendingReason?, staffAllocatedUpTo?, base? } — the typed boxes ([saveBoxes]). The counts
// are not typed: they come from the register rows (overrides sent by an older app are ignored; the ones typed before are kept as history).
export const saveWeek = route(async (req, res) => {
  mustWrite(req);
  const week = weekPeriod(weekDay(req));
  await saveBoxes(req, req.body ?? {}, {
    Model: CrmWeekReport,
    find: { weekFrom: week.from },
    savedOf: (d) => boxesOf(d.typed),
    pathOf: formBox,
    create: { weekTo: week.to, 'typed.overrides': {} },
  });
  res.json(viewJson(req, await weekViewFor({ day: week.from, today: today() })));
});

// ── the monthly form ─────────────────────────────────────────────────────────

const monthParam = (req, fallback = '') => {
  const m = String(req.query.month ?? req.body?.month ?? '').trim() || fallback;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) fail(400, 'month must be YYYY-MM.');
  return m;
};
const monthJson = async (req, month) => viewJson(req, await monthViewFor({ month, today: today() }));

// @route GET /api/crm-report/month?month=YYYY-MM (default: this month)
export const getMonth = route(async (req, res) => {
  mustRead(req);
  res.json(await monthJson(req, monthParam(req, today().slice(0, 7))));
});

/// Saves into a month's form; its "remarks" box is the month's remark of the report.
const saveMonthBoxes = (req, month, input) =>
  saveBoxes(req, input, {
    Model: CrmMonthNote,
    find: { month },
    savedOf: (d) => ({ ...boxesOf(d.typed), remarks: String(d.remark ?? '').trim() }),
    pathOf: (k) => (k === 'remarks' ? 'remark' : formBox(k)),
    set: { updatedBy: req.user._id, updatedByName: req.user.name ?? '' },
  });

// @route PUT /api/crm-report/month { month, notes?, mainPendingReason?, staffAllocatedUpTo?, base? } — the typed boxes ([saveBoxes]). The counts
// are the register rows, so none is typed.
export const saveMonth = route(async (req, res) => {
  mustWrite(req);
  const month = monthParam(req);
  await saveMonthBoxes(req, month, req.body ?? {});
  res.json(await monthJson(req, month));
});

// @route PUT /api/crm-report/month-note { month: 'YYYY-MM', remark, base? } — the month's remark from the report (also the monthly form's)
export const saveMonthNote = route(async (req, res) => {
  mustWrite(req);
  const month = monthParam(req);
  const remark = String(req.body?.remark ?? '').trim();
  if (remark.length > 4000) fail(400, 'The remark is too long (at most 4000 characters).');
  const input = { notes: { remarks: remark }, ...(req.body?.base === undefined ? {} : { base: { notes: { remarks: req.body.base } } }) };
  await saveMonthBoxes(req, month, input);
  res.json({ month, remark });
});

// who exports a file, and when — its header line
const reportMeta = (req) => ({ exportedOn: today(), exportedBy: req.user?.name ?? '' });

// @route GET /api/crm-report/export?format=pdf|xlsx&period=… — "CRM_Report_Week48_2026.pdf" / "CRM_Report_Nov_2026.xlsx"
export const exportReport = route(async (req, res) => {
  mustRead(req);
  const format = String(req.query.format ?? 'pdf').toLowerCase();
  if (!['pdf', 'xlsx'].includes(format)) fail(400, 'format must be pdf or xlsx.');
  const period = periodOf(req.query);
  const d = await dashboardFor({ period, today: today() });
  const meta = reportMeta(req);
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

// A week's or a month's form as it was entered, sent as a file: the PDF starts with that period's dashboard (the Report tab's pages).
const sendForm = async (req, res, load, name) => {
  mustRead(req);
  const format = String(req.query.format ?? 'pdf').toLowerCase();
  if (!['pdf', 'xlsx'].includes(format)) fail(400, 'format must be pdf or xlsx.');
  const v = await load();
  const meta = reportMeta(req);
  const dash = format === 'pdf' ? await dashboardFor({ period: v.period, today: today() }) : null;
  res.setHeader('Content-Disposition', `attachment; filename="${name}_${v.period.fileTag}.${format}"`);
  if (format === 'xlsx') {
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return res.send(await crmWeekXlsx(v, meta));
  }
  res.setHeader('Content-Type', 'application/pdf');
  const pdf = crmWeekPdf(v, meta, { figures: dash.figures, period: v.period, meta });
  pdf.pipe(res);
  pdf.end();
};

// @route GET /api/crm-report/week/export?week=<any day of it>&format=pdf|xlsx — "CRM_Weekly_Report_Week50_2026.pdf"
export const exportWeek = route((req, res) => sendForm(req, res, () => weekViewFor({ day: weekDay(req), today: today() }), 'CRM_Weekly_Report'));

// @route GET /api/crm-report/month/export?month=YYYY-MM&format=pdf|xlsx — "CRM_Monthly_Report_Dec_2026.pdf"
export const exportMonth = route((req, res) => sendForm(req, res, () => monthViewFor({ month: monthParam(req), today: today() }), 'CRM_Monthly_Report'));
