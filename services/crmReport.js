import CrmMonthNote from '../models/CrmMonthNote.js';
import CrmWeekReport from '../models/CrmWeekReport.js';
import { inRange } from '../utils/crmRegisters.js';
import {
  allocatedUpTo,
  changedSince,
  effectiveCounts,
  legacyTyped,
  missingForSubmit,
  monthPeriod,
  reportFigures,
  reportStatus,
  weekCounts,
  weekPeriod,
  weeksIn,
} from '../utils/crmReportFigures.js';
import { addDays, istWeekStart } from '../utils/istDate.js';
import { loadRegisters, upcomingWorks } from './crmRegisterData.js';

// THE CRM WEEKLY & MONTHLY REPORT, loaded: the dashboard for a period (the registers added up), and one week's form with its workflow.
// Every number is a count of register rows — the ERP's and the ones added by hand, never a typed total. A week that was handed in shows
// what was handed in (once approved, what was approved); a count that changed after that (an ERP record that came later) is listed
// beside it, not mixed in (the user, 2026-12-21).

const str = (v) => String(v ?? '').trim();

/// The weeks' reports that touch [from, to], by their Monday.
export const weekReportsIn = async (from, to) => {
  const docs = await CrmWeekReport.find({ weekFrom: { $gte: istWeekStart(from), $lte: to } }).lean();
  return new Map(docs.map((d) => [d.weekFrom, d]));
};

/// The approved weeks' Mondays — their rows are locked.
export const lockedWeeks = async () => new Set((await CrmWeekReport.find({ status: 'approved' }).select('weekFrom').lean()).map((d) => d.weekFrom));

/// The remarks of [period]: each week's (Mon–Sun) remarks, and for a month the month's own.
const remarksOf = async (period, reports) => {
  const out = [];
  for (const w of weeksIn(period.from, period.to)) {
    const r = reports.get(istWeekStart(w.from));
    const text = str(r?.typed?.notes?.remarks);
    if (text) out.push({ label: `${w.label} (${r.weekFrom})`, text, week: r.weekFrom });
  }
  if (period.kind === 'month') {
    const note = await CrmMonthNote.findOne({ month: period.month }).lean();
    if (str(note?.remark)) out.push({ label: 'Month', text: str(note.remark), month: period.month });
  }
  return out;
};

/// The dashboard for [period] as of [today]: the figures, the weeks and their state ([check]: one plain line), and [changes]: the
/// handed-in weeks whose counts are different now — [{ week, monday, status, items: [{ key, label, was, now }] }].
export const dashboardFor = async ({ period, today }) => {
  const [rows, works, reports] = await Promise.all([
    loadRegisters({ from: period.from, to: period.to, today }),
    upcomingWorks(today),
    weekReportsIn(period.from, period.to),
  ]);
  const allocation = allocatedUpTo(works, today);
  const remarks = await remarksOf(period, reports);
  const live = reportFigures({ rows, period, today, allocation, remarks });
  const weeks = weeksIn(period.from, period.to).map((w) => {
    const r = reports.get(istWeekStart(w.from));
    return {
      ...w,
      monday: istWeekStart(w.from),
      status: r?.status ?? 'draft',
      preparedBy: r?.preparedBy?.name ?? '',
      reviewedBy: r?.reviewedBy?.name ?? '',
      submittedAt: r?.submittedAt ?? null,
      approvedAt: r?.approvedAt ?? null,
    };
  });
  let figures = live;
  const changes = [];
  for (const w of weeks) {
    const r = reports.get(w.monday);
    // only a whole week of the period can be set against what was handed in (its rows are all loaded)
    if (!r || r.status === 'draft' || !r.snapshot?.records || w.from !== w.monday || w.to !== addDays(w.monday, 6)) continue;
    const now = period.kind === 'week' ? live : reportFigures({ rows, period: weekPeriod(w.monday), today, allocation });
    const items = changedSince(r.snapshot.records, weekCounts(now));
    if (items.length) changes.push({ week: w.label, monday: w.monday, status: r.status, items });
    if (period.kind === 'week' && r.snapshot.figures) figures = { ...r.snapshot.figures, remarks, handedIn: r.status };
  }
  const monthNote = period.kind === 'month' ? await CrmMonthNote.findOne({ month: period.month }).lean() : null;
  return { figures, weeks, check: reportStatus(period, weeks, today), changes, monthRemark: str(monthNote?.remark), rows };
};

