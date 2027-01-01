import PDFDocument from 'pdfkit';
import { REGISTERS } from '../utils/crmRegisters.js';
import { OVERRIDE_FIELDS } from '../utils/crmReportFigures.js';
import { drawLine, drawLines, linesHeight, textLines } from './pdfText.js';

// THE CRM WEEKLY & MONTHLY REPORT as files (the PDF's "Export"):
//   PDF   the dashboard summary with its charts and remarks, A4 (landscape, like the report's own pages)
//   Excel one summary sheet, plus one sheet per register
// Both show the period, who exported it and when. Colours and the chart rules are the report's own guide: bars for
// counts and comparisons, rings for completion, stars for rating — and always the number beside the graphic.

// The app's own Team N brand (Nizan_crm lib/core/theme/app_theme.dart): burgundy, gold, the warm ground and hairlines.
export const BRAND = {
  maroon: '#601A29', // the brand burgundy: the header band, Nizan, bars and rings
  deep: '#3E111B', // the sidebar's deep burgundy: the dark boxes
  light: '#8F2E43', // the lighter burgundy
  gold: '#C9A66B', // the brand gold: Team
  goldText: '#E9D9B8', // light gold for text on burgundy
  panel: '#F2EDE4',
  soft: '#F6E9EC',
  bg: '#F5F3EF',
  border: '#ECE6DE',
  ink: '#1C1A19',
  muted: '#8C837B',
};
const NIZAN = BRAND.maroon;
const PRIMARY = BRAND.maroon;
const TEAM = BRAND.gold;
const PANEL = BRAND.panel;
const BG = BRAND.bg;
const BORDER = BRAND.border;
const INK = BRAND.ink;
const MUTED = BRAND.muted;
const W = 841.89;
const H = 595.28;
const M = 22;
const GAP = 12;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (d, year = false) => {
  if (!d) return '—';
  const [y, m, dd] = String(d).slice(0, 10).split('-').map(Number);
  return `${String(dd).padStart(2, '0')} ${MONTHS[m - 1]}${year ? ` ${y}` : ''}`;
};
const n = (v) => (v == null ? '—' : String(v));

const card = (doc, x, y, w, h, title) => {
  doc.save().roundedRect(x, y, w, h, 8).lineWidth(0.8).fillAndStroke('#FFFFFF', BORDER).restore();
  if (title) drawLine(doc, title, x + 14, y + 12, w - 28, { bold: true, size: 11, color: INK });
};
const label = (doc, text, x, y, w, opts = {}) =>
  drawLine(doc, text, x, y, w, { bold: opts.bold === true, size: opts.size ?? 8, color: opts.color ?? INK, align: opts.align ?? 'left' });
const bar = (doc, x, y, w, h, frac, color, track = PANEL) => {
  doc.save().roundedRect(x, y, w, h, h / 2).fill(track).restore();
  const f = Math.max(0, Math.min(1, frac || 0));
  if (f > 0) doc.save().roundedRect(x, y, Math.max(h, w * f), h, h / 2).fill(color).restore();
};
const split = (doc, x, y, w, h, a, b) => {
  const total = a + b;
  doc.save().roundedRect(x, y, w, h, 4).fill(total ? TEAM : PANEL).restore();
  if (total && a) doc.save().roundedRect(x, y, Math.max(6, (w * a) / total), h, 4).fill(NIZAN).restore();
};
const ring = (doc, cx, cy, r, frac, big, small) => {
  doc.save().circle(cx, cy, r).lineWidth(13).strokeColor(PANEL).stroke().restore();
  const f = Math.max(0, Math.min(0.9999, frac || 0));
  if (f > 0) {
    const a = -Math.PI / 2 + f * 2 * Math.PI;
    const x1 = cx + r * Math.cos(a);
    const y1 = cy + r * Math.sin(a);
    doc.save().path(`M ${cx} ${cy - r} A ${r} ${r} 0 ${f > 0.5 ? 1 : 0} 1 ${x1} ${y1}`).lineWidth(13).strokeColor(PRIMARY).stroke().restore();
  }
  label(doc, big, cx - r, cy - 11, r * 2, { bold: true, size: 17, align: 'center' });
  label(doc, small, cx - r, cy + 8, r * 2, { size: 7, color: MUTED, align: 'center' });
};
const star = (doc, cx, cy, r, fill) => {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 ? r * 0.45 : r;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    pts.push([cx + rad * Math.cos(a), cy + rad * Math.sin(a)]);
  }
  doc.save().polygon(...pts).fill(fill).restore();
};

