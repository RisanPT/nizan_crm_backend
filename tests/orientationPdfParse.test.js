// Orientation PDF auto-fill (2026-12-03). The parser is checked on positioned
// lines and end-to-end on a PDF generated here with pdfkit in the same layout as
// the departments' orientation PDFs. Nothing touches a database.
import test from 'node:test';
import assert from 'node:assert/strict';
import PDFDocument from 'pdfkit';
import { parseOrientationLines, parseOrientationPdf } from '../utils/orientationPdfParse.js';
import { parseOrientationDocument } from '../controllers/lmsController.js';

const L = (y, ...items) => ({ page: 1, y, items: items.map(([x, str]) => ({ x, str })) });

test('table columns split by position; wrapped cells join their row', () => {
  const r = parseOrientationLines([
    L(800, [200, 'FINANCE MANAGER']),
    L(780, [200, '6-DAY ORIENTATION & ONBOARDING PLAN']),
    L(760, [46, 'Purpose of this Orientation']),
    L(740, [46, 'Onboard the new Finance Manager.']),
    L(720, [46, 'Orientation Framework']),
    L(700, [64, '•'], [82, 'Duration: 6 working days']),
    L(680, [46, 'DAY 1 — Monday: Company Welcome']),
    L(660, [46, 'Objective: Build context.']),
    L(640, [46, 'Time'], [116, 'Activity / Session'], [401, 'Department / Facilitator']),
    L(620, [46, '09:30 – 10:30'], [116, 'Welcome, ID and access setup'], [401, 'HR Department']),
    L(600, [46, '10:30 – 11:45'], [116, 'Company overview: journey, PAN INDIA'], [401, 'HR / Founder /']),
    L(587, [116, '2025 and Vision 2030 goals'], [401, 'Management']),
    L(560, [46, 'Week 1 Success Checklist']),
    L(540, [64, '•'], [82, 'Has met all key stakeholders']),
    L(520, [64, '•'], [82, 'Can access accounting software and']),
    L(507, [82, 'MIS reports']),
    L(480, [46, 'Post-Orientation Follow-up']),
    L(460, [64, '•'], [82, 'Day 8: Begins independent operations']),
    L(440, [64, '•'], [82, 'Day 30: Formal review']),
  ]);
  assert.equal(r.roleTitle, 'Finance Manager');
  assert.equal(r.overview, 'Onboard the new Finance Manager.\n\n• Duration: 6 working days');
  assert.equal(r.days.length, 1);
  assert.equal(r.days[0].title, 'Monday: Company Welcome');
  assert.equal(r.days[0].objective, 'Build context.');
  assert.deepEqual(r.days[0].sessions, [
    { time: '09:30 – 10:30', activity: 'Welcome, ID and access setup', facilitator: 'HR Department' },
    { time: '10:30 – 11:45', activity: 'Company overview: journey, PAN INDIA 2025 and Vision 2030 goals', facilitator: 'HR / Founder / Management' },
  ]);
  assert.deepEqual(r.successChecklist, ['Has met all key stakeholders', 'Can access accounting software and MIS reports']);
  assert.deepEqual(r.followUps, [{ day: 8, note: 'Begins independent operations' }, { day: 30, note: 'Formal review' }]);
  assert.deepEqual(r.warnings, []);
});

test('a table that runs onto the next page keeps adding to the same day', () => {
  const r = parseOrientationLines([
    L(700, [46, 'DAY 4 — Thursday: Systems']),
    L(680, [46, 'Time'], [116, 'Activity / Session'], [401, 'Department / Facilitator']),
    L(660, [46, '09:30 – 10:30'], [116, 'ERP walkthrough'], [401, 'CTO / Tech Team']),
    { page: 2, y: 790, items: [{ x: 46, str: 'Time' }, { x: 116, str: 'Activity / Session' }, { x: 401, str: 'Department / Facilitator' }] },
    { page: 2, y: 770, items: [{ x: 46, str: '16:30 – 17:30' }, { x: 116, str: 'Practice: reconcile' }, { x: 401, str: 'Finance Team' }] },
  ]);
  assert.equal(r.days.length, 1);
  assert.equal(r.days[0].sessions.length, 2);
  assert.equal(r.days[0].sessions[1].activity, 'Practice: reconcile');
});