/// One week's form: the registers' counts (or, once handed in, the counts as they were then), what was typed, the Auto figures, the
/// week's lists, the workflow state and what still stops it being handed in.
export const weekViewFor = async ({ day, today }) => {
  const week = weekPeriod(day);
  const month = monthPeriod(week.to.slice(0, 7));
  const from = month.from < week.from ? month.from : week.from;
  const [rows, works, doc] = await Promise.all([loadRegisters({ from, to: week.to, today }), upcomingWorks(today), CrmWeekReport.findOne({ weekFrom: week.from }).lean()]);
  const allocation = allocatedUpTo(works, today);
  const live = reportFigures({ rows, period: week, today, allocation });
  const kept = doc && doc.status !== 'draft' && doc.snapshot ? doc.snapshot : null;
  const figures = kept?.figures ?? live;
  const records = kept?.records ?? weekCounts(live);
  const typed = { overrides: {}, notes: {}, mainPendingReason: '', staffAllocatedUpTo: '', ...(doc?.typed ?? {}) };
  const effective = effectiveCounts(records);
  const monthTrials = inRange(rows.trials ?? [], month.from, week.to, (r) => String(r.cells.bookedOn ?? '').slice(0, 10)).length;
  const R = (k) => inRange(rows[k] ?? [], week.from, week.to);
  const lists = {
    negativeReviews: R('reviews').filter((r) => r.cells.negative === true),
    pendingForms: R('verification').filter((r) => r.cells.filled !== true),
    pendingPhotos: R('photos').filter((r) => r.cells.received !== true),
    outsource: R('outsource'),
    shoots: R('shoots').filter((r) => r.cells.status !== 'Cancelled'),
    leave: R('leave'),
    changes: R('changes'),
    staff: (rows.staff ?? []).filter((r) => (str(r.cells.decision) || 'Pending') === 'Pending'),
  };
  return {
    week,
    status: doc?.status ?? 'draft',
    preparedBy: doc?.preparedBy?.name ?? '',
    preparedById: doc?.preparedBy?.userId ? String(doc.preparedBy.userId) : '',
    reviewedBy: doc?.reviewedBy?.name ?? '',
    submittedAt: doc?.submittedAt ?? null,
    approvedAt: doc?.approvedAt ?? null,
    history: doc?.history ?? [],
    // one plain line: approved by whom and when, handed in, or a draft
    check: reportStatus(
      week,
      [{ monday: week.from, status: doc?.status ?? 'draft', preparedBy: doc?.preparedBy?.name ?? '', reviewedBy: doc?.reviewedBy?.name ?? '', submittedAt: doc?.submittedAt, approvedAt: doc?.approvedAt }],
      today,
    ),
    figures,
    records,
    typed,
    effective,
    // each count's { erp, hand } (a week handed in before the split was kept has none)
    sources: figures.sources ?? null,
    // numbers typed over the counts before 2026-12-21: history only
    legacy: legacyTyped(typed.overrides, records),
    // a week handed in: the counts that are different now
    changed: kept ? changedSince(records, weekCounts(live)) : [],
    auto: {
      trialsBookedMonth: monthTrials,
      monthLabel: month.label,
      latestFormSentOn: figures.verification.latestSentOn,
      averageRating: figures.reviews.average,
      leaveApplied: figures.leave.applied,
      staffAllocatedUpTo: allocation.upTo,
      mainPendingReason: figures.photos.reasons.find((r) => r.label !== 'No reason yet')?.label ?? '',
    },
    lists,
    missing: missingForSubmit({ rows, period: week, typed, effective }),
    rows,
  };
};