const header = (doc, title, sub) => {
  doc.rect(0, 0, W, H).fill(BG);
  doc.rect(0, 0, W, 58).fill(NIZAN);
  drawLine(doc, title, M, 14, W - 2 * M, { bold: true, size: 17, color: '#FFFFFF' });
  drawLine(doc, sub, M, 37, W - 2 * M, { size: 8.5, color: BRAND.goldText });
};

// "ERP 6 · by hand 3" at the top right of a card, when some of its count came from rows added by hand
const hand = (f, key) => f.sources?.[key]?.hand ?? 0;
const srcTag = (doc, f, key, x, y, w) => {
  const s = f.sources?.[key];
  if (!s?.hand) return;
  label(doc, `ERP ${s.erp} · added by hand ${s.hand}`, x + w - 194, y + 14, 180, { size: 7, color: PRIMARY, align: 'right', bold: true });
};

/// Where the numbers come from: the rows added by hand, and by whom.
export const sourceLines = (f) => {
  const out = [];
  const bh = f.byHand;
  if (bh?.total) {
    const parts = bh.registers.map((r) => `${r.title} ${r.count}${r.people.length ? ` (${r.people.join(', ')})` : ''}`);
    out.push(`Added by hand this period: ${bh.total} row${bh.total === 1 ? '' : 's'} — ${parts.join('; ')}. Everything else is from the ERP.`);
  } else if (bh) {
    out.push('Every number is from the ERP — no rows were added by hand this period.');
  }
  return out;
};

const periodLine = (period, meta) => {
  const what = period.kind === 'week' ? `Weekly report: ${period.label}` : period.kind === 'month' ? `Monthly report: ${period.label} (${day(period.from)} – ${day(period.to)})` : `Report: ${period.label}`;
  return `${what}  ·  Exported ${day(meta.exportedOn, true)}${meta.exportedBy ? ` by ${meta.exportedBy}` : ''}`;
};

/// The report as a PDF (a PDFKit document — pipe it, then end it).
export const crmReportPdf = ({ figures, period, meta }) => {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 0, bufferPages: true, info: { Title: `CRM Report ${period.label}`, Author: 'Team N Makeovers' } });
  drawCrmReport(doc, { figures, period, meta });
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    drawLine(doc, `CRM Weekly and Monthly Report · Team N Makeovers · Page ${i + 1} of ${range.count}`, 0, H - 16, W, { size: 7, color: MUTED, align: 'center' });
  }
  return doc;
};

