import PDFDocument from 'pdfkit';
import mongoose from 'mongoose';
import Associate from '../models/Associate.js';
import Employee from '../models/Employee.js';
import Trial from '../models/Trial.js';
import { teamLine } from '../utils/brideTeam.js';
import { workDaysOf } from '../utils/crmRegisters.js';
import { loadBrideTeams } from './brideRecord.js';
import { CALENDAR_TYPES, calendarViewerOf, isShootMakeupWork, leaveIn, shootsIn, worksIn } from './calendarMarks.js';
import { BRAND } from './crmReportExport.js';
import { worksOfBookings } from './associates.js';

// THE CALENDAR AS A FILE (the CRM report's "Other points": "extract each type, or all, as PDF or Excel"): works, trials, shoots and
// approved leave for any dates (at most two months), for everyone or one artist (the calendar's own staff filter: all · unassigned ·
// associates · one person). PDF = A4 landscape, one table per type; Excel = one sheet per type (and "All" when there are several).

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const lc = (s) => String(s ?? '').trim().toLowerCase();
const TYPE_LABELS = { works: 'Works', trials: 'Trials', shoots: 'Shoots', leave: 'Leave' };
const HEAD = ['Date', 'Time', 'Client / title', 'What', 'Who', 'Status'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (d, year = false) => {
  const [y, m, dd] = String(d ?? '').slice(0, 10).split('-').map(Number);
  if (!y || !m || !dd) return String(d ?? '');
  return `${String(dd).padStart(2, '0')} ${MONTHS[m - 1]}${year ? ` ${y}` : ''}`;
};

/** The types asked for ("works,leave" | "all") → the known ones, in calendar order; none / unknown → all. */
export const typesOf = (raw) => {
  const asked = String(raw ?? '').split(',').map((t) => lc(t)).filter(Boolean);
  if (!asked.length || asked.includes('all')) return [...CALENDAR_TYPES];
  const out = CALENDAR_TYPES.filter((t) => asked.includes(t));
  return out.length ? out : [...CALENDAR_TYPES];
};

const staffOf = (b) => [...(b.assignedStaff ?? []), ...(b.bookingItems ?? []).flatMap((it) => it?.assignedStaff ?? [])].filter((s) => s && s.roleType !== 'driver');

/** Does a list of people pass the staff filter? [ids] = their employee ids; [associates] = the associates' ids. */
const passes = (ids, filter, associates) => {
  if (filter === 'all') return true;
  if (filter === 'unassigned') return ids.length === 0;
  if (filter === 'associates') return ids.some((id) => associates.has(id));
  return ids.includes(filter);
};

const workTime = (b, d) => {
  const it = (b.bookingItems ?? []).find((x) => (x.selectedDates ?? []).map((s) => String(s).slice(0, 10)).includes(d));
  if (it?.startTime) return [it.startTime, it.endTime].filter(Boolean).join(' – ');
  return '';
};
const workService = (b, d) => {
  const items = (b.bookingItems ?? []).filter((x) => (x.selectedDates ?? []).map((s) => String(s).slice(0, 10)).includes(d));
  const names = items.map((x) => String(x.service ?? '').trim()).filter(Boolean);
  return names.length ? [...new Set(names)].join(', ') : String(b.service ?? '').trim();
};
const STATUS = (s) => {
  const t = String(s ?? '').replace(/_/g, ' ').trim();
  return t ? t[0].toUpperCase() + t.slice(1) : '';
};

/** The rows of each type → { works: [[…6 cells]], trials, shoots, leave } (only the types asked for), each sorted by date and time. */
export const calendarRows = async ({ from, to, types, artist = 'all', user }) => {
  const viewer = calendarViewerOf(user);
  // an artist exports her own calendar, whatever she asks for
  const filter = viewer.own ? viewer.employeeId || '-' : String(artist || 'all');
  const associates = new Set((await Employee.find({ isAssociate: true }).select('_id').lean()).map(idOf));
  const out = {};
  if (types.includes('works')) {
    const all = await worksIn(from, to);
    // the associates of each work (the Associates list, not staff): found by the filter and named in the team; "Not assigned" is about our own team
    const outside = new Map();
    for (const w of await worksOfBookings(all.map((b) => b._id))) if (!w.typed && w.state !== 'settle') outside.set(w.bookingId, [...(outside.get(w.bookingId) ?? []), w]);
    const outsideOf = (b) => outside.get(idOf(b)) ?? [];
    const works = all
      // a Marketing shoot's makeup is listed as its shoot when shoots are exported too
      .filter((b) => !(types.includes('shoots') && isShootMakeupWork(b)))
      .filter((b) => passes([...new Set(staffOf(b).map((s) => idOf(s.employeeId)).filter(Boolean))], filter, associates) || (filter === 'associates' ? outsideOf(b).length > 0 : outsideOf(b).some((w) => w.associateId === filter)));
    const teams = await loadBrideTeams(works);
    const rows = [];
    for (const b of works) {
      for (const d of workDaysOf(b).filter((x) => x >= from && x <= to)) {
        rows.push([d, workTime(b, d), `${b.customerName ?? ''}${b.bookingNumber ? ` (${b.bookingNumber})` : ''}`, workService(b, d), [teamLine(teams.get(idOf(b))) || 'Not assigned', ...outsideOf(b).filter((w) => w.days.includes(d)).map((w) => `${w.associateName} (Associate)`)].join(', '), STATUS(b.status)]);
      }
    }
    out.works = rows.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  }
  if (types.includes('trials')) {
    const trials = await Trial.find({ trialDate: { $gte: from, $lte: `${to}\uffff` } }) // a YYYY-MM-DD string (some carry a time after it).select('trialNumber clientName trialDate startTime endTime status assignedStaff trialItems.packageName trialItems.lookLabel').lean();
    out.trials = trials
      .filter((t) => passes((t.assignedStaff ?? []).map((s) => idOf(s.employeeId)).filter(Boolean), filter, associates))
      .map((t) => [
        String(t.trialDate ?? '').slice(0, 10),
        [t.startTime, t.endTime].filter(Boolean).join(' – '),
        `${t.clientName ?? ''}${t.trialNumber ? ` (${t.trialNumber})` : ''}`,
        (t.trialItems ?? []).map((x) => x.lookLabel || x.packageName).filter(Boolean).join(', ') || 'Trial',
        (t.assignedStaff ?? []).map((s) => String(s.artistName ?? '').trim()).filter(Boolean).join(', ') || 'Not assigned',
        STATUS(t.status),
      ])
      .sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  }
  if (types.includes('shoots')) {
    const shoots = (await shootsIn(from, to, viewer)).filter((s) => passes(s.crew.map((c) => c.employeeId).filter(Boolean), filter, associates));
    out.shoots = shoots.map((s) => [s.date, s.time, s.title, [s.shootType, s.place].filter(Boolean).join(' · '), s.crew.map((c) => c.name).filter(Boolean).join(', '), STATUS(s.status)]);
  }
  if (types.includes('leave')) {
    const leave = (await leaveIn(from, to, viewer)).filter((l) => passes([l.employeeId], filter, associates));
    out.leave = leave.map((l) => [
      l.from === l.to ? l.from : `${l.from} to ${l.to}`,
      l.halfDay ? (l.halfDay === 'first' ? 'First half' : 'Second half') : 'Full day',
      l.name,
      [l.leaveType, l.reason].filter(Boolean).join(' — ') || 'Leave',
      l.role ? STATUS(l.role) : '',
      'Approved',
    ]);
  }
  return out;
};

/** The words for who the file is for: "Everyone", "Not assigned", "All associates" or the person's name. */
export const artistNote = async (artist, user) => {
  const viewer = calendarViewerOf(user);
  const id = viewer.own ? viewer.employeeId : String(artist || 'all');
  if (id === 'all') return 'Everyone';
  if (id === 'unassigned') return 'Not assigned';
  if (id === 'associates') return 'All associates';
  if (!mongoose.isValidObjectId(id)) return 'One person';
  return (await Employee.findById(id).select('name').lean())?.name ?? (await Associate.findById(id).select('name').lean())?.name ?? 'One person';
};

// ── PDF ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const W = 841.89;
const H = 595.28;
const M = 26;
const COLS = [0.085, 0.085, 0.19, 0.19, 0.36, 0.09];
const WRAP = new Set([2, 3, 4]); // client, what, who: up to two lines

export const calendarPdf = ({ rows, types, from, to, who, exportedOn, exportedBy }) => {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 0, bufferPages: true, info: { Title: `Calendar ${from} to ${to}`, Author: 'Team N Makeovers' } });
  const width = W - 2 * M;
  const text = (t, x, y, w, o = {}) =>
    doc
      .font(o.bold ? 'Helvetica-Bold' : 'Helvetica')
      .fontSize(o.size ?? 8)
      .fillColor(o.color ?? BRAND.ink)
      .text(String(t ?? ''), x, y, { width: w, height: (o.size ?? 8) * 1.25 * (o.lines ?? 1), lineBreak: (o.lines ?? 1) > 1, ellipsis: true, align: o.align ?? 'left' });
  // how many lines (1 or 2) a cell needs at 8 pt
  const linesOf = (t, w) => (doc.font('Helvetica').fontSize(8).widthOfString(String(t ?? '')) > w ? 2 : 1);
  const cellText = (c, j) => {
    const v = String(c ?? '');
    if (j !== 0) return v || '-';
    const m = /^(\d{4}-\d{2}-\d{2})(?: to (\d{4}-\d{2}-\d{2}))?$/.exec(v);
    return m ? (m[2] ? `${day(m[1])} – ${day(m[2])}` : day(m[1])) : v || '-';
  };
  const page = (first = false) => {
    if (!first) doc.addPage({ size: 'A4', layout: 'landscape', margin: 0 });
    doc.rect(0, 0, W, H).fill(BRAND.bg);
    doc.rect(0, 0, W, 56).fill(BRAND.maroon);
    text(`Team N Makeovers · Calendar — ${types.map((t) => TYPE_LABELS[t]).join(', ')}`, M, 14, width, { bold: true, size: 15, color: '#FFFFFF' });
    text(`${day(from, true)} – ${day(to, true)}  ·  ${who}  ·  Exported ${day(exportedOn, true)}${exportedBy ? ` by ${exportedBy}` : ''}`, M, 36, width, { size: 8.5, color: BRAND.goldText });
    doc.y = 72;
  };
  const headRow = () => {
    const y = doc.y;
    doc.rect(M, y, width, 16).fill(BRAND.panel);
    let x = M;
    HEAD.forEach((h, j) => {
      text(h, x + 5, y + 4.5, width * COLS[j] - 10, { bold: true });
      x += width * COLS[j];
    });
    doc.y = y + 16;
  };
  page(true);
  for (const t of types) {
    const list = rows[t] ?? [];
    if (doc.y + 60 > H - 30) page();
    const y0 = doc.y;
    text(`${TYPE_LABELS[t]} (${list.length})`, M, y0, width, { bold: true, size: 12, color: BRAND.maroon });
    doc.y = y0 + 20;
    if (!list.length) {
      const y = doc.y;
      text(`No ${TYPE_LABELS[t].toLowerCase()} on these dates.`, M, y, width, { color: BRAND.muted });
      doc.y = y + 22;
      continue;
    }
    headRow();
    for (const r of list) {
      const lines = Math.max(1, ...r.map((c, j) => (WRAP.has(j) ? linesOf(cellText(c, j), width * COLS[j] - 10) : 1)));
      const rowH = lines === 1 ? 16 : 26;
      if (doc.y + rowH > H - 30) {
        page();
        headRow();
      }
      const y = doc.y;
      let x = M;
      r.forEach((c, j) => {
        text(cellText(c, j), x + 5, y + 4.5, width * COLS[j] - 10, { lines: WRAP.has(j) ? lines : 1 });
        x += width * COLS[j];
      });
      doc.moveTo(M, y + rowH).lineTo(M + width, y + rowH).lineWidth(0.5).strokeColor(BRAND.border).stroke();
      doc.y = y + rowH;
    }
    doc.y += 14;
  }
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    text(`Calendar · Team N Makeovers · Page ${i + 1} of ${range.count}`, 0, H - 18, W, { size: 7, color: BRAND.muted, align: 'center' });
  }
  return doc;
};

