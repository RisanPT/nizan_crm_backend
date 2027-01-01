import CrmMonthNote from '../models/CrmMonthNote.js';
import CrmWeekReport from '../models/CrmWeekReport.js';
import { inRange } from '../utils/crmRegisters.js';
import {
  NOTE_FIELDS,
  allocatedUpTo,
  effectiveCounts,
  isFullWeek,
  legacyTyped,
  monthPeriod,
  reportFigures,
  stillToFill,
  weekCounts,
  weekName,
  weekPeriod,
  weeksIn,
} from '../utils/crmReportFigures.js';
import { addDays, istWeekStart } from '../utils/istDate.js';
import { loadRegisters, upcomingWorks } from './crmRegisterData.js';

// THE CRM WEEKLY & MONTHLY REPORT, loaded: the dashboard for a period (the registers added up), and one week's or one month's form.
// Every number is a count of register rows as they are now — the ERP's and the ones added by hand, never a typed total. What is added is
// saved and counts at once: nothing is handed in, approved or locked (the user, 2027-01-01: "no need the submission logic"). What weeks
// handed in or approved before that day kept (status, snapshot …) stays in their documents and is not read.

const str = (v) => String(v ?? '').trim();

/// The weeks' reports that touch [from, to], by their Monday.
export const weekReportsIn = async (from, to) => {
  const docs = await CrmWeekReport.find({ weekFrom: { $gte: istWeekStart(from), $lte: to } }).select('-snapshot').lean();
  return new Map(docs.map((d) => [d.weekFrom, d]));
};

/// A month's weeks, each cut to the month, with its Monday.
const weeksOf = (period) => weeksIn(period.from, period.to).map((w) => ({ ...w, monday: istWeekStart(w.from) }));

/// Who saved a form's boxes last, and when ([doc]: a week's or a month's). → { name, at } | null
const lastSaved = (doc) => {
  const h = [...(doc?.history ?? [])].reverse().find((x) => x.action === 'saved');
  if (h) return { name: h.byName ?? '', at: h.at ?? null };
  // (a month's remark saved before the form existed)
  return doc?.updatedByName ? { name: doc.updatedByName, at: doc.updatedAt ?? null } : null;
};

/// The remarks of [period]: each week's (Mon–Sun) remarks, and for a month the month's own ([monthDoc]).
const remarksOf = (period, reports, monthDoc) => {
  const out = [];
  for (const w of weeksIn(period.from, period.to)) {
    const r = reports.get(istWeekStart(w.from));
    const text = str(r?.typed?.notes?.remarks);
    if (text) out.push({ label: `${w.label} (${r.weekFrom})`, text, week: r.weekFrom });
  }
  if (period.kind === 'month' && str(monthDoc?.remark)) out.push({ label: 'Month', text: str(monthDoc.remark), month: period.month });
  return out;
};

/// The dashboard for [period] as of [today]: the figures, and for a month its own remark.
export const dashboardFor = async ({ period, today }) => {
  const [rows, works, reports, monthDoc] = await Promise.all([
    loadRegisters({ from: period.from, to: period.to, today }),
    upcomingWorks(today),
    weekReportsIn(period.from, period.to),
    period.kind === 'month' ? CrmMonthNote.findOne({ month: period.month }).lean() : null,
  ]);
  const figures = reportFigures({ rows, period, today, allocation: allocatedUpTo(works, today), remarks: remarksOf(period, reports, monthDoc) });
  return { figures, monthRemark: str(monthDoc?.remark), rows };
};

/// What a week's and a month's form have in common: the counts, each count's { erp, hand }, the Auto figures and the period's lists.
/// [typed]: what was typed into the form.
const formOf = ({ period, typed, rows, allocation, today }) => {
  const figures = reportFigures({ rows, period, today, allocation });
  const records = weekCounts(figures);
  // (a row the ERP also has is listed once)
  const R = (k) => inRange(rows[k] ?? [], period.from, period.to).filter((r) => !r.dupOf);
  return {
    figures,
    records,
    typed,
    effective: effectiveCounts(records),
    sources: figures.sources ?? null,
    auto: {
      latestFormSentOn: figures.verification.latestSentOn,
      averageRating: figures.reviews.average,
      leaveApplied: figures.leave.applied,
      staffAllocatedUpTo: allocation.upTo,
      mainPendingReason: figures.photos.reasons.find((r) => r.label !== 'No reason yet')?.label ?? '',
    },
    lists: {
      negativeReviews: R('reviews').filter((r) => r.cells.negative === true),
      pendingForms: R('verification').filter((r) => r.cells.filled !== true),
      pendingPhotos: R('photos').filter((r) => r.cells.received !== true),
      outsource: R('outsource'),
      shoots: R('shoots').filter((r) => r.cells.status !== 'Cancelled'),
      leave: R('leave'),
      changes: R('changes'),
      staff: (rows.staff ?? []).filter((r) => (str(r.cells.decision) || 'Pending') === 'Pending'),
    },
  };
};