/// The report's three landscape pages (the dashboard; a fourth when the remarks are long), drawn into [doc] from its current page on — the
/// page must be A4 landscape.
/// No page footers: the file that holds them writes its own (the weekly form's PDF puts these pages before the form).
export const drawCrmReport = (doc, { figures: f, period, meta }) => {
  const colW = (W - 2 * M - GAP) / 2;
  const x2 = M + colW + GAP;

  // ── page 1: the KPIs, 1 clients, 2 Nizan vs Team, 3 trials, 4 verification
  header(doc, 'Team N Makeovers · CRM Weekly & Monthly Report', periodLine(period, meta));
  const byHand = (key) => (hand(f, key) ? ` · ${hand(f, key)} by hand` : '');
  const kpis = [
    ['Clients handled', n(f.kpis.clients), `${period.kind === 'month' ? `in ${period.label.split(' ')[0]}` : 'in the period'}${byHand('clientsTotal')}`],
    ['Works completed', n(f.works.completed.total), `Nizan ${f.works.completed.nizan} · Team ${f.works.completed.team}`],
    ['Works booked', n(f.works.booked.total), `Nizan ${f.works.booked.nizan} · Team ${f.works.booked.team}`],
    ['Starting messages sent', n(f.works.startingMessages.total), `Nizan ${f.works.startingMessages.nizan} · Team ${f.works.startingMessages.team}`],
    ['Trials completed', `${f.trials.completed}/${f.trials.booked}`, `Complaints: ${f.trials.complaints}`],
    ['Average star rating', f.reviews.average == null ? '—' : f.reviews.average.toFixed(1), `${f.reviews.count} reviews${byHand('reviewsReceived')}`],
  ];
  const kw = (W - 2 * M - 5 * 10) / 6;
  kpis.forEach(([t, v, s], i) => {
    const x = M + i * (kw + 10);
    card(doc, x, 70, kw, 62);
    label(doc, t, x + 10, 80, kw - 20, { size: 7.5, color: MUTED });
    label(doc, v, x + 10, 92, kw - 20, { bold: true, size: 20 });
    label(doc, s, x + 10, 117, kw - 20, { size: 7, color: MUTED });
  });

  const top = 144;
  const h1 = 200;
  card(doc, M, top, colW, h1, '1. Clients handled');
  srcTag(doc, f, 'clientsTotal', M, top, colW);
  label(doc, `${f.clients.total} clients, week by week · new ${f.clients.new} · follow-up ${f.clients.followUp} · support ${f.clients.support}`, M + 14, top + 28, colW - 28, { size: 7.5, color: MUTED });
  const wk = f.clients.weekly;
  const maxC = Math.max(1, ...wk.map((w) => w.count));
  const slot = (colW - 40) / Math.max(1, wk.length);
  wk.forEach((w, i) => {
    const bh = ((h1 - 80) * w.count) / maxC;
    const bx = M + 20 + i * slot + slot / 2 - 14;
    const by = top + h1 - 24 - bh;
    if (bh > 0) doc.save().roundedRect(bx, by, 28, bh, 3).fill(PRIMARY).restore();
    label(doc, String(w.count), bx - 10, by - 11, 48, { bold: true, size: 8, align: 'center' });
    label(doc, w.label, bx - 10, top + h1 - 18, 48, { size: 7, color: MUTED, align: 'center' });
  });

  card(doc, x2, top, colW, h1, '2. Nizan vs Team');
  doc.save().rect(x2 + 14, top + 31, 7, 7).fill(NIZAN).rect(x2 + 58, top + 31, 7, 7).fill(TEAM).restore();
  label(doc, 'Nizan', x2 + 24, top + 30, 30, { size: 7.5 });
  label(doc, 'Team', x2 + 68, top + 30, 30, { size: 7.5 });
  [['Works completed', f.works.completed, 'completedTotal'], ['Works booked', f.works.booked, 'bookedTotal'], ['Starting messages sent', f.works.startingMessages, 'sentTotal']].forEach(([t, s, k], i) => {
    const y = top + 50 + i * 47;
    label(doc, t, x2 + 14, y, colW / 2, { bold: true, size: 8 });
    label(doc, `Total ${s.total}${byHand(k)}`, x2 + colW / 2, y, colW / 2 - 14, { bold: true, size: 8, align: 'right' });
    split(doc, x2 + 14, y + 12, colW - 28, 14, s.nizan, s.team);
    label(doc, `Nizan ${s.nizan}`, x2 + 14, y + 30, colW / 2, { size: 7, color: MUTED });
    label(doc, `Team ${s.team}`, x2 + colW / 2, y + 30, colW / 2 - 14, { size: 7, color: MUTED, align: 'right' });
  });

  const top2 = top + h1 + GAP;
  const h2 = H - top2 - 26;
  card(doc, M, top2, colW, h2, `3. Trials (${period.kind === 'month' ? period.label.split(' ')[0] : 'period'})`);
  const tr = [['Booked', f.trials.booked, BRAND.deep], ['Completed', f.trials.completed, PRIMARY], ['Upcoming', f.trials.upcoming, BRAND.light], ['Postponed', f.trials.postponed, TEAM], ['Cancelled', f.trials.cancelled, TEAM]];
  const maxT = Math.max(1, ...tr.map((t) => t[1]));
  tr.forEach(([t, v, c], i) => {
    const y = top2 + 34 + i * 17;
    label(doc, t, M + 14, y, 70, { size: 7.5 });
    bar(doc, M + 90, y, colW - 140, 9, v / maxT, c);
    label(doc, String(v), M + colW - 44, y, 30, { bold: true, size: 8, align: 'right' });
  });
  const boxY = top2 + 34 + 5 * 17 + 6;
  const boxH = Math.max(28, top2 + h2 - boxY - 10);
  doc.save().roundedRect(M + 14, boxY, colW - 28, boxH, 6).fill(BRAND.deep).restore();
  label(doc, `Trial complaints: ${f.trials.complaints}`, M + 24, boxY + 7, colW - 48, { bold: true, size: 8, color: '#FFFFFF' });
  const cl = f.trials.complaintList.map((c) => c.complaint).filter(Boolean);
  const ctext = cl.length ? `${cl.slice(0, 3).join(', ')}${cl.length > 3 ? '…' : ''}. ${f.trials.complaintsResolved === f.trials.complaints ? (f.trials.complaints > 1 ? 'All resolved.' : 'Resolved.') : `${f.trials.complaintsResolved} resolved.`}` : 'No complaints.';
  label(doc, ctext, M + 24, boxY + 19, colW - 48, { size: 7.5, color: BRAND.goldText });

  card(doc, x2, top2, colW, h2, '4. Verification forms');
  srcTag(doc, f, 'formsSent', x2, top2, colW);
  ring(doc, x2 + 70, top2 + 30 + (h2 - 40) / 2, 40, f.verification.pct == null ? 0 : f.verification.pct / 100, f.verification.pct == null ? '—' : `${f.verification.pct}%`, 'filled');
  [['Forms sent', f.verification.sent], ['Filled by client', f.verification.filled], ['Pending', f.verification.pending]].forEach(([t, v], i) => {
    label(doc, `${t}: ${v}`, x2 + 135, top2 + 45 + i * 18, colW - 150, { size: 9, bold: i === -1 });
  });
  label(doc, 'Each form carries a sent date, filled date and status in the register.', x2 + 14, top2 + h2 - 18, colW - 28, { size: 7, color: MUTED });

  // ── page 2: 5 reviews, 6 photos, 7 outsource, 8 shoots
  doc.addPage({ size: 'A4', layout: 'landscape', margin: 0 });
  header(doc, 'Reviews, photos, outsource and shoots', periodLine(period, meta));
  const p2 = 70;
  const ph = 225;
  card(doc, M, p2, colW, ph, '5. Reviews');
  srcTag(doc, f, 'reviewsReceived', M, p2, colW);
  label(doc, f.reviews.average == null ? '—' : f.reviews.average.toFixed(1), M + 14, p2 + 32, 80, { bold: true, size: 24 });
  for (let i = 0; i < 5; i++) star(doc, M + 20 + i * 15, p2 + 70, 6, (f.reviews.average ?? 0) >= i + 0.5 ? PRIMARY : PANEL);
  label(doc, `${f.reviews.count} reviews`, M + 14, p2 + 80, 90, { size: 7, color: MUTED });
  const maxR = Math.max(1, ...f.reviews.distribution.map((d) => d.count));
  f.reviews.distribution.forEach((d, i) => {
    const y = p2 + 34 + i * 12;
    label(doc, `${d.stars} star`, M + 110, y, 36, { size: 7 });
    bar(doc, M + 146, y + 1, colW - 200, 6, d.count / maxR, PRIMARY);
    label(doc, String(d.count), M + colW - 50, y, 36, { size: 7, align: 'right' });
  });
  label(doc, `Negative comments: ${f.reviews.negative}, by team member`, M + 14, p2 + 100, colW - 28, { bold: true, size: 8 });
  f.reviews.byMember.slice(0, 6).forEach((m, i) => {
    const y = p2 + 116 + i * 17;
    doc.save().moveTo(M + 14, y - 3).lineTo(M + colW - 14, y - 3).lineWidth(0.4).strokeColor(BORDER).stroke().restore();
    label(doc, m.member, M + 14, y, 80, { bold: true, size: 7.5 });
    label(doc, m.comments.slice(0, 2).join(', ') || '—', M + 96, y, colW - 150, { size: 7.5 });
    label(doc, String(m.count), M + colW - 50, y, 36, { bold: true, size: 7.5, align: 'right' });
  });

  card(doc, x2, p2, colW, ph, '6. Bride photo collection');
  srcTag(doc, f, 'photosDue', x2, p2, colW);
  ring(doc, x2 + 70, p2 + 80, 40, f.photos.due ? f.photos.received / f.photos.due : 0, String(f.photos.received), `of ${f.photos.due} brides`);
  label(doc, `Already sent photos: ${f.photos.received}`, x2 + 135, p2 + 62, colW - 150, { size: 9 });
  label(doc, `Pending brides: ${f.photos.pending}`, x2 + 135, p2 + 80, colW - 150, { size: 9 });
  label(doc, 'Reasons for pending', x2 + 14, p2 + 132, colW - 28, { bold: true, size: 8 });
  f.photos.reasons.slice(0, 6).forEach((r, i) => {
    const cw = (colW - 36) / 2;
    const x = x2 + 14 + (i % 2) * (cw + 8);
    const y = p2 + 146 + Math.floor(i / 2) * 24;
    doc.save().roundedRect(x, y, cw, 19, 4).fill(PANEL).restore();
    label(doc, r.label, x + 8, y + 6, cw - 40, { size: 7.5 });
    label(doc, String(r.count), x + cw - 30, y + 6, 22, { bold: true, size: 7.5, align: 'right' });
  });

  const p3 = p2 + ph + GAP;
  const ph3 = H - p3 - 26;
  card(doc, M, p3, colW, ph3, '7. Works given to outsource artists');
  srcTag(doc, f, 'outsourceTotal', M, p3, colW);
  label(doc, String(f.outsource.total), M + 14, p3 + 34, 60, { bold: true, size: 22 });
  label(doc, 'works', M + 14 + (String(f.outsource.total).length * 13) + 6, p3 + 44, 60, { size: 8, color: MUTED });
  const ot = f.outsource.whole + f.outsource.partial;
  doc.save().roundedRect(M + 14, p3 + 70, colW - 28, 18, 5).fill(ot ? TEAM : PANEL).restore();
  if (ot && f.outsource.whole) doc.save().roundedRect(M + 14, p3 + 70, Math.max(8, ((colW - 28) * f.outsource.whole) / ot), 18, 5).fill(PRIMARY).restore();
  label(doc, `Whole work: ${f.outsource.whole}`, M + 14, p3 + 94, colW / 2, { size: 8 });
  label(doc, `Partial work: ${f.outsource.partial}`, M + colW / 2, p3 + 94, colW / 2 - 14, { size: 8, align: 'right' });
  label(doc, f.outsource.byArtist.slice(0, 5).map((a) => `${a.label} ${a.count}`).join(' · ') || '', M + 14, p3 + 112, colW - 28, { size: 7, color: MUTED });

  card(doc, x2, p3, colW, ph3, `8. Shoots conducted: ${f.shoots.count}`);
  srcTag(doc, f, 'shoots', x2, p3, colW);
  const shown = f.shoots.list.slice(0, 5);
  shown.forEach((s, i) => {
    const y = p3 + 34 + i * 22;
    doc.save().roundedRect(x2 + 14, y, 44, 16, 3).fill(PANEL).restore();
    label(doc, day(s.date), x2 + 14, y + 5, 44, { bold: true, size: 7, align: 'center' });
    label(doc, [s.type, s.client].filter(Boolean).join(' · '), x2 + 66, y + 5, colW - 80, { size: 7.5 });
  });
  if (f.shoots.list.length > shown.length) label(doc, `Showing ${shown.length} of ${f.shoots.list.length}. Full list in the shoot register.`, x2 + 14, p3 + ph3 - 16, colW - 28, { size: 7, color: MUTED });

  // ── page 3: 9 leave, 10 & 11 changes, 12 & 13 staff, 14 remarks
  doc.addPage({ size: 'A4', layout: 'landscape', margin: 0 });
  header(doc, 'Leave, changes, staff and remarks', periodLine(period, meta));
  const q1 = 70;
  const qh = 200;
  card(doc, M, q1, colW, qh, '9. Leave applied & HR decision');
  if (f.leave.cancelled) label(doc, `${f.leave.cancelled} taken back by the person`, M + colW - 194, q1 + 14, 180, { size: 7, color: MUTED, align: 'right' });
  const lb = [['Applied', f.leave.applied], ['Sanctioned', f.leave.sanctioned], ['Rejected', f.leave.rejected], ['Pending', f.leave.pending]];
  const lw = (colW - 28 - 18) / 4;
  lb.forEach(([t, v], i) => {
    const x = M + 14 + i * (lw + 6);
    doc.save().roundedRect(x, q1 + 32, lw, 40, 5).fill(BRAND.soft).restore();
    label(doc, String(v), x, q1 + 38, lw, { bold: true, size: 15, align: 'center' });
    label(doc, t, x, q1 + 59, lw, { size: 7, align: 'center' });
  });
  f.leave.list.slice(0, 6).forEach((l, i) => {
    const y = q1 + 84 + i * 18;
    label(doc, l.name, M + 14, y, 90, { bold: true, size: 7.5 });
    label(doc, l.from === l.to ? day(l.from) : `${day(l.from)} – ${day(l.to)}`, M + 108, y, 120, { size: 7.5 });
    label(doc, l.decision, M + colW - 110, y, 96, { bold: true, size: 7.5, align: 'right' });
    doc.save().moveTo(M + 14, y + 12).lineTo(M + colW - 14, y + 12).lineWidth(0.4).strokeColor(BORDER).stroke().restore();
  });

  card(doc, x2, q1, colW, qh, '10 & 11. Cancelled and postponed works');
  {
    const e = (f.sources?.cancelled?.erp ?? 0) + (f.sources?.postponed?.erp ?? 0);
    const h = hand(f, 'cancelled') + hand(f, 'postponed');
    if (h) label(doc, `ERP ${e} · added by hand ${h}`, x2 + colW - 194, q1 + 14, 180, { size: 7, color: PRIMARY, align: 'right', bold: true });
  }
  const bw = (colW - 28 - 8) / 2;
  doc.save().roundedRect(x2 + 14, q1 + 32, bw, 52, 6).fill(BRAND.deep).restore();
  label(doc, String(f.changes.cancelled), x2 + 24, q1 + 38, bw - 20, { bold: true, size: 20, color: '#FFFFFF' });
  label(doc, 'Cancelled', x2 + 24, q1 + 66, bw - 20, { size: 8, color: BRAND.goldText });
  doc.save().roundedRect(x2 + 22 + bw, q1 + 32, bw, 52, 6).fill(PANEL).restore();
  label(doc, String(f.changes.postponed), x2 + 32 + bw, q1 + 38, bw - 20, { bold: true, size: 20 });
  label(doc, 'Postponed', x2 + 32 + bw, q1 + 66, bw - 20, { size: 8 });
  label(doc, `Main reasons: ${f.changes.reasons.slice(0, 4).map((r) => r.label.toLowerCase()).join(', ') || '—'}.`, x2 + 14, q1 + 96, colW - 28, { size: 7.5 });

  const q2 = q1 + qh + GAP;
  const qh2 = 160;
  card(doc, M, q2, colW, qh2, '12 & 13. Staff allocation and requirement');
  doc.save().roundedRect(M + 14, q2 + 30, colW - 28, 50, 6).dash(3, { space: 2 }).lineWidth(0.8).strokeColor(PRIMARY).stroke().undash().restore();
  label(doc, 'Staff allocated up to', M + 24, q2 + 36, colW - 48, { size: 7, color: MUTED });
  label(doc, f.staff.allocatedUpTo ? day(f.staff.allocatedUpTo, true) : '—', M + 24, q2 + 46, colW - 48, { bold: true, size: 15 });
  label(doc, f.staff.allocatedUpTo ? `${f.staff.daysAhead} days ahead of report date (${day(f.staff.reportDate)})` : '', M + 24, q2 + 66, colW - 48, { size: 7, color: MUTED });
  label(doc, `More staff required: ${f.staff.moreNeeded}`, M + 14, q2 + 88, colW - 28, { bold: true, size: 8 });
  f.staff.requests.slice(0, 3).forEach((r, i) => {
    const y = q2 + 102 + i * 17;
    label(doc, String(r.count), M + 14, y, 20, { bold: true, size: 10 });
    label(doc, r.role, M + 40, y + 1, 90, { bold: true, size: 7.5 });
    label(doc, r.reason, M + 134, y + 1, colW - 150, { size: 7.5 });
  });

  const q3 = q2 + qh2 + GAP;
  card(doc, M, q3, W - 2 * M, H - q3 - 26, '14. Remarks');
  // where the numbers come from, then the remarks; what does not fit goes on to a page of its own
  const wide = W - 2 * M - 28;
  const head = { bold: true, size: 7.5, color: PRIMARY };
  const body = { size: 8, color: INK };
  const text = f.remarks.map((r) => (f.remarks.length > 1 ? `${r.label}: ${r.text}` : r.text)).join('\n') || 'No remarks.';
  let parts = [
    ...sourceLines(f).map((l) => ({ lines: textLines(doc, l, wide, head), o: head, gap: 3 })),
    { lines: textLines(doc, text, wide, body), o: body, gap: 0 },
  ];
  /// Draws what fits from [y] to [end]. → what is left
  const fill = (y, end) => {
    const left = [];
    for (const p of parts) {
      let k = 0;
      while (!left.length && k < p.lines.length && y + linesHeight(p.lines.slice(0, k + 1), p.o.size) <= end) k += 1;
      if (k) y = drawLines(doc, p.lines.slice(0, k), M + 14, y, wide, p.o) + p.gap;
      if (k < p.lines.length) left.push({ ...p, lines: p.lines.slice(k) });
    }
    return left;
  };
  const room = H - 26 - 10;
  const all = parts.reduce((h, p) => h + linesHeight(p.lines, p.o.size) + p.gap, 0);
  const fits = q3 + 30 + all <= room + 4;
  parts = fill(q3 + 30, fits ? room + 4 : room - 12);
  if (parts.length) label(doc, 'Continued on the next page.', M + 14, room - 8, wide, { size: 7, color: MUTED });
  while (parts.length) {
    doc.addPage({ size: 'A4', layout: 'landscape', margin: 0 });
    header(doc, 'Remarks, continued', periodLine(period, meta));
    card(doc, M, 70, W - 2 * M, H - 70 - 26, '14. Remarks');
    parts = fill(100, H - 40);
  }
};

