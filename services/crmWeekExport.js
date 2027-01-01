import PDFDocument from 'pdfkit';
import { BRAND, drawCrmReport, sheetOf, sourceLines } from './crmReportExport.js';
import { drawLine, drawLines, linesHeight, textLines } from './pdfText.js';

// ONE WEEK'S "ADD WEEKLY CRM SUPPORT DATA" FORM AS ENTERED, as a file (the weekly form's "Download"):
//   PDF   first the week's dashboard (the Report tab for that week: KPIs, charts and the fourteen sections, three landscape pages —
//         services/crmReportExport.js drawCrmReport), then the form on A4 portrait: the week, who saved it last, then
//         the thirteen numbered sections — every count from the register rows (when some came from rows added by hand: "ERP x · by
//         hand y"; a number typed over it before 2026-12-21 is shown as history, not counted), the Auto figures, the notes typed in, and
//         the week's rows (negative reviews, pending forms and photos, outsource, shoots, leave, cancelled / postponed, staff requests)
//   Excel the same form on one sheet (section · field · value · from the ERP · added by hand · typed earlier), then one sheet per list
// A MONTH'S FORM (2027-01-01) is the same file over the month: the weeks' own reasons stand above the month's in each section.
// In the app's own brand colours (services/crmReportExport.js BRAND).

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (d, year = false) => {
  if (!d) return '';
  const [y, m, dd] = String(d).slice(0, 10).split('-').map(Number);
  if (!y || !m || !dd) return String(d);
  return `${String(dd).padStart(2, '0')} ${MONTHS[m - 1]}${year ? ` ${y}` : ''}`;
};
const str = (v) => (v == null ? '' : String(v).trim());
// the Excel sheet of each list (a sheet name is at most 31 letters)
const SHEETS = {
  pendingForms: 'Pending forms',
  negativeReviews: 'Negative reviews',
  pendingPhotos: 'Pending photos',
  outsource: 'Outsource',
  shoots: 'Shoots',
  leave: 'Leave',
  changes: 'Cancelled and postponed',
  staff: 'Staff requests',
};

const isMonth = (v) => v.kind === 'month';
const wordOf = (v) => (isMonth(v) ? 'month' : 'week');
const spanOf = (v) => v.period ?? v.week ?? {};

