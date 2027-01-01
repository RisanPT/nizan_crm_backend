import { test } from 'node:test';
import assert from 'node:assert/strict';
import PDFDocument from 'pdfkit';
import { bookedSince, changeRows, changedCells, cleanCells, dupKeysOf, mergeRows, neverConfirmed, twinOf } from '../utils/crmRegisters.js';
import { savedLine, stillToFill, reportFigures, typedChanges, boxesOf, weekPeriod } from '../utils/crmReportFigures.js';
import { recordStatusChange } from '../utils/crmBookingAudit.js';
import { isRealDay } from '../utils/istDate.js';
import { printable, textLines } from '../services/pdfText.js';
import { sheetOf } from '../services/crmReportExport.js';

// The rules the audit of 2027-01-01 found wanting (the flow through the server: tests/e2e/crm-report-rules.e2e.mjs).

const t = (d, h = '12:00') => new Date(`${d}T${h}:00+05:30`);
const booking = (fields) => ({ _id: 'b1', customerName: 'Amina', status: 'confirmed', selectedDates: ['2026-12-20'], createdAt: t('2026-11-01'), ...fields });
const step = (status, from, d, workDate) => ({ status, from, at: t(d), byName: 'Asha', ...(workDate ? { workDate } : {}) });
const changes = (fields) => changeRows([booking(fields)]).map((r) => [r.refId, r.cells.type, r.cells.originalDate, r.cells.newDate, r.cells.dateNotFixed, r.cells.changedOn]);

test('a postponed work: waiting for its date, given one, postponed again, cancelled in the end', () => {
  const first = step('postponed', 'confirmed', '2026-12-02', '2026-12-20');
  assert.deepEqual(changes({ status: 'postponed', statusHistory: [first] }), [['b1', 'Postponed', '2026-12-20', '', false, '2026-12-02']]);
  // the new date typed while it still says postponed
  assert.deepEqual(changes({ status: 'postponed', selectedDates: ['2027-01-09'], statusHistory: [first] }), [['b1', 'Postponed', '2026-12-20', '2027-01-09', false, '2026-12-02']]);
  const back = step('confirmed', 'postponed', '2026-12-05', '2026-12-20');
  assert.deepEqual(changes({ selectedDates: ['2027-01-09'], statusHistory: [first, back] }), [['b1', 'Postponed', '2026-12-20', '2027-01-09', false, '2026-12-02']]);
  const second = step('postponed', 'confirmed', '2026-12-28', '2027-01-09');
  assert.deepEqual(changes({ selectedDates: ['2027-02-01'], statusHistory: [first, back, second, step('confirmed', 'postponed', '2026-12-29', '2027-01-09')] }), [
    ['b1', 'Postponed', '2026-12-20', '2027-01-09', false, '2026-12-02'],
    ['b1|Postponed|2026-12-28', 'Postponed', '2027-01-09', '2027-02-01', false, '2026-12-28'],
  ]);
  // never given a date: cancelled
  assert.deepEqual(changes({ status: 'cancelled', statusHistory: [first, step('cancelled', 'postponed', '2026-12-10', '2026-12-20')] }), [
    ['b1', 'Postponed', '2026-12-20', '', true, '2026-12-02'],
    ['b1|Cancelled|2026-12-10', 'Cancelled', '2026-12-20', '', false, '2026-12-10'],
  ]);
});

test('put back on the same day it was not postponed; pressed twice on a day it is one; from before the day was kept the original date is left open', () => {
  const press = step('postponed', 'confirmed', '2026-12-02', '2026-12-20');
  assert.deepEqual(changes({ statusHistory: [press, step('confirmed', 'postponed', '2026-12-02', '2026-12-20')] }), []);
  assert.equal(changes({ status: 'postponed', statusHistory: [press, step('confirmed', 'postponed', '2026-12-02', '2026-12-20'), press] }).length, 1);
  assert.deepEqual(changes({ selectedDates: ['2027-01-09'], statusHistory: [step('postponed', 'confirmed', '2026-12-02'), step('confirmed', 'postponed', '2026-12-04')] }), [['b1', 'Postponed', '', '2027-01-09', false, '2026-12-02']]);
  // no history at all (an older booking): the booking's own state, as before
  assert.deepEqual(changes({ status: 'cancelled', cancelledAt: t('2026-12-03') }), [['b1', 'Cancelled', '2026-12-20', '', false, '2026-12-03']]);
});

