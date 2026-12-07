import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

// Orientation PDF → plan content (2026-12-02). HR uploads a department's
// orientation PDF; this reads it into days / objectives / sessions / success
// checklist / follow-ups for HR to review in the plan editor before saving.
//
// Built for the company's orientation layout (e.g. Finance Manager 6-Day plan):
//   "DAY 1 — Monday: …" headings, "Objective: …", a Time · Activity / Session ·
//   Department / Facilitator table, "… Success Checklist" bullets and
//   "Post-Orientation Follow-up" bullets ("Day 8: …"). Table columns are split by
//   the x position of the header words, since plain text merges them.
// Days without a table fall back to one session per bullet / line.

const MAX_PAGES = 40;
const Y_TOLERANCE = 2.5;

/// PDF bytes → lines of positioned text: [{ page, y, items: [{ x, str }] }], top to bottom.
export const extractPdfLines = async (buffer) => {
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buffer),
    disableFontFace: true,
    isEvalSupported: false,
    verbosity: 0,
  }).promise;
  const lines = [];
  try {
    const pages = Math.min(doc.numPages, MAX_PAGES);
    for (let p = 1; p <= pages; p++) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      const pageLines = [];
      for (const it of tc.items) {
        const str = String(it.str || '').replace(/\s+/g, ' ').trim();
        if (!str) continue;
        const x = it.transform[4];
        const y = it.transform[5];
        let line = pageLines.find((l) => Math.abs(l.y - y) <= Y_TOLERANCE);
        if (!line) {
          line = { page: p, y, items: [] };
          pageLines.push(line);
        }
        line.items.push({ x, str });
      }
      pageLines.sort((a, b) => b.y - a.y);
      for (const l of pageLines) l.items.sort((a, b) => a.x - b.x);
      lines.push(...pageLines);
      page.cleanup();
    }
  } finally {
    await doc.destroy();
  }
  return lines;
};

const textOf = (line) => line.items.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim();
const join = (a, b) => (a ? `${a} ${b}` : b).replace(/\s+/g, ' ').trim();
const BULLET = /^[•▪●◦‣\-–*]\s*/;
const DAY_RE = /^DAY\s*(\d{1,2})\s*(?:[—–\-:|.]\s*)?(.*)$/i;
const TIME_RE = /^\d{1,2}[:.]\d{2}\s*(?:[–—-]\s*\d{1,2}[:.]\d{2})?(?:\s*(?:am|pm))?$/i;
const CHECKLIST_RE = /success\s+checklist|checklist$/i;
const FOLLOWUP_RE = /follow[\s-]?up/i;
const PURPOSE_RE = /^purpose\b/i;
const FRAMEWORK_RE = /^orientation\s+framework|^framework$/i;
const PLAN_TITLE_RE = /^\d+\s*-?\s*DAY\b.*ORIENTATION|ORIENTATION\s*(?:&|AND)?\s*ONBOARDING\s+PLAN/i;

const titleCase = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/\b([a-z])/g, (m) => m.toUpperCase())
    .replace(/\b(And|Of|The|For|To|In|On|At|&)\b/g, (m) => m.toLowerCase())
    .replace(/^./, (m) => m.toUpperCase());