test('a day without a table: one session per bullet', () => {
  const r = parseOrientationLines([
    L(700, [46, 'DAY 1: Studio tour']),
    L(680, [64, '•'], [82, 'Meet the bridal team']),
    L(660, [64, '•'], [82, 'Kit and hygiene standards for']),
    L(647, [82, 'every booking']),
  ]);
  assert.deepEqual(r.days[0].sessions.map((s) => s.activity), ['Meet the bridal team', 'Kit and hygiene standards for every booking']);
  assert.match(r.warnings.join(' '), /role title/);
});

test('no DAY headings → no days and a warning', () => {
  const r = parseOrientationLines([L(700, [46, 'Some unrelated document'])]);
  assert.equal(r.days.length, 0);
  assert.match(r.warnings.join(' '), /No "DAY 1/);
});

// A real PDF in the departments' layout, made with pdfkit.
const makePdf = () => new Promise((resolve) => {
  const doc = new PDFDocument({ size: 'A4', margin: 46 });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  doc.on('end', () => resolve(Buffer.concat(chunks)));
  doc.fontSize(14).text('BRIDAL MAKEUP ARTIST', 46, 60);
  doc.fontSize(10).text('3-DAY ORIENTATION & ONBOARDING PLAN', 46, 80);
  doc.text('Purpose of this Orientation', 46, 110);
  doc.text('Prepare the artist for client work.', 46, 125);
  let y = 160;
  for (const [n, title, rows] of [
    [1, 'Monday: Welcome', [['09:30 – 10:30', 'Welcome and kit handover', 'HR Department'], ['10:30 – 12:00', 'Studio hygiene standards', 'Artist Head']]],
    [2, 'Tuesday: Shadowing', [['09:30 – 13:00', 'Shadow a senior artist', 'Senior Bridal Stylist']]],
    [3, 'Wednesday: Review', [['10:00 – 11:00', 'Week review', 'HR / Management']]],
  ]) {
    doc.text(`DAY ${n} — ${title}`, 46, y); y += 16;
    doc.text(`Objective: Day ${n} goal.`, 46, y); y += 16;
    doc.text('Time', 46, y); doc.text('Activity / Session', 116, y); doc.text('Department / Facilitator', 401, y); y += 16;
    for (const [t, a, f] of rows) { doc.text(t, 46, y); doc.text(a, 116, y); doc.text(f, 401, y); y += 16; }
    y += 10;
  }
  doc.text('Week 1 Success Checklist', 46, y); y += 16;
  doc.text('• Can run a bridal trial alone', 46, y); y += 16;
  doc.text('Post-Orientation Follow-up', 46, y); y += 16;
  doc.text('• Day 15: HR check-in', 46, y);
  doc.end();
});

test('end to end on a generated PDF', async () => {
  const r = await parseOrientationPdf(await makePdf());
  assert.equal(r.roleTitle, 'Bridal Makeup Artist');
  assert.equal(r.days.length, 3);
  assert.deepEqual(r.days[0].sessions[1], { time: '10:30 – 12:00', activity: 'Studio hygiene standards', facilitator: 'Artist Head' });
  assert.equal(r.days[1].sessions[0].facilitator, 'Senior Bridal Stylist');
  assert.equal(r.days[2].objective, 'Day 3 goal.');
  assert.deepEqual(r.successChecklist, ['Can run a bridal trial alone']);
  assert.deepEqual(r.followUps, [{ day: 15, note: 'HR check-in' }]);
});

test('endpoint: HR gets the cleaned plan content; nothing is saved', async () => {
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await new Promise((resolve) => {
    Promise.resolve(parseOrientationDocument({ user: { _id: 'u', role: 'hr', permissions: [] }, file: { buffer: null } }, res, resolve))
      .then(() => resolve());
  }).catch(() => {});
  // A missing/broken file answers 422 with a readable message.
  assert.equal(res.statusCode, 422);

  const pdf = await makePdf();
  const res2 = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await new Promise((resolve) => {
    Promise.resolve(parseOrientationDocument({ user: { _id: 'u', role: 'hr', permissions: [] }, file: { buffer: pdf } }, res2, resolve))
      .then(() => resolve());
  });
  assert.equal(res2.statusCode, 200);
  assert.equal(res2.body.days.length, 3);
  assert.equal(res2.body.days[0].dayNumber, 1);
  assert.deepEqual(res2.body.days[0].topics[0], '09:30 – 10:30 · Welcome and kit handover (HR Department)');
});