/// The form, section by section, from a week's or a month's view (services/crmReport.js). Pure — shared by the PDF and the Excel.
/// → [{ n, title, fields: [{ label, value, auto, erp, hand, typedEarlier }], notes: [{ label, text }], lists: [{ title, head, rows }] }]
export const weekFormSections = (v) => {
  const eff = v.effective ?? {};
  const src = v.sources ?? {};
  const ov = v.typed?.overrides ?? {};
  const notes = v.typed?.notes ?? {};
  const a = v.auto ?? {};
  const L = v.lists ?? {};
  const count = (k, label) => ({ label, value: eff[k] ?? 0, erp: src[k]?.erp ?? null, hand: src[k]?.hand ?? 0, typedEarlier: ov[k] != null ? Number(ov[k]) : null });
  const auto = (label, value) => ({ label: `${label} (Auto)`, value: value == null || value === '' ? '—' : value, auto: true });
  const word = wordOf(v);
  // a month: what each week's form said, then the month's own
  const note = (k, label) =>
    isMonth(v)
      ? [...(v.weekNotes?.[k] ?? []).map((w) => ({ label: `${label} · ${w.label}`, text: str(w.text) })), { label: `${label} · the month`, text: str(notes[k]) }]
      : [{ label, text: str(notes[k]) }];
  const cells = (k) => (L[k] ?? []).map((r) => r.cells ?? {});
  const list = (title, head, k, row) => ({ title, sheet: SHEETS[k] ?? title, head, rows: cells(k).map(row) });
  const allocated = str(v.typed?.staffAllocatedUpTo) || str(a.staffAllocatedUpTo);
  return [
    {
      n: 1,
      title: `Clients handled this ${word}`,
      fields: [count('newClients', 'New clients'), count('followUpClients', 'Follow-up clients'), count('supportClients', 'Support / issue clients'), auto('Total clients handled', eff.clientsTotal)],
    },
    {
      n: 2,
      title: 'Trials',
      fields: [
        count('trialsBooked', `Trials booked this ${word}`),
        ...(isMonth(v) ? [] : [auto(`Trials booked this month${a.monthLabel ? ` (${a.monthLabel})` : ''}`, a.trialsBookedMonth)]),
        count('trialsCompleted', 'Trials completed'),
        count('trialsPostponed', 'Trials postponed'),
        count('trialsCancelled', 'Trials cancelled'),
        count('trialComplaints', 'Trial complaints'),
      ],
      notes: note('complaintDetails', 'Complaint details and action taken'),
    },
    {
      n: 3,
      title: 'Verification forms',
      fields: [count('formsSent', 'Forms sent'), count('formsFilled', 'Forms filled'), auto('Forms pending', eff.formsPending), auto('Latest form sent date', day(a.latestFormSentOn, true))],
      notes: note('formsPendingReason', 'Reason for pending forms'),
      lists: [list('Forms not filled yet', ['Client', 'Sent on', 'Pending reason'], 'pendingForms', (c) => [str(c.client), day(c.sentOn), str(c.pendingReason)])],
    },
    {
      n: 4,
      title: 'Reviews',
      fields: [count('reviewsReceived', 'Reviews received'), auto('Average star rating', a.averageRating), count('negativeComments', 'Negative comments')],
      notes: note('negativeAction', 'Negative comment text and action taken'),
      lists: [list('Negative comments by team member', ['Client', 'Stars', 'Team member', 'Comment', 'Action'], 'negativeReviews', (c) => [str(c.client), str(c.stars), str(c.member), str(c.comment), str(c.action)])],
    },
    {
      n: 5,
      title: 'Works completed and booked',
      fields: [
        count('completedNizan', 'Completed: Nizan'),
        count('completedTeam', 'Completed: Team'),
        auto('Total completed', eff.completedTotal),
        count('bookedNizan', 'Booked: Nizan'),
        count('bookedTeam', 'Booked: Team'),
        auto('Total booked', eff.bookedTotal),
      ],
    },
    { n: 6, title: 'Starting messages sent', fields: [count('sentNizan', 'Sent: Nizan'), count('sentTeam', 'Sent: Team'), auto('Total sent', eff.sentTotal)] },
    {
      n: 7,
      title: 'Photo collection from brides',
      fields: [
        count('photosDue', 'Brides due to send photos'),
        count('photosSent', 'Brides who already sent'),
        auto('Brides pending', eff.photosPending),
        { label: 'Main pending reason', value: str(v.typed?.mainPendingReason) || str(a.mainPendingReason) || '—' },
      ],
      notes: note('photosPendingDetails', 'Reason for each pending bride'),
      lists: [list('Brides who have not sent photos', ['Bride', 'Work date', 'Pending reason'], 'pendingPhotos', (c) => [str(c.bride), day(c.workDate), str(c.pendingReason)])],
    },
    {
      n: 8,
      title: 'Outsource artists',
      fields: [count('outsourceWhole', 'Whole works assigned'), count('outsourcePartial', 'Partial works assigned'), auto('Total outsourced', eff.outsourceTotal)],
      lists: [list('Artist name and part given', ['Work date', 'Client', 'Artist', 'Whole / partial', 'Part given'], 'outsource', (c) => [day(c.workDate), str(c.client), str(c.artist), str(c.scope), str(c.part)])],
    },
    {
      n: 9,
      title: 'Shoots conducted',
      fields: [count('shoots', 'Number of shoots')],
      lists: [list('Shoots', ['Shoot date', 'Type', 'Client / brand', 'Status'], 'shoots', (c) => [day(c.date), str(c.type), str(c.client), str(c.status)])],
    },
    {
      n: 10,
      title: 'Leave applied and HR decision',
      fields: [auto(`Total applied this ${word}`, a.leaveApplied)],
      notes: note('leaveComment', 'Leave reason / HR comment'),
      lists: [list('Leave', ['Applied by', 'From', 'To', 'Reason', 'HR decision'], 'leave', (c) => [str(c.appliedBy), day(c.from), day(c.to), str(c.reason), str(c.decision)])],
    },
    {
      n: 11,
      title: 'Cancelled and postponed works',
      fields: [count('cancelled', 'Cancelled works'), count('postponed', 'Postponed works')],
      notes: note('changesReasons', 'Reasons'),
      lists: [
        list('Cancelled and postponed', ['Client', 'Type', 'Original date', 'New date', 'Reason'], 'changes', (c) => [
          str(c.client),
          str(c.type),
          day(c.originalDate),
          str(c.newDate) ? day(c.newDate) : c.type === 'Postponed' ? (c.dateNotFixed === true ? 'Not fixed' : 'Needed') : '',
          str(c.reason),
        ]),
      ],
    },
    {
      n: 12,
      title: 'Staff allocation and requirement',
      fields: [{ label: 'Staff allocated up to', value: allocated ? day(allocated, true) : '—', typed: !!str(v.typed?.staffAllocatedUpTo), records: day(a.staffAllocatedUpTo, true) }],
      notes: note('staffWhy', 'Why more staff are needed'),
      lists: [list('Open staff requests', ['Raised on', 'Role', 'Number', 'Reason', 'Needed by'], 'staff', (c) => [day(c.raisedOn), str(c.role), str(c.count), str(c.reason), day(c.neededBy)])],
    },
    { n: 13, title: 'Remarks', fields: [], notes: note('remarks', 'Remarks') },
  ].map((s) => ({ fields: [], notes: [], lists: [], ...s }));
};