test('the work\'s day before a status change is kept in the history', () => {
  const b = booking({ statusHistory: [] });
  b.status = 'postponed';
  recordStatusChange(b, { from: 'confirmed', to: 'postponed', user: { _id: 'u', name: 'Asha' }, workDate: '2026-12-20', now: t('2026-12-02') });
  assert.equal(b.statusHistory[0].workDate, '2026-12-20');
  recordStatusChange(b, { from: 'postponed', to: 'confirmed', now: t('2026-12-03') });
  assert.equal('workDate' in b.statusHistory[1], false);
});

test('since when a booking is one; a request cancelled before anybody confirmed it never was', () => {
  const made = t('2026-11-01');
  assert.deepEqual(bookedSince(booking({})), made, 'no history: the day it was made');
  assert.deepEqual(bookedSince(booking({ statusHistory: [step('confirmed', '', '2026-11-02')] })), made, 'made in the app');
  assert.deepEqual(bookedSince(booking({ statusHistory: [step('pending', '', '2026-11-01'), step('confirmed', 'pending', '2026-11-05')] })), t('2026-11-05'));
  assert.deepEqual(bookedSince(booking({ statusHistory: [step('completed', 'confirmed', '2026-12-20')] })), made, 'booked before its history starts');
  assert.equal(bookedSince(booking({ status: 'pending' })), null);
  const asked = booking({ status: 'cancelled', statusHistory: [step('pending', '', '2026-11-01'), step('cancelled', 'pending', '2026-11-03')] });
  assert.deepEqual([neverConfirmed(asked), bookedSince(asked), changeRows([asked])], [true, null, []]);
  assert.equal(neverConfirmed(booking({ status: 'cancelled' })), false, 'an older one says nothing: it counts');
  assert.equal(neverConfirmed(booking({ status: 'cancelled', statusHistory: [step('cancelled', 'confirmed', '2026-11-03')] })), false);
});

test('the same row by hand and in the ERP: a Nizan bride, the outside artist too, a postponed work with no original date', () => {
  const erp = [{ refId: 'x', cells: { bride: 'Sana', owner: 'Nizan', workDate: '2026-12-08', bookedOn: '2026-11-01', startMsgOn: '2026-12-01', workStatus: 'Completed' } }];
  assert.equal(twinOf('bookings', { bride: ' sana ', owner: 'Nizan', workDate: '2026-12-08', workStatus: 'Completed' }, erp).refId, 'x');
  assert.equal(twinOf('bookings', { bride: 'Sana', owner: 'Nizan', bookedOn: '2026-11-01', workStatus: 'Booked' }, erp).refId, 'x');
  assert.equal(twinOf('bookings', { bride: 'Sana', owner: 'Team N', startMsgOn: '2026-12-01', workStatus: 'Message sent' }, erp), null, 'another owner');
  assert.equal(twinOf('bookings', { bride: 'Sana', owner: 'Nizan', workDate: '2026-12-08', workStatus: 'Completed' }, [{ refId: 'x', cells: { ...erp[0].cells, workStatus: 'Cancelled' } }]), null, 'the ERP does not count hers');
  assert.notDeepEqual(dupKeysOf('outsource', { client: 'A', workDate: '2026-12-08', artist: 'R' }), dupKeysOf('outsource', { client: 'A', workDate: '2026-12-08', artist: 'D' }));
  const old = [{ refId: 'p', cells: { client: 'Mia', type: 'Postponed', originalDate: '', newDate: '2027-01-09', changedOn: '2026-12-02' } }];
  assert.equal(twinOf('changes', { client: 'Mia', type: 'Postponed', originalDate: '2026-12-20', changedOn: '2026-12-02' }, old).refId, 'p');
  assert.equal(twinOf('changes', { client: 'Mia', type: 'Postponed', originalDate: '2026-12-20', newDate: '2027-01-09', changedOn: '2026-12-09' }, old).refId, 'p');
  assert.equal(twinOf('changes', { client: 'Mia', type: 'Postponed', originalDate: '2026-12-20', changedOn: '2026-12-30' }, old), null);
});

