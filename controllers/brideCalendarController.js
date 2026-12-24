import { brideRecordFor, saveBrideRecord } from '../services/brideRecord.js';
import { calendarPdf, calendarRows, calendarXlsx, artistNote, typesOf } from '../services/calendarExport.js';
import { calendarViewerOf, leaveClashes, marksFor, rangeOf } from '../services/calendarMarks.js';
import { todayIst } from '../utils/istDate.js';
import { fail, route } from './crmHttp.js';

// The bride record (/api/bride-record) and the calendar's other types, the leave clash check and the calendar export (/api/calendar-marks)
// — the CRM report's "Other points" (services/brideRecord.js, services/calendarMarks.js, services/calendarExport.js).

// @route GET /api/bride-record/:bookingId
export const getBrideRecord = route(async (req, res) => {
  const r = await brideRecordFor(req.params.bookingId, { user: req.user, today: todayIst() });
  if (!r) fail(404, 'Booking not found.');
  res.json(r);
});

// @route PUT /api/bride-record/:bookingId { instagramId?, outfitLink?, ornamentsLink?, parts?: { makeup | hair | draping: [ids] | null } }
export const putBrideRecord = route(async (req, res) => {
  const r = await saveBrideRecord(req.params.bookingId, req.body, { user: req.user, today: todayIst() });
  if (r.error) fail(r.status, r.error);
  res.json(r.record);
});

// @route GET /api/calendar-marks?from=&to= — shoots, approved leave and each work's team
export const getMarks = route(async (req, res) => {
  const range = rangeOf(req.query);
  if (range.error) fail(400, range.error);
  res.json(await marksFor({ ...range, user: req.user }));
});

// @route GET /api/calendar-marks/leave-clashes/:leaveId — what the person already has on the leave's days (HR is warned)
export const getLeaveClashes = route(async (req, res) => {
  if (calendarViewerOf(req.user).own) fail(403, 'Only HR and managers check leave clashes.');
  const r = await leaveClashes(req.params.leaveId);
  if (!r) fail(404, 'Leave request not found.');
  res.json(r);
});

// @route GET /api/calendar-marks/export/count?from=&to=&types=&artist= — how many rows each type would have in the file: the export
// dialog's preview (2026-12-24). The same rows as the export, so the numbers always match the file (a work on two days = two rows).
export const countCalendarExport = route(async (req, res) => {
  const range = rangeOf(req.query);
  if (range.error) fail(400, range.error);
  const types = typesOf(req.query.types);
  const rows = await calendarRows({ ...range, types, artist: String(req.query.artist ?? 'all'), user: req.user });
  const counts = Object.fromEntries(types.map((t) => [t, (rows[t] ?? []).length]));
  res.json({ ...range, counts, total: Object.values(counts).reduce((a, b) => a + b, 0) });
});

// @route GET /api/calendar-marks/export?from=&to=&types=works,trials,shoots,leave|all&artist=&format=pdf|xlsx
export const exportCalendar = route(async (req, res) => {
  const range = rangeOf(req.query);
  if (range.error) fail(400, range.error);
  const format = String(req.query.format ?? 'pdf').toLowerCase();
  if (!['pdf', 'xlsx'].includes(format)) fail(400, 'format must be pdf or xlsx.');
  const types = typesOf(req.query.types);
  const artist = String(req.query.artist ?? 'all');
  const rows = await calendarRows({ ...range, types, artist, user: req.user });
  const meta = { ...range, types, rows, who: await artistNote(artist, req.user), exportedOn: todayIst(), exportedBy: req.user?.name ?? '' };
  const tag = types.length === 4 ? 'All' : types.map((t) => t[0].toUpperCase() + t.slice(1)).join('_');
  const name = `Calendar_${tag}_${range.from}_to_${range.to}.${format}`;
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  if (format === 'xlsx') {
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return res.send(await calendarXlsx(meta));
  }
  res.setHeader('Content-Type', 'application/pdf');
  const pdf = calendarPdf(meta);
  pdf.pipe(res);
  pdf.end();
});