// ── PDF ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const PW = 595.28;
const PH = 841.89;
const PM = 32;
const BOTTOM = PH - 40;

/// A week's or a month's form as a PDF document (call .end() after piping it). [v] = its view; [meta] = { exportedOn, exportedBy };
/// [dashboard] = its dashboard { figures, period, meta } (services/crmReport.js dashboardFor), put first when given.
export const crmWeekPdf = (v, meta = {}, dashboard = null) => {
  const span = spanOf(v);
  const Kind = isMonth(v) ? 'Monthly' : 'Weekly';
  const info = { Title: `CRM ${Kind} Report ${span.label ?? ''}`, Author: 'Team N Makeovers' };
  const doc = new PDFDocument(dashboard ? { size: 'A4', layout: 'landscape', margin: 0, bufferPages: true, info } : { size: 'A4', margin: 0, bufferPages: true, info });
  if (dashboard) {
    drawCrmReport(doc, dashboard);
    doc.addPage({ size: 'A4', margin: 0 });
  }
  const width = PW - 2 * PM;
  const page = () => {
    doc.rect(0, 0, PW, PH).fill(BRAND.bg);
  };
  const ensure = (h) => {
    if (doc.y + h > BOTTOM) {
      doc.addPage({ size: 'A4', margin: 0 });
      page();
      doc.y = PM;
    }
  };
  // one line, cut with "…"; notes wrap ([textLines])
  const text = (t, x, y, w, o = {}) => drawLine(doc, t, x, y, w, { size: 9, color: BRAND.ink, ...o });

  // the header band
  page();
  doc.rect(0, 0, PW, 74).fill(BRAND.maroon);
  text(`Team N Makeovers · ${Kind} CRM Support Data`, PM, 18, width, { bold: true, size: 16, color: '#FFFFFF' });
  text(span.label ?? '', PM, 44, width, { size: 9, color: BRAND.goldText });
  // the four header fields
  const boxes = [
    [isMonth(v) ? 'First day' : 'Week start date', day(span.from, true)],
    [isMonth(v) ? 'Last day' : 'Week end date', day(span.to, true)],
    ['Last saved by', str(v.saved?.name) || '—'],
    ['Exported', `${day(meta.exportedOn, true)}${meta.exportedBy ? ` · ${meta.exportedBy}` : ''}`],
  ];
  const bw = (width - 3 * 8) / 4;
  boxes.forEach(([l, val], i) => {
    const x = PM + i * (bw + 8);
    doc.save().roundedRect(x, 88, bw, 42, 6).fill(BRAND.panel).restore();
    text(l, x + 8, 95, bw - 16, { bold: true, size: 7.5, color: BRAND.muted });
    text(val, x + 8, 110, bw - 16, { size: 10 });
  });
  // where the numbers come from
  const lines = sourceLines(v.figures ?? {});
  let ly = 140;
  const bold = { bold: true, size: 7.5, color: BRAND.maroon };
  for (const l of lines) ly = drawLines(doc, textLines(doc, l, width, bold), PM, ly, width, bold) + 2;
  doc.y = ly + 8;

  for (const s of weekFormSections(v)) {
    const rowsH = Math.ceil(s.fields.length / 3) * 34;
    ensure(30 + Math.min(rowsH, 120));
    // the numbered title
    const y0 = doc.y;
    doc.save().circle(PM + 9, y0 + 9, 9).fill(BRAND.maroon).restore();
    text(String(s.n), PM, y0 + 4.5, 18, { bold: true, size: 8.5, color: '#FFFFFF', align: 'center' });
    text(s.title, PM + 26, y0 + 3, width - 26, { bold: true, size: 11.5 });
    doc.y = y0 + 26;
    // the fields, three to a row
    const fw = (width - 2 * 10) / 3;
    for (let i = 0; i < s.fields.length; i += 3) {
      ensure(36);
      const y = doc.y;
      s.fields.slice(i, i + 3).forEach((f, j) => {
        const x = PM + j * (fw + 10);
        doc.save().roundedRect(x, y, fw, 30, 5).lineWidth(0.7).fillAndStroke(f.auto ? BRAND.panel : '#FFFFFF', f.auto ? BRAND.gold : BRAND.border).restore();
        text(f.label, x + 7, y + 4, fw - 14, { size: 7, color: BRAND.muted });
        text(String(f.value ?? '—'), x + 7, y + 15, fw - 14, { bold: true, size: 10 });
        if (f.typed) text(`typed · the bookings say ${f.records ?? '—'}`, x + 7, y + 17.5, fw - 14, { size: 6.5, color: BRAND.maroon, align: 'right' });
        if (f.hand) text(`ERP ${f.erp ?? '—'} · by hand ${f.hand}`, x + 7, y + 17.5, fw - 14, { size: 6.5, color: BRAND.maroon, align: 'right' });
        if (f.typedEarlier != null) text(`typed earlier ${f.typedEarlier} · not counted`, x + 7, y + 4, fw - 14, { size: 6, color: BRAND.muted, align: 'right' });
      });
      doc.y = y + 36;
    }
    // the notes typed in
    for (const nt of s.notes.filter((x) => x.text)) {
      // in a box of its own; a long one goes on in a box on the next page
      const o = { size: 8.5, color: BRAND.ink };
      let left = textLines(doc, nt.text, width - 16, o);
      for (let part = 0; left.length; part += 1) {
        ensure(26 + linesHeight(left.slice(0, 3), o.size));
        const y = doc.y;
        let k = 1;
        while (k < left.length && y + 26 + linesHeight(left.slice(0, k + 1), o.size) <= BOTTOM) k += 1;
        const now = left.slice(0, k);
        const h = linesHeight(now, o.size);
        text(part ? `${nt.label} (continued)` : nt.label, PM, y, width, { bold: true, size: 7.5, color: BRAND.muted });
        doc.save().roundedRect(PM, y + 11, width, h + 10, 5).lineWidth(0.7).fillAndStroke('#FFFFFF', BRAND.border).restore();
        drawLines(doc, now, PM + 8, y + 16, width - 16, o);
        doc.y = y + h + 28;
        left = left.slice(k);
      }
    }
    // the week's rows
    for (const l of s.lists.filter((x) => x.rows.length)) {
      ensure(40);
      const ly = doc.y;
      text(l.title, PM, ly, width, { bold: true, size: 7.5, color: BRAND.muted });
      doc.y = ly + 11;
      const cw = width / l.head.length;
      const headRow = () => {
        const y = doc.y;
        doc.rect(PM, y, width, 15).fill(BRAND.panel);
        l.head.forEach((hd, j) => text(hd, PM + j * cw + 5, y + 4, cw - 10, { bold: true, size: 7.5 }));
        doc.y = y + 15;
      };
      headRow();
      for (const r of l.rows) {
        if (doc.y + 15 > BOTTOM) {
          ensure(40);
          headRow();
        }
        const y = doc.y;
        r.forEach((c, j) => text(c || '-', PM + j * cw + 5, y + 4, cw - 10, { size: 7.5 }));
        doc.moveTo(PM, y + 15).lineTo(PM + width, y + 15).lineWidth(0.5).strokeColor(BRAND.border).stroke();
        doc.y = y + 15;
      }
      doc.y += 8;
    }
    if (!s.fields.length && !s.notes.some((x) => x.text)) {
      const ny = doc.y;
      text('Nothing typed.', PM, ny, width, { size: 8.5, color: BRAND.muted });
      doc.y = ny + 14;
    }
    doc.y += 10;
  }

  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    // the dashboard's pages are landscape
    const { width: pw, height: ph } = doc.page;
    text(`CRM ${Kind} Report · ${span.label ?? ''} · Team N Makeovers · Page ${i + 1} of ${range.count}`, 0, ph - (pw > ph ? 16 : 22), pw, { size: 7, color: BRAND.muted, align: 'center' });
  }
  return doc;
};