test('mergeRows: a blank note hides nothing, collected photos are received, a hand review of 1 or 2 stars is negative, a twin outside the range is not counted', () => {
  const merged = mergeRows('photos', [{ refId: 'b', cells: { bride: 'A', workDate: '2026-12-08', requestedOn: '', received: true, receivedOn: '', pendingReason: '' } }], [{ refId: 'b', cells: { received: false, pendingReason: 'Travelling' } }]);
  assert.deepEqual([merged[0].cells.received, merged[0].cells.pendingReason], [true, 'Travelling']);
  const trial = mergeRows('reviews', [{ refId: 'r', cells: { date: '2026-12-08', client: 'A', stars: 2, comment: '', negative: true, member: 'Kavya', action: '' } }], [{ refId: 'r', cells: { member: '', negative: false } }]);
  assert.deepEqual([trial[0].cells.member, trial[0].cells.negative], ['Kavya', false], 'not negative is a decision, a blank name is not');
  const hand = mergeRows('reviews', [], [], [{ _id: 'h', cells: { date: '2026-12-08', client: 'B', stars: 1, negative: false } }]);
  assert.equal(hand[0].cells.negative, true);
  const far = mergeRows('changes', [], [], [{ _id: 'h', cells: { client: 'C', type: 'Cancelled', originalDate: '2026-12-20', changedOn: '2026-12-02' } }], [{ refId: 'erp', cells: { client: 'c', type: 'Cancelled', originalDate: '2026-12-20', changedOn: '2026-12-09' } }]);
  assert.deepEqual(far.map((r) => [r.id, r.dupOf]), [['h', 'erp']], 'marked; the ERP\'s own row is not added to this range');
});

test('what counts as a change', () => {
  assert.deepEqual(changedCells({ a: '', b: false, c: null, d: 'x ', e: 2 }, { d: 'x', e: '2' }), [], 'blank, no and not there are the same');
  assert.deepEqual(changedCells({ a: 'x', b: true, c: '' }, { c: 'y' }), ['a', 'b', 'c']);
});

test('a row\'s rule stops only a change it is about', () => {
  const was = { client: 'A', type: 'Postponed', originalDate: '2026-12-20', newDate: '2026-12-18', reason: '' };
  assert.deepEqual(cleanCells('changes', { ...was, reason: 'Exam' }, { auto: true, existing: was }).cells.reason, 'Exam');
  assert.match(cleanCells('changes', { newDate: '2026-12-10' }, { auto: true, existing: was }).error, /after its original date/);
  assert.match(cleanCells('support', { date: '2026-02-31', client: 'A', type: 'Follow-up' }).error, /choose a date/);
  assert.deepEqual(['2026-02-28', '2028-02-29', '2026-02-29', '2026-13-01', '2026-00-10', 'x', null].map(isRealDay), [true, true, false, false, false, false, false]);
});

test('two outside artists on one bride are one work; a hand row on the same bride joins it', () => {
  const row = (refId, artist, scope, extra = {}) => ({ refId, auto: true, day: '2026-12-08', link: { bookingId: 'b1' }, cells: { workDate: '2026-12-08', client: 'Amina', artist, scope }, ...extra });
  const figures = (outsource) => reportFigures({ rows: { outsource }, period: weekPeriod('2026-12-08'), today: '2026-12-20' }).outsource;
  const two = figures([row('b1|r', 'Rani', 'Whole'), row('b1|d', 'Devi', 'Whole')]);
  assert.deepEqual([two.total, two.whole, two.partial, two.byArtist.map((a) => a.label)], [1, 1, 0, ['Devi', 'Rani']]);
  const three = figures([row('b1|r', 'Rani', 'Partial'), row('', 'Sona', 'Partial', { auto: false, link: null }), { ...row('b2|r', 'Rani', 'Whole', { link: { bookingId: 'b2' } }), cells: { workDate: '2026-12-09', client: 'Zoya', artist: 'Rani', scope: 'Whole' }, day: '2026-12-09' }]);
  assert.deepEqual([three.total, three.whole, three.partial], [2, 1, 1]);
});