// ── Excel ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const calendarXlsx = async ({ rows, types, from, to, who, exportedOn, exportedBy }) => {
  const { default: XLSX } = await import('xlsx');
  const wb = XLSX.utils.book_new();
  const top = [['Team N Makeovers — Calendar'], ['Dates', `${from} to ${to}`], ['For', who], ['Exported', exportedOn, exportedBy ?? ''], []];
  const sheet = (aoa) => {
    const s = XLSX.utils.aoa_to_sheet(aoa);
    s['!cols'] = [{ wch: 22 }, { wch: 14 }, { wch: 30 }, { wch: 30 }, { wch: 50 }, { wch: 14 }];
    return s;
  };
  if (types.length > 1) {
    const all = types.flatMap((t) => (rows[t] ?? []).map((r) => [TYPE_LABELS[t], ...r])).sort((a, b) => String(a[1]).localeCompare(String(b[1])));
    const s = XLSX.utils.aoa_to_sheet([...top, ['Type', ...HEAD], ...all]);
    s['!cols'] = [{ wch: 10 }, { wch: 22 }, { wch: 14 }, { wch: 30 }, { wch: 30 }, { wch: 50 }, { wch: 14 }];
    XLSX.utils.book_append_sheet(wb, s, 'All');
  }
  for (const t of types) XLSX.utils.book_append_sheet(wb, sheet([...top, HEAD, ...(rows[t] ?? [])]), TYPE_LABELS[t]);
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
};
