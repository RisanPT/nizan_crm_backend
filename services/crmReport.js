import CrmMonthNote from '../models/CrmMonthNote.js';
import CrmWeekReport from '../models/CrmWeekReport.js';
import { inRange } from '../utils/crmRegisters.js';
import {
  allocatedUpTo,
  effectiveCounts,
  missingForSubmit,
  monthPeriod,
  reportFigures,
  weekCounts,
  weekPeriod,
  weeksIn,
} from '../utils/crmReportFigures.js';
import { istWeekStart } from '../utils/istDate.js';
import { loadRegisters, upcomingWorks } from './crmRegisterData.js';

// THE CRM WEEKLY & MONTHLY REPORT, loaded: the dashboard for a period (the registers added up), and one week's form with its workflow.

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

/// The dashboard for [period] as of [today].
export const dashboardFor = async ({ period, today }) => {
  const [rows, works, reports] = await Promise.all([
    loadRegisters({ from: period.from, to: period.to, today }),
    upcomingWorks(today),
    weekReportsIn(period.from, period.to),
  ]);
  const allocation = allocatedUpTo(works, today);
  const remarks = await remarksOf(period, reports);
  const figures = reportFigures({ rows, period, today, allocation, remarks });
  const weeks = weeksIn(period.from, period.to).map((w) => {
    const r = reports.get(istWeekStart(w.from));
    return { ...w, monday: istWeekStart(w.from), status: r?.status ?? 'draft', preparedBy: r?.preparedBy?.name ?? '', reviewedBy: r?.reviewedBy?.name ?? '' };
  });
  const monthNote = period.kind === 'month' ? await CrmMonthNote.findOne({ month: period.month }).lean() : null;
  return { figures, weeks, monthRemark: str(monthNote?.remark), rows };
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
  const effective = effectiveCounts(records, typed.overrides);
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
    figures,
    records,
    typed,
    effective,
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
