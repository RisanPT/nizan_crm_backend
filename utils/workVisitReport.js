// THE ARTIST WORK-TIME REPORT (2026-12-22, pure — tests/workVisitReport.test.js), from the day-of visits (utils/workVisit.js).
//   travel   = Start Trip → arrival code (unknown when the trip was started at the venue)
//   work     = arrival code → Complete Work            ← the figure artists improve
//   closing  = Complete Work → completion code
// • A work time over 16 h is a forgotten Complete: shown on its row (flag "long"), left out of every average.
// • "vs team": each closed work is compared with the average of ALL leads' works of the same package(s) in the period; the artist's
//   figure is the mean of those ratios, as a %  (−10 = 10 % quicker than the team). Only package groups with at least 3 works count.
// • Not closed: a past work day that was started but never closed.
import { durationsOf, stageOf, BYPASS_REASONS, PAYMENT_MODES } from './workVisit.js';

/**
 * What the report leaves out of each visit: the client codes, the review token, the sends, where the review came from.
 * Name the code itself (`arrivalGate.otp`), never the whole gate: the model already hides the code (select: false), and MongoDB refuses a
 * query that leaves out both a field and something inside it ("Path collision at arrivalGate.otp").
 */
export const REPORT_HIDDEN_FIELDS =
  '-arrivalGate.otp -completionGate.otp -reviewToken -arrivalSends -reviewSends -review.ip -review.userAgent';

export const LONG_WORK_MS = 16 * 3600 * 1000;
const MIN_GROUP = 3;

const avg = (xs) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
const avg1 = (xs) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null);
const keyOf = (v) => [...(v.packages ?? [])].map((p) => String(p).trim()).filter(Boolean).sort().join(' + ') || 'Work';

/** One visit as a report row. */
export const reportRow = (v, today) => {
  const d = durationsOf(v);
  const long = d.workMs != null && d.workMs > LONG_WORK_MS;
  const stage = stageOf(v);
  return {
    id: String(v._id ?? ''),
    bookingId: String(v.booking ?? ''),
    bookingNumber: v.bookingNumber ?? '',
    customerName: v.customerName ?? '',
    day: v.day,
    leadId: String(v.leadId ?? ''),
    leadName: v.leadName ?? '',
    packages: keyOf(v),
    stage,
    notClosed: stage !== 'done' && Boolean(today) && v.day < today,
    travelMs: d.travelMs,
    workMs: d.workMs,
    closingMs: d.closingMs,
    long,
    arrivalBypass: v.arrivalBypass?.reason ? BYPASS_REASONS[v.arrivalBypass.reason] ?? v.arrivalBypass.reason : '',
    completionBypass: v.completionBypass?.reason ? BYPASS_REASONS[v.completionBypass.reason] ?? v.completionBypass.reason : '',
    payment: PAYMENT_MODES[v.paymentMode] ?? '',
    artistRating: v.review?.submittedAt ? v.review.artistRating : null,
    makeupRating: v.review?.submittedAt ? v.review.makeupRating : null,
    reviewNote: v.review?.submittedAt ? v.review.note ?? '' : '',
  };
};

const usable = (r) => r.workMs != null && !r.long;

/** Totals of [rows] (one artist's, or everyone's). [teamAvg] = package group → average work ms (groups with enough works). */
const totals = (rows, teamAvg) => {
  const worked = rows.filter(usable);
  const ratios = worked.filter((r) => teamAvg.has(r.packages)).map((r) => r.workMs / teamAvg.get(r.packages));
  const rated = rows.filter((r) => r.artistRating != null);
  return {
    works: rows.length,
    closed: rows.filter((r) => r.stage === 'done').length,
    notClosed: rows.filter((r) => r.notClosed).length,
    avgWorkMs: avg(worked.map((r) => r.workMs)),
    avgTravelMs: avg(rows.filter((r) => r.travelMs != null).map((r) => r.travelMs)),
    avgClosingMs: avg(rows.filter((r) => r.closingMs != null).map((r) => r.closingMs)),
    vsTeamPct: ratios.length ? Math.round((ratios.reduce((a, b) => a + b, 0) / ratios.length - 1) * 100) : null,
    arrivalBypasses: rows.filter((r) => r.arrivalBypass).length,
    completionBypasses: rows.filter((r) => r.completionBypass).length,
    longWorks: rows.filter((r) => r.long).length,
    reviews: rated.length,
    avgArtistRating: avg1(rated.map((r) => r.artistRating)),
    avgMakeupRating: avg1(rated.map((r) => r.makeupRating)),
    lowRatings: rated.filter((r) => r.artistRating <= 3 || r.makeupRating <= 3).length,
  };
};

/**
 * The report over [visits] (all leads of the period — the team averages need everyone). [employeeId] narrows the artists and rows
 * to one person (her "My Time"); the team comparison still uses everyone.
 */
export const buildWorkTimeReport = (visits, { today = '', employeeId = '' } = {}) => {
  const all = (visits ?? []).map((v) => reportRow(v, today));

  const groups = new Map();
  for (const r of all.filter(usable)) groups.set(r.packages, [...(groups.get(r.packages) ?? []), r.workMs]);
  const teamAvg = new Map([...groups].filter(([, xs]) => xs.length >= MIN_GROUP).map(([k, xs]) => [k, avg(xs)]));

  const rows = employeeId ? all.filter((r) => r.leadId === String(employeeId)) : all;

  const byLead = new Map();
  for (const r of rows) byLead.set(r.leadId, [...(byLead.get(r.leadId) ?? []), r]);
  const artists = [...byLead.values()]
    .map((rs) => ({ employeeId: rs[0].leadId, name: rs[0].leadName, ...totals(rs, teamAvg) }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const packages = [...groups]
    .map(([label, xs]) => ({ label, works: xs.length, avgWorkMs: avg(xs), counted: xs.length >= MIN_GROUP }))
    .sort((a, b) => b.works - a.works || a.label.localeCompare(b.label));

  return {
    summary: totals(rows, teamAvg),
    artists,
    packages,
    rows: [...rows].sort((a, b) => b.day.localeCompare(a.day) || a.leadName.localeCompare(b.leadName)),
  };
};