// ── Excel ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/// A week's or a month's form as an Excel workbook: the form on one sheet, then one sheet per list of its rows. → Buffer
export const crmWeekXlsx = async (v, meta = {}) => {
  const { default: XLSX } = await import('xlsx');
  const wb = XLSX.utils.book_new();
  const sections = weekFormSections(v);
  const span = spanOf(v);
  const Kind = isMonth(v) ? 'Monthly' : 'Weekly';
  const aoa = [
    [`Team N Makeovers — ${Kind} CRM Support Data`],
    [isMonth(v) ? 'Month' : 'Week', span.label ?? '', `${span.from ?? ''} to ${span.to ?? ''}`],
    ['Last saved by', str(v.saved?.name) || '—'],
    ['Exported', meta.exportedOn ?? '', meta.exportedBy ?? ''],
    ...(v.weeks ?? []).map((w, i) => [i === 0 ? 'Weeks of the month' : '', w.name, w.full ? '' : `only ${day(w.from)} – ${day(w.to)} in this month`]),
    ...sourceLines(v.figures ?? {}).map((l) => ['Where the numbers come from', l]),
    [],
    ['Section', 'Field', 'Value', 'From the ERP', 'Added by hand', 'Typed earlier (not counted)'],
  ];
  for (const s of sections) {
    const title = `${s.n}. ${s.title}`;
    s.fields.forEach((f, i) =>
      aoa.push([i === 0 ? title : '', f.label, f.value ?? '', f.auto ? 'Auto' : (f.erp ?? ''), f.auto ? '' : (f.hand ?? 0), f.typedEarlier ?? '']));
    s.notes.forEach((nt, i) => aoa.push([!s.fields.length && i === 0 ? title : '', nt.label, nt.text, '', '', '']));
  }
  const ws = sheetOf(XLSX, aoa);
  ws['!cols'] = [{ wch: 34 }, { wch: 40 }, { wch: 50 }, { wch: 14 }, { wch: 14 }, { wch: 24 }];
  XLSX.utils.book_append_sheet(wb, ws, `${Kind} form`);
  const used = new Set([`${Kind} form`]);
  for (const s of sections) {
    for (const l of s.lists) {
      let name = l.sheet.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31);
      while (used.has(name)) name = `${name.slice(0, 28)} ${used.size}`;
      used.add(name);
      const sheet = sheetOf(XLSX, [l.head, ...l.rows]);
      sheet['!cols'] = l.head.map(() => ({ wch: 22 }));
      XLSX.utils.book_append_sheet(wb, sheet, name);
    }
  }
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
};