/// Positioned lines → { roleTitle, overview, days, successChecklist, followUps, warnings }.
export const parseOrientationLines = (lines) => {
  const out = { roleTitle: '', overview: '', days: [], successChecklist: [], followUps: [], warnings: [] };
  let section = 'intro'; // intro | purpose | framework | day | checklist | followup | other
  let day = null;
  let cols = null; // { act, fac } x boundaries of the current table
  let session = null;
  const purpose = [];
  const framework = [];
  let lastBulletList = null;

  const pushBulletLine = (list, line) => {
    const raw = textOf(line);
    if (BULLET.test(raw) || line.items[0]?.str.match(/^[•▪●◦‣]$/)) {
      list.push(raw.replace(BULLET, '').replace(/^[•▪●◦‣]\s*/, '').trim());
    } else if (list.length) {
      list[list.length - 1] = join(list[list.length - 1], raw);
    } else {
      list.push(raw);
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = textOf(line);
    if (!t || /^--\s*\d+\s+of\s+\d+\s*--$/.test(t)) continue;

    // Role title: the line just above "N-DAY ORIENTATION & ONBOARDING PLAN".
    if (!out.roleTitle && PLAN_TITLE_RE.test(t) && i > 0) {
      out.roleTitle = titleCase(textOf(lines[i - 1]));
      continue;
    }

    const dm = t.match(DAY_RE);
    if (dm && line.items[0].str.toUpperCase().startsWith('DAY')) {
      day = { title: (dm[2] || '').trim() || `Day ${dm[1]}`, objective: '', sessions: [], mandatorySignOff: true };
      out.days.push(day);
      section = 'day';
      cols = null;
      session = null;
      continue;
    }
    if (CHECKLIST_RE.test(t) && t.length < 60) { section = 'checklist'; cols = null; session = null; continue; }
    if (FOLLOWUP_RE.test(t) && t.length < 60 && !/^day\s*\d/i.test(t)) { section = 'followup'; cols = null; session = null; continue; }
    if (section !== 'day' && PURPOSE_RE.test(t) && t.length < 60) { section = 'purpose'; continue; }
    if (section !== 'day' && FRAMEWORK_RE.test(t)) { section = 'framework'; continue; }

    if (section === 'purpose') { purpose.push(t); continue; }
    if (section === 'framework') { pushBulletLine(framework, line); continue; }
    if (section === 'checklist') { pushBulletLine(out.successChecklist, line); continue; }
    if (section === 'followup') {
      const items = [];
      pushBulletLine(items, line);
      for (const it of items) {
        const fm = it.match(/^day\s*(\d{1,3})\s*[:\-–—]\s*(.+)$/i);
        if (fm) out.followUps.push({ day: Number(fm[1]), note: fm[2].trim() });
        else if (out.followUps.length && !BULLET.test(t)) {
          const last = out.followUps[out.followUps.length - 1];
          last.note = join(last.note, it);
        }
      }
      continue;
    }

    if (section === 'day' && day) {
      if (/^objective\s*:/i.test(t)) {
        day.objective = t.replace(/^objective\s*:\s*/i, '');
        lastBulletList = null;
        continue;
      }
      // Table header: remember where the Activity and Facilitator columns start.
      const header = line.items.find((it) => /activity/i.test(it.str));
      if (header && /^time$/i.test(line.items[0].str)) {
        const fac = line.items.find((it) => it !== header && it.x > header.x);
        cols = { act: header.x - 4, fac: fac ? fac.x - 4 : Infinity };
        session = null;
        continue;
      }
      if (cols) {
        const first = line.items[0];
        const isRow = first.x < cols.act && TIME_RE.test(first.str);
        const act = line.items.filter((it) => it.x >= cols.act && it.x < cols.fac).map((it) => it.str).join(' ');
        const fac = line.items.filter((it) => it.x >= cols.fac).map((it) => it.str).join(' ');
        if (isRow) {
          session = { time: first.str.replace(/\s+/g, ' '), activity: act.trim(), facilitator: fac.trim() };
          day.sessions.push(session);
        } else if (session && first.x >= cols.act - 2) {
          // A wrapped cell continues the row above.
          if (act) session.activity = join(session.activity, act);
          if (fac) session.facilitator = join(session.facilitator, fac);
        } else if (!session && day.objective && !act && !fac) {
          day.objective = join(day.objective, t);
        }
        continue;
      }
      // No table on this day: one session per bullet / line.
      const list = day.sessions.map((s) => s.activity);
      pushBulletLine(list, line);
      day.sessions = list.map((a, k) => day.sessions[k] && day.sessions[k].activity === a
        ? day.sessions[k]
        : { time: day.sessions[k]?.time || '', activity: a, facilitator: day.sessions[k]?.facilitator || '' });
      lastBulletList = list;
    }
  }

  const fw = framework.length ? `\n\n${framework.map((f) => `• ${f}`).join('\n')}` : '';
  out.overview = (purpose.join(' ').replace(/\s+/g, ' ').trim() + fw).trim();
  for (const d of out.days) {
    d.sessions = d.sessions.filter((s) => s.activity).map((s) => ({
      time: s.time.replace(/\s*[–—-]\s*/, ' – '),
      activity: s.activity,
      facilitator: s.facilitator,
    }));
  }
  if (!out.days.length) out.warnings.push('No "DAY 1 — …" headings were found, so no days were filled.');
  const empty = out.days.filter((d) => !d.sessions.length).length;
  if (empty) out.warnings.push(`${empty} day(s) have no sessions — check them before saving.`);
  if (!out.roleTitle) out.warnings.push('The job role title was not found — type it in.');
  return out;
};

export const parseOrientationPdf = async (buffer) => parseOrientationLines(await extractPdfLines(buffer));