test('a row the ERP also has is not asked about; a running week is asked like any other', () => {
  const period = weekPeriod('2026-12-08');
  const photo = { day: '2026-12-08', cells: { bride: 'A', received: false, pendingReason: '' } };
  assert.deepEqual(stillToFill({ rows: { photos: [{ ...photo, dupOf: 'x' }] }, period }), []);
  assert.deepEqual(stillToFill({ rows: { photos: [photo] }, period }), ['Pending reason needed for brides who have not sent photos (A).']);
});

test('two people in one form: what changes, and what somebody else changed in the meantime', () => {
  const saved = boxesOf({ notes: { remarks: 'Asha\'s' }, mainPendingReason: 'Travelling', staffAllocatedUpTo: '' });
  assert.deepEqual(typedChanges(saved, { remarks: 'Asha\'s', staffWhy: 'x' }, { remarks: '', staffWhy: '' }), { changed: { staffWhy: 'x' }, conflicts: [] });
  const c = typedChanges(saved, { remarks: 'Binu\'s', mainPendingReason: '' }, { remarks: '', mainPendingReason: 'Travelling' });
  assert.deepEqual(c, { changed: { remarks: 'Binu\'s', mainPendingReason: '' }, conflicts: [{ key: 'remarks', label: 'Remarks', saved: 'Asha\'s' }] });
  assert.deepEqual(typedChanges(saved, { remarks: 'Binu\'s' }).conflicts, [], 'an older app says nothing of what it showed');
  assert.deepEqual(boxesOf({ notes: { remarks: ' a ', other: 'x' } }), { remarks: 'a' });
});

test('the PDF writes Malayalam, an arrow as a word, and leaves out what no font has', () => {
  assert.equal(printable('Reviews received 1 → 2 😀 · ₹500'), 'Reviews received 1 to 2  · Rs 500');
  assert.equal(printable('വധു യാത്രയിലാണ്'), 'വധു യാത്രയിലാണ്');
  assert.equal(printable('नमस्ते hello'), '[…] hello');
  assert.equal(printable('ā\tb\r\nc'), 'a b\nc');
  const doc = new PDFDocument({ size: 'A4' });
  const text = 'വധു യാത്രയിലാണ്, photos next week. '.repeat(20).trim();
  const lines = textLines(doc, text, 200, { size: 9 });
  assert.ok(lines.length > 8);
  assert.equal(lines.join(' '), text, 'nothing is lost in the breaking');
  const long = textLines(doc, 'a'.repeat(400), 100, { size: 9 });
  assert.equal(long.join(''), 'a'.repeat(400));
});

test('an Excel cell never holds more than Excel can', async () => {
  const { default: XLSX } = await import('xlsx');
  const s = sheetOf(XLSX, [['a', 'x'.repeat(40000), 5]]);
  assert.ok(s.B1.v.length < 32767 && /cut: the whole text is in the app/.test(s.B1.v));
  assert.equal(s.C1.v, 5);
});

test('a form that saves by itself: one person\'s saves within ten minutes are one line of its history', () => {
  const at = (hhmm) => new Date(`2026-12-14T${hhmm}:00Z`);
  const save = (history, by, boxes, now) => {
    const { line, place } = savedLine(history, { by, byName: by, boxes, now });
    return place === null ? [...history, line] : history.map((h, i) => (i === place ? line : h));
  };
  let h = save([], 'asha', ['remarks'], at('10:00'));
  h = save(h, 'asha', ['remarks'], at('10:04'));
  h = save(h, 'asha', ['staffWhy'], at('10:13'));
  assert.deepEqual(h, [{ action: 'saved', at: at('10:13'), by: 'asha', byName: 'asha', note: 'Remarks · Why more staff are needed' }]);
  // somebody else in between, and a longer break, start a new line
  h = save(h, 'binu', ['remarks'], at('10:14'));
  h = save(h, 'asha', ['remarks'], at('10:15'));
  h = save(h, 'asha', ['remarks'], at('10:25'));
  assert.deepEqual(h.map((x) => [x.by, x.at]), [['asha', at('10:13')], ['binu', at('10:14')], ['asha', at('10:15')], ['asha', at('10:25')]]);
  // a line of another kind (a week approved before 2027) is never written over
  assert.equal(savedLine([{ action: 'approved', at: at('10:00'), by: 'asha' }], { by: 'asha', byName: 'Asha', boxes: ['remarks'], now: at('10:01') }).place, null);
});
