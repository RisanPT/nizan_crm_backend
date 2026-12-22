// The weekly form as a download (services/crmWeekExport.js): node --test tests/crmWeekExport.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { crmWeekPdf, crmWeekXlsx, weekFormSections } from '../services/crmWeekExport.js';
import { OVERRIDE_FIELDS, effectiveCounts, reportFigures, weekPeriod } from '../utils/crmReportFigures.js';
import { REGISTERS } from '../utils/crmRegisters.js';

const records = Object.fromEntries(Object.keys(OVERRIDE_FIELDS).map((k, i) => [k, (i % 4) + 1]));
const view = (extra = {}) => {
  const overrides = { newClients: 9 };
  return {
    week: { from: '2026-12-07', to: '2026-12-13', label: 'Week 50 · 07 Dec – 13 Dec 2026', fileTag: 'Week50_2026' },
    status: 'submitted',
    preparedBy: 'Asha',
    reviewedBy: '',
    records,
    effective: effectiveCounts(records),
    sources: Object.fromEntries(Object.keys(records).map((k) => [k, k === 'newClients' ? { erp: 0, hand: 1 } : { erp: records[k], hand: 0 }])),
    typed: { overrides, notes: { remarks: 'Two artists short on Sunday', formsPendingReason: 'Awaiting reply' }, mainPendingReason: '', staffAllocatedUpTo: '' },
    auto: { trialsBookedMonth: 6, monthLabel: 'December 2026', latestFormSentOn: '2026-12-10', averageRating: 4.5, leaveApplied: 2, staffAllocatedUpTo: '2026-12-20', mainPendingReason: 'Travelling' },
    lists: {
      negativeReviews: [{ cells: { client: 'Diya', stars: 2, member: 'Ammu', comment: 'Late', action: 'Called back' } }],
      pendingForms: [],
      pendingPhotos: [{ cells: { bride: 'Zara', workDate: '2026-12-10', pendingReason: 'Travelling' } }],
      outsource: [],
      shoots: [],
      leave: [],
      changes: [{ cells: { client: 'Fathima', type: 'Postponed', originalDate: '2026-12-12', newDate: '', dateNotFixed: true, reason: 'Family function' } }],
      staff: [{ cells: { raisedOn: '2026-12-08', role: 'Makeup artist', count: 2, reason: 'Season', neededBy: '2026-12-20' } }],
    },
    ...extra,
  };
};

test('the thirteen sections in the form\'s order; each count is the rows\' count, split ERP / by hand; a number typed before is history', () => {
  const s = weekFormSections(view());
  assert.deepEqual(s.map((x) => x.n), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  const nc = s[0].fields.find((f) => f.label === 'New clients');
  assert.deepEqual([nc.value, nc.erp, nc.hand, nc.typedEarlier], [1, 0, 1, 9], 'the 9 typed before is not the count');
  const fu = s[0].fields.find((f) => f.label === 'Follow-up clients');
  assert.deepEqual([fu.hand, fu.typedEarlier], [0, null]);
  // the Auto total is the rows' counts added up
  assert.equal(s[0].fields.find((f) => f.auto).value, records.newClients + records.followUpClients + records.supportClients);
});

test('the Auto figures, the notes typed in and the week\'s rows', () => {
  const s = weekFormSections(view());
  assert.equal(s[1].fields.find((f) => f.auto).label, 'Trials booked this month (December 2026) (Auto)');
  assert.equal(s[2].notes[0].text, 'Awaiting reply');
  assert.deepEqual(s[3].lists[0].rows, [['Diya', '2', 'Ammu', 'Late', 'Called back']]);
  assert.equal(s[6].fields.find((f) => f.label === 'Main pending reason').value, 'Travelling', 'the registers\' main reason when none is typed');
  assert.deepEqual(s[10].lists[0].rows[0].slice(0, 4), ['Fathima', 'Postponed', '12 Dec', 'Not fixed']);
  const alloc = s[11].fields[0];
  assert.deepEqual([alloc.value, alloc.typed], ['20 Dec 2026', false]);
  assert.equal(s[12].notes[0].text, 'Two artists short on Sunday');
});

test('a typed "staff allocated up to" and main pending reason win over the registers\'', () => {
  const v = view();
  v.typed.staffAllocatedUpTo = '2026-12-31';
  v.typed.mainPendingReason = 'Waiting for album';
  const s = weekFormSections(v);
  assert.deepEqual([s[11].fields[0].value, s[11].fields[0].typed], ['31 Dec 2026', true]);
  assert.equal(s[6].fields.find((f) => f.label === 'Main pending reason').value, 'Waiting for album');
});

test('the PDF and the Excel are made (an empty week too)', async () => {
  for (const v of [view(), view({ lists: {}, typed: { overrides: {}, notes: {} }, effective: effectiveCounts(records) })]) {
    const doc = crmWeekPdf(v, { exportedOn: '2026-12-14', exportedBy: 'Meera' });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    const done = new Promise((r) => doc.on('end', r));
    doc.end();
    await done;
    assert.equal(Buffer.concat(chunks).subarray(0, 4).toString(), '%PDF');
    const buf = await crmWeekXlsx(v, { exportedOn: '2026-12-14' });
    assert.equal(buf.subarray(0, 2).toString(), 'PK');
  }
});

// the pages of a made PDF, each [width, height] (pdfkit writes the page boxes as plain text)
const pdfPages = async (doc) => {
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((r) => doc.on('end', r));
  doc.end();
  await done;
  const raw = Buffer.concat(chunks).toString('latin1');
  return [...raw.matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)].map((m) => [Number(m[1]), Number(m[2])]);
};

test('with the week\'s dashboard, the PDF opens with its three landscape pages, then the form on portrait pages', async () => {
  const period = weekPeriod('2026-12-07');
  const rows = Object.fromEntries(Object.keys(REGISTERS).map((k) => [k, []]));
  const figures = reportFigures({ rows, period, today: '2026-12-14' });
  const meta = { preparedBy: 'Asha', approvedBy: '', exportedOn: '2026-12-14', exportedBy: 'Meera' };
  const alone = await pdfPages(crmWeekPdf(view(), meta));
  const both = await pdfPages(crmWeekPdf(view(), meta, { figures, period, meta }));
  assert.ok(alone.length >= 1 && alone.every(([w, h]) => w < h), 'the form alone: portrait pages');
  assert.equal(both.length, alone.length + 3);
  assert.ok(both.slice(0, 3).every(([w, h]) => w > h), 'the dashboard first, landscape');
  assert.deepEqual(both.slice(3), alone, 'then the same form pages');
});