/// A sheet of [rows]; a cell holds at most 32,767 letters in Excel, so a longer text is cut (and says so).
export const sheetOf = (XLSX, rows) =>
  XLSX.utils.aoa_to_sheet(rows.map((r) => r.map((c) => (typeof c === 'string' && c.length > 32000 ? `${c.slice(0, 32000)}… (cut: the whole text is in the app)` : c))));

/// The report as an Excel workbook: a summary sheet, then one sheet per register (its rows in the period). → Buffer
export const crmReportXlsx = async ({ figures: f, rows, period, meta, weekCounts = null }) => {
  const { default: XLSX } = await import('xlsx');
  const wb = XLSX.utils.book_new();
  const summary = [
    ['Team N Makeovers — CRM Weekly & Monthly Report'],
    ['Period', period.label, `${period.from} to ${period.to}`],
    ['Exported', meta.exportedOn, meta.exportedBy],
    ...sourceLines(f).map((l) => ['Where the numbers come from', l]),
    [],
    ['Item', 'What', 'Value'],
    ['1. Clients handled', 'Total (each client once)', f.clients.total],
    ['', 'New / follow-up / support', `${f.clients.new} / ${f.clients.followUp} / ${f.clients.support}`],
    ...f.clients.weekly.map((w) => ['', `${w.label} (${w.from} – ${w.to})`, w.count]),
    ['2. Nizan vs Team', 'Works completed (Nizan / Team / total)', `${f.works.completed.nizan} / ${f.works.completed.team} / ${f.works.completed.total}`],
    ['', 'Works booked (Nizan / Team / total)', `${f.works.booked.nizan} / ${f.works.booked.team} / ${f.works.booked.total}`],
    ['', 'Starting messages (Nizan / Team / total)', `${f.works.startingMessages.nizan} / ${f.works.startingMessages.team} / ${f.works.startingMessages.total}`],
    ['3. Trials', 'Booked / completed / upcoming / postponed / cancelled', `${f.trials.booked} / ${f.trials.completed} / ${f.trials.upcoming} / ${f.trials.postponed} / ${f.trials.cancelled}`],
    ['', 'Complaints (resolved)', `${f.trials.complaints} (${f.trials.complaintsResolved})`],
    ['4. Verification forms', 'Sent / filled / pending', `${f.verification.sent} / ${f.verification.filled} / ${f.verification.pending}`],
    ['5. Reviews', 'Reviews / average stars', `${f.reviews.count} / ${f.reviews.average ?? '—'}`],
    ...f.reviews.distribution.map((d) => ['', `${d.stars} star`, d.count]),
    ['', 'Negative comments', f.reviews.negative],
    ...f.reviews.byMember.map((m) => ['', `  ${m.member}`, `${m.count} — ${m.comments.join('; ')}`]),
    ['6. Bride photos', 'Due / received / pending', `${f.photos.due} / ${f.photos.received} / ${f.photos.pending}`],
    ...f.photos.reasons.map((r) => ['', `  ${r.label}`, r.count]),
    ['7. Outsource', 'Total / whole / partial', `${f.outsource.total} / ${f.outsource.whole} / ${f.outsource.partial}`],
    ...f.outsource.byArtist.map((a) => ['', `  ${a.label}`, a.count]),
    ['8. Shoots conducted', 'Count', f.shoots.count],
    ...f.shoots.list.map((s) => ['', s.date, [s.type, s.client].filter(Boolean).join(' · ')]),
    ['9. Leave', 'Applied / sanctioned / rejected / pending', `${f.leave.applied} / ${f.leave.sanctioned} / ${f.leave.rejected} / ${f.leave.pending}`],
    ...(f.leave.cancelled ? [['', '  Taken back by the person', f.leave.cancelled]] : []),
    ['10 & 11. Cancelled / postponed', 'Cancelled / postponed', `${f.changes.cancelled} / ${f.changes.postponed}`],
    ...f.changes.reasons.map((r) => ['', `  ${r.label}`, r.count]),
    ['12. Staff allocated up to', f.staff.allocatedUpTo || '—', f.staff.daysAhead == null ? '' : `${f.staff.daysAhead} days ahead`],
    ['13. More staff required', 'Open requests', f.staff.moreNeeded],
    ...f.staff.requests.map((r) => ['', `  ${r.role} (${r.count})`, r.reason]),
    ...(f.remarks.length ? f.remarks.map((r, i) => [i === 0 ? '14. Remarks' : '', r.label, r.text]) : [['14. Remarks', '', '']]),
  ];
  if (weekCounts) {
    summary.push([], ['Weekly form counts', '', '', 'From the ERP', 'Added by hand']);
    for (const [k, l] of Object.entries(OVERRIDE_FIELDS)) summary.push(['', l, weekCounts[k], f.sources?.[k]?.erp ?? '', f.sources?.[k]?.hand ?? '']);
  }
  const ws = sheetOf(XLSX, summary);
  ws['!cols'] = [{ wch: 30 }, { wch: 48 }, { wch: 40 }];
  XLSX.utils.book_append_sheet(wb, ws, 'Summary');
  for (const [key, r] of Object.entries(REGISTERS)) {
    const list = (rows[key] ?? []).filter((row) =>
      key === 'staff' ? true : r.columns.filter((c) => c.type === 'date').some((c) => {
        const d = String(row.cells?.[c.key] ?? '').slice(0, 10);
        return d && d >= period.from && d <= period.to;
      })
    );
    // where each row comes from: the ERP, or added by hand (by whom, and why); a hand row the ERP also has is not counted
    const source = (row) =>
      row.auto !== false ? 'ERP' : `Added by hand${row.addedBy || row.by ? ` by ${row.addedBy || row.by}` : ''}${row.dupOf ? ' — also in the ERP, not counted' : ''}`;
    const aoa = [
      [...r.columns.map((c) => c.label), 'Source', 'Why added by hand'],
      ...list.map((row) => [
        ...r.columns.map((c) => {
          const v = row.cells?.[c.key];
          if (c.type === 'bool') return v === true ? 'Yes' : 'No';
          return v ?? '';
        }),
        source(row),
        row.reason ?? '',
      ]),
    ];
    const sheet = sheetOf(XLSX, aoa);
    sheet['!cols'] = [...r.columns.map(() => ({ wch: 18 })), { wch: 26 }, { wch: 30 }];
    XLSX.utils.book_append_sheet(wb, sheet, r.title.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31));
  }
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
};