/// One week's form: the registers' counts, what was typed, the Auto figures, the week's lists, who saved it last ([saved]) and what is
/// still to be filled in ([missing]).
export const weekViewFor = async ({ day, today }) => {
  const week = weekPeriod(day);
  const month = monthPeriod(week.to.slice(0, 7));
  const from = month.from < week.from ? month.from : week.from;
  const [rows, works, doc] = await Promise.all([
    loadRegisters({ from, to: week.to, today }),
    upcomingWorks(today),
    CrmWeekReport.findOne({ weekFrom: week.from }).select('-snapshot').lean(),
  ]);
  const typed = { overrides: {}, notes: {}, mainPendingReason: '', staffAllocatedUpTo: '', ...(doc?.typed ?? {}) };
  const { auto, ...form } = formOf({ period: week, typed, rows, allocation: allocatedUpTo(works, today), today });
  return {
    kind: 'week',
    period: week,
    week,
    saved: lastSaved(doc),
    ...form,
    // numbers typed over the counts before 2026-12-21: history only
    legacy: legacyTyped(typed.overrides, form.records),
    auto: {
      trialsBookedMonth: inRange(rows.trials ?? [], month.from, week.to, (r) => String(r.cells.bookedOn ?? '').slice(0, 10)).length,
      monthLabel: month.label,
      ...auto,
    },
    missing: stillToFill({ rows, period: week, typed, effective: form.effective }),
    rows,
  };
};

/// One month's form, like a week's: the counts are the same register rows over the month's days, so nothing is typed twice. Beside each
/// reason box stand the reasons the weeks' forms gave ([weekNotes]: { <note>: [{ week, label, text }] }); [weeks]: the month's weeks, each
/// with how much is still to be filled in on its days of this month ([toFill]: a reason may stand in the week's form or in the month's).
/// The form's remark is the month's remark of the report.
export const monthViewFor = async ({ month: ym, today }) => {
  const month = monthPeriod(ym);
  const [rows, works, doc, reports] = await Promise.all([
    loadRegisters({ from: month.from, to: month.to, today }),
    upcomingWorks(today),
    CrmMonthNote.findOne({ month: ym }).lean(),
    weekReportsIn(month.from, month.to),
  ]);
  const typed = {
    overrides: {},
    mainPendingReason: '',
    staffAllocatedUpTo: '',
    ...(doc?.typed ?? {}),
    notes: { ...(doc?.typed?.notes ?? {}), remarks: str(doc?.remark) },
  };
  const form = formOf({ period: month, typed, rows, allocation: allocatedUpTo(works, today), today });
  const weeks = weeksOf(month);
  const noteOf = (w, k) => str(reports.get(w.monday)?.typed?.notes?.[k]);
  const weekNotes = {};
  for (const k of Object.keys(NOTE_FIELDS)) {
    const list = weeks.filter((w) => noteOf(w, k)).map((w) => ({ week: w.monday, label: weekName(w), text: noteOf(w, k) }));
    if (list.length) weekNotes[k] = list;
  }
  const toFill = (w) => {
    const notes = Object.fromEntries(Object.keys(NOTE_FIELDS).map((k) => [k, noteOf(w, k) || str(typed.notes[k])]));
    return stillToFill({ rows, period: w, typed: { notes } }).length;
  };
  return {
    kind: 'month',
    period: month,
    saved: lastSaved(doc),
    ...form,
    legacy: [],
    weeks: weeks.map((w) => ({ ...w, sunday: addDays(w.monday, 6), name: weekName(w), full: isFullWeek(w), over: addDays(w.monday, 6) < today, toFill: toFill(w) })),
    weekNotes,
    missing: [],
    rows,
  };
};
