import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bookingRows,
  changeRows,
  cleanCells,
  dupKeyOf,
  mergeRows,
  rowDay,
  outsourceRows,
  photoRows,
  reviewRows,
  supportRows,
  trialRows,
  workStatusOf,
} from '../utils/crmRegisters.js';
import {
  allocatedUpTo,
  changedSince,
  cleanWeekInput,
  countProblems,
  effectiveCounts,
  isoWeekOf,
  legacyTyped,
  missingForSubmit,
  reportFigures,
  reportStatus,
  resolvePeriod,
  weekCounts,
  weeksIn,
} from '../utils/crmReportFigures.js';

const TODAY = '2026-12-14';

test('ISO weeks and periods: weeks 45–48 for 2–29 Nov 2026, months by calendar dates, custom up to a year', () => {
  assert.deepEqual(isoWeekOf('2026-11-02'), { year: 2026, week: 45 });
  assert.deepEqual(isoWeekOf('2026-11-29'), { year: 2026, week: 48 });
  assert.deepEqual(isoWeekOf('2026-01-01'), { year: 2026, week: 1 });
  assert.deepEqual(isoWeekOf('2027-01-01'), { year: 2026, week: 53 });
  const w = resolvePeriod({ period: 'week', week: '2026-11-25' }, TODAY);
  assert.equal(w.from, '2026-11-23');
  assert.equal(w.to, '2026-11-29');
  assert.equal(w.fileTag, 'Week48_2026');
  const m = resolvePeriod({ period: 'month', month: '2026-11' }, TODAY);
  assert.equal(m.from, '2026-11-01');
  assert.equal(m.to, '2026-11-30');
  assert.equal(m.fileTag, 'Nov_2026');
  assert.equal(resolvePeriod({}, TODAY).month, '2026-12');
  assert.ok(resolvePeriod({ period: 'custom', from: '2026-01-01', to: '2027-06-01' }, TODAY).error);
  assert.ok(resolvePeriod({ period: 'custom', from: '2026-02-01', to: '2026-01-01' }, TODAY).error);
  // a week that crosses two months splits at the month's edge
  const weeks = weeksIn('2026-11-01', '2026-11-30');
  assert.deepEqual(weeks.map((x) => x.label), ['Wk 44', 'Wk 45', 'Wk 46', 'Wk 47', 'Wk 48', 'Wk 49']);
  assert.equal(weeks[0].from, '2026-11-01');
  assert.equal(weeks[0].to, '2026-11-01');
  assert.equal(weeks[5].to, '2026-11-30');
});

test('cleanCells: typed rows need the required columns; AUTO rows take only the CRM columns; staff decision is management only', () => {
  assert.match(cleanCells('verification', { client: 'A' }).error, /Form sent date/);
  assert.deepEqual(cleanCells('verification', { client: 'A', sentOn: '2026-11-23', filled: 'no' }).cells, { client: 'A', sentOn: '2026-11-23', filled: false });
  assert.match(cleanCells('verification', { client: 'A', sentOn: '2026-11-23', filledOn: '2026-11-20' }).error, /before the sent date/);
  // an AUTO trial: the record's columns are ignored, the CRM's are kept
  assert.deepEqual(cleanCells('trials', { bride: 'X', complaint: 'Shade mismatch', resolved: true }, { auto: true }).cells, { complaint: 'Shade mismatch', resolved: true });
  assert.match(cleanCells('leave', { reason: 'x' }, { auto: true }).error, /read only/);
  assert.match(cleanCells('outsource', { workDate: '2026-11-28', client: 'C', artist: 'Y', scope: 'Partial' }).error, /part given/);
  assert.match(cleanCells('reviews', { date: '2026-11-27', client: 'C', stars: 7 }).error, /at most 5/);
  assert.match(cleanCells('staff', { raisedOn: '2026-11-28', role: 'Artist', count: 2, reason: 'Season', decision: 'Approved' }).error, /Only management/);
  assert.equal(cleanCells('staff', { decision: 'Approved' }, { management: true, existing: { raisedOn: '2026-11-28', role: 'Artist', count: 2, reason: 'x' } }).cells.decision, 'Approved');
  assert.match(cleanCells('bookings', { owner: 'Someone' }, { auto: true }).error, /Nizan, Team N/);
  assert.equal(cleanCells('bookings', { owner: 'nizan' }, { auto: true }).cells.owner, 'Nizan');
});

test('AUTO rows: bookings (company, status), photos (works done), trials, reviews (negative), outsource (whole / partial), changes', () => {
  const b = (o) => ({ _id: o.id, customerName: o.name, status: o.status ?? 'confirmed', company: o.company ?? '', createdAt: new Date('2026-11-02T06:00:00Z'), selectedDates: o.days ?? [], ...o.extra });
  const bookings = [
    b({ id: 'a'.repeat(24), name: 'Bride 03', days: ['2026-11-25'], company: 'nizan' }),
    b({ id: 'b'.repeat(24), name: 'Bride 04', days: ['2026-12-18'] }),
    b({ id: 'c'.repeat(24), name: 'Request', status: 'pending', days: ['2026-11-25'] }),
  ];
  const rows = bookingRows(bookings, TODAY);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => [r.cells.owner, r.cells.workStatus, r.cells.bookedOn]), [['Nizan', 'Completed', '2026-11-02'], ['Team N', 'Booked', '2026-11-02']]);
  assert.equal(workStatusOf({ status: 'postponed', selectedDates: ['2026-11-01'] }, TODAY), 'Postponed');
  assert.deepEqual(photoRows(bookings, TODAY, (id) => id === 'a'.repeat(24)).map((r) => [r.cells.bride, r.cells.received]), [['Bride 03', true]]);

  const t = trialRows([{ _id: 't1', clientName: 'Bride 01', trialDate: '2026-11-24', status: 'completed', createdAt: new Date('2026-11-02T05:00:00Z'), assignedStaff: [{ artistName: 'Nizan', roleType: 'lead' }, { artistName: 'Helper', roleType: 'assistant' }] }]);
  assert.deepEqual(t[0].cells, { bookedOn: '2026-11-02', trialDate: '2026-11-24', bride: 'Bride 01', artist: 'Nizan', status: 'Completed', complaint: '', action: '', resolved: false });

  const r = reviewRows([
    { _id: 'r1', brideName: 'Client 05', overall: 5, likedMost: 'Loved the look', artistName: 'Nizan', submittedAt: new Date('2026-11-24T08:00:00Z') },
    { _id: 'r2', brideName: 'Client 06', overall: 2, couldBeBetter: 'Late arrival at venue', artistName: 'Staff A', submittedAt: new Date('2026-11-27T08:00:00Z') },
    { _id: 'r3', brideName: 'Client 07', overall: 4, complaint: true, submittedAt: new Date('2026-11-27T08:00:00Z') },
  ]);
  assert.deepEqual(r.map((x) => [x.cells.stars, x.cells.negative, x.cells.comment]), [[5, false, 'Loved the look'], [2, true, 'Late arrival at venue'], [4, true, '']]);

  const o = outsourceRows(
    [
      { bookingId: 'b1', associateId: 'x1', associateName: 'Artist X', customerName: 'Client 07', firstDay: '2026-11-26', role: '', services: ['Bridal'] },
      { bookingId: 'b2', associateId: 'y1', associateName: 'Artist Y', customerName: 'Client 08', firstDay: '2026-11-28', role: 'Hairstyling', services: [] },
    ],
    (id) => id === 'b2'
  );
  assert.deepEqual(o.map((x) => [x.cells.scope, x.cells.part]), [['Whole', 'Full work'], ['Partial', 'Hairstyling']]);

  const ch = changeRows([
    { _id: 'k1', customerName: 'Client 09', status: 'cancelled', cancelReason: 'price', selectedDates: ['2026-11-27'], statusHistory: [{ status: 'cancelled', at: new Date('2026-11-20T06:00:00Z'), byName: 'Staff B' }] },
    { _id: 'k2', customerName: 'Client 10', status: 'postponed', selectedDates: ['2026-11-29'], statusHistory: [{ status: 'postponed', at: new Date('2026-11-21T06:00:00Z'), byName: 'Staff B' }] },
    { _id: 'k3', customerName: 'Live', status: 'confirmed' },
  ]);
  assert.deepEqual(ch.map((x) => [x.cells.type, x.cells.reason, x.cells.changedOn, x.cells.updatedBy]), [['Cancelled', 'Budget', '2026-11-20', 'Staff B'], ['Postponed', '', '2026-11-21', 'Staff B']]);
});

test('support rows: one per client and day, the weightiest type, Open if any of it is', () => {
  const rows = supportRows([
    { at: new Date('2026-11-23T05:00:00Z'), client: 'p:1', name: 'Client 01', type: 'Follow-up', byName: 'Staff A' },
    { at: new Date('2026-11-23T09:00:00Z'), client: 'p:1', name: 'Client 01', type: 'New enquiry', byName: 'Staff A', open: true },
    { at: new Date('2026-11-24T05:00:00Z'), client: 'p:1', name: 'Client 01', type: 'Follow-up', byName: 'Staff B' },
  ]);
  assert.deepEqual(rows.map((r) => [r.cells.date, r.cells.type, r.cells.status]), [['2026-11-23', 'New enquiry', 'Open'], ['2026-11-24', 'Follow-up', 'Closed']]);
});

test('mergeRows lays the CRM notes over AUTO rows (only the CRM columns) and adds the typed rows', () => {
  const auto = [{ refId: 't1', cells: { bookedOn: '2026-11-02', trialDate: '2026-11-24', bride: 'B', artist: 'N', status: 'Completed', complaint: '', action: '', resolved: false } }];
  const notes = [{ _id: 'n1', refId: 't1', cells: { complaint: 'Shade mismatch', bride: 'HACK' }, updatedByName: 'Staff A' }];
  const typed = [{ _id: 'm1', refId: '', cells: { bookedOn: '2026-11-10', trialDate: '2026-11-26', bride: 'Typed' } }];
  const rows = mergeRows('trials', auto, notes, typed);
  assert.equal(rows.length, 2);
  const a = rows.find((r) => r.auto);
  assert.equal(a.cells.complaint, 'Shade mismatch');
  assert.equal(a.cells.bride, 'B');
  assert.equal(rows[0].day, '2026-11-26');
});

const sampleRows = () => {
  const R = (cells, extra = {}) => ({ id: '', auto: true, cells, day: '', ...extra });
  return {
    support: [
      R({ date: '2026-11-03', client: 'A', type: 'New enquiry' }, { clientKey: 'p:a', day: '2026-11-03' }),
      R({ date: '2026-11-20', client: 'A', type: 'Follow-up' }, { clientKey: 'p:a', day: '2026-11-20' }),
      R({ date: '2026-11-20', client: 'B', type: 'Support / issue' }, { clientKey: 'p:b', day: '2026-11-20' }),
      R({ date: '2026-12-01', client: 'C', type: 'Follow-up' }, { clientKey: 'p:c', day: '2026-12-01' }),
    ],
    trials: [
      R({ bookedOn: '2026-11-02', trialDate: '2026-11-24', status: 'Completed', complaint: 'None' }),
      R({ bookedOn: '2026-11-10', trialDate: '2026-11-26', status: 'Completed', complaint: 'Shade mismatch', resolved: true, bride: 'B2' }),
      R({ bookedOn: '2026-11-12', trialDate: '2026-11-27', status: 'Postponed', complaint: '' }),
      R({ bookedOn: '2026-10-30', trialDate: '2026-11-05', status: 'Cancelled', complaint: '' }),
    ],
    verification: [R({ client: 'C3', sentOn: '2026-11-23', filled: true, filledOn: '2026-11-25' }), R({ client: 'C4', sentOn: '2026-11-27', filled: false, pendingReason: '' })],
    reviews: [
      R({ date: '2026-11-24', client: 'C5', stars: 5, negative: false }),
      R({ date: '2026-11-27', client: 'C6', stars: 2, negative: true, member: 'Staff A', comment: 'Late arrival', action: '' }),
    ],
    bookings: [
      R({ workDate: '2026-11-25', owner: 'Nizan', bookedOn: '2026-09-14', startMsgOn: '2026-11-15', workStatus: 'Completed' }),
      R({ workDate: '2026-12-18', owner: 'Team N', bookedOn: '2026-11-28', startMsgOn: '', workStatus: 'Booked' }),
      R({ workDate: '2026-11-21', owner: 'Team N', bookedOn: '2026-11-01', startMsgOn: '2026-11-02', workStatus: 'Completed' }),
    ],
    photos: [R({ bride: 'B5', workDate: '2026-11-21', received: true }), R({ bride: 'B6', workDate: '2026-11-22', received: false, pendingReason: 'Travelling' }), R({ bride: 'B7', workDate: '2026-11-23', received: false })],
    outsource: [R({ workDate: '2026-11-26', artist: 'X', scope: 'Whole', part: 'Full work' }), R({ workDate: '2026-11-28', artist: 'Y', scope: 'Partial', part: '' })],
    shoots: [R({ date: '2026-11-24', type: 'Bridal editorial', status: 'Done' }), R({ date: '2026-11-25', type: 'Reel', status: 'Cancelled' })],
    leave: [R({ appliedBy: 'Staff A', appliedOn: '2026-11-16', from: '2026-11-23', to: '2026-11-23', decision: 'Sanctioned' }), R({ appliedBy: 'Staff C', appliedOn: '2026-11-20', from: '2026-11-27', to: '2026-11-27', decision: 'Rejected' })],
    changes: [R({ client: 'C9', type: 'Cancelled', reason: 'Budget', changedOn: '2026-11-20' }), R({ client: 'C10', type: 'Postponed', reason: 'Date change', changedOn: '2026-11-21', newDate: '', dateNotFixed: false })],
    staff: [R({ raisedOn: '2026-11-28', role: 'Artist', count: 2, reason: 'Season', decision: 'Pending' }), R({ raisedOn: '2026-11-28', role: 'CRM executive', count: 1, reason: 'Follow-ups', decision: '' }), R({ raisedOn: '2026-11-01', role: 'Driver', count: 1, reason: 'x', decision: 'Approved' })],
  };
};

test('reportFigures for November: every section from the rows', () => {
  const rows = sampleRows();
  for (const [k, list] of Object.entries(rows)) for (const r of list) if (!r.day) r.day = r.cells.date ?? r.cells.trialDate ?? r.cells.sentOn ?? r.cells.workDate ?? r.cells.appliedOn ?? r.cells.changedOn ?? r.cells.raisedOn ?? '';
  const f = reportFigures({ rows, period: resolvePeriod({ period: 'month', month: '2026-11' }, TODAY), today: TODAY, allocation: { upTo: '2026-12-20', daysAhead: 6, gapDay: '2026-12-21', gapWorks: 1 } });
  assert.equal(f.clients.total, 2, 'a repeat contact counts once');
  assert.deepEqual([f.clients.new, f.clients.followUp, f.clients.support], [1, 0, 1]);
  assert.deepEqual(f.trials, { booked: 3, completed: 2, upcoming: 0, postponed: 1, cancelled: 1, complaints: 1, complaintsResolved: 1, complaintList: [{ bride: 'B2', complaint: 'Shade mismatch', action: '', resolved: true }] });
  assert.deepEqual(f.works.completed, { nizan: 1, team: 1, total: 2 });
  assert.deepEqual(f.works.booked, { nizan: 0, team: 2, total: 2 });
  assert.deepEqual(f.works.startingMessages, { nizan: 1, team: 1, total: 2 });
  assert.deepEqual([f.verification.sent, f.verification.filled, f.verification.pending, f.verification.pct], [2, 1, 1, 50]);
  assert.equal(f.reviews.average, 3.5);
  assert.deepEqual(f.reviews.byMember, [{ member: 'Staff A', count: 1, comments: ['Late arrival'] }]);
  assert.deepEqual([f.photos.due, f.photos.received, f.photos.pending], [3, 1, 2]);
  assert.deepEqual(f.photos.reasons, [{ label: 'No reason yet', count: 1 }, { label: 'Travelling', count: 1 }]);
  assert.deepEqual([f.outsource.whole, f.outsource.partial], [1, 1]);
  assert.equal(f.shoots.count, 1);
  assert.deepEqual([f.leave.applied, f.leave.sanctioned, f.leave.rejected], [2, 1, 1]);
  assert.deepEqual([f.changes.cancelled, f.changes.postponed], [1, 1]);
  assert.equal(f.staff.moreNeeded, 3, 'open requests only');
  assert.equal(f.staff.allocatedUpTo, '2026-12-20');
  assert.equal(f.kpis.trialsCompleted, 2);
});

test('weekly form: counts from the registers, Auto totals; the build rules stop the hand-in; counts are never typed', () => {
  const rows = sampleRows();
  for (const list of Object.values(rows)) for (const r of list) r.day = r.cells.date ?? r.cells.trialDate ?? r.cells.sentOn ?? r.cells.workDate ?? r.cells.appliedOn ?? r.cells.changedOn ?? r.cells.raisedOn ?? '';
  const week = resolvePeriod({ period: 'week', week: '2026-11-23' }, TODAY);
  const f = reportFigures({ rows, period: week, today: TODAY });
  const records = weekCounts(f);
  const e = effectiveCounts(records);
  assert.equal(e.clientsTotal, records.newClients + records.followUpClients + records.supportClients);
  assert.equal(e.formsPending, records.formsSent - records.formsFilled);
  assert.equal(countProblems(effectiveCounts({ ...records, formsFilled: 9 })), 'Forms filled is more than forms sent.');
  const missing = missingForSubmit({ rows, period: week, typed: {}, effective: e });
  assert.equal(missing.length, 4, missing.join(' | '));
  assert.match(missing.join(' '), /unfilled forms \(C4\)/);
  assert.match(missing.join(' '), /1 or 2 star review needs a team member and action \(C6\)/);
  assert.match(missing.join(' '), /Partial outsource work needs the part given/);
  assert.match(missing.join(' '), /brides who have not sent photos \(B7\)/);
  // the typed reasons cover the forms and the photos
  assert.equal(missingForSubmit({ rows, period: week, typed: { notes: { formsPendingReason: 'Awaiting reply', photosPendingDetails: 'Travelling' } }, effective: e }).length, 2);
  // a number typed over a count (an older app) is dropped — the count is the rows'
  assert.deepEqual(cleanWeekInput({ overrides: { newClients: '3', nope: -1 }, notes: { remarks: ' ok ' } }).typed, { notes: { remarks: 'ok' } });
  // the numbers typed before stay as history beside the rows' counts
  assert.deepEqual(legacyTyped({ newClients: 9, formsSent: null }, records), [{ key: 'newClients', label: 'New clients', typed: 9, records: records.newClients }]);
});

test('every count is split: from the ERP and added by hand; a hand row the ERP also has counts once', () => {
  const week = resolvePeriod({ period: 'week', week: '2026-11-23' }, TODAY);
  const auto = (cells, extra = {}) => ({ id: '', refId: `r${Math.random()}`, auto: true, cells, day: cells.date ?? cells.sentOn ?? cells.workDate ?? '', ...extra });
  const hand = (cells, extra = {}) => ({ id: `h${Math.random()}`, refId: '', auto: false, cells, day: cells.date ?? cells.sentOn ?? cells.workDate ?? '', addedBy: 'Anu', ...extra });
  const rows = {
    support: [
      auto({ date: '2026-11-23', client: 'Diya', type: 'New enquiry' }, { clientKey: 'p:1' }),
      auto({ date: '2026-11-24', client: 'Fida', type: 'Follow-up' }, { clientKey: 'p:2' }),
      hand({ date: '2026-11-25', client: 'Gopika', type: 'New enquiry' }),
      hand({ date: '2026-11-25', client: 'Hana', type: 'Follow-up' }, { addedBy: 'Sneha' }),
      // the ERP has her on the same day: not counted again
      hand({ date: '2026-11-23', client: 'Diya', type: 'New enquiry' }, { dupOf: 'x' }),
    ],
    verification: [hand({ client: 'C1', sentOn: '2026-11-24', filled: true })],
    reviews: [auto({ date: '2026-11-24', client: 'R1', stars: 5 }), hand({ date: '2026-11-26', client: 'R2', stars: 4 })],
  };
  const f = reportFigures({ rows, period: week, today: TODAY });
  assert.equal(f.clients.total, 4, 'the duplicate is not counted');
  assert.deepEqual(f.sources.newClients, { erp: 1, hand: 1 });
  assert.deepEqual(f.sources.followUpClients, { erp: 1, hand: 1 });
  assert.deepEqual(f.sources.clientsTotal, { erp: 2, hand: 2 });
  assert.deepEqual(f.sources.formsSent, { erp: 0, hand: 1 });
  assert.deepEqual(f.sources.reviewsReceived, { erp: 1, hand: 1 });
  assert.deepEqual(f.sources.bookedTotal, { erp: 0, hand: 0 });
  // every count's two parts add up to it
  for (const [k, v] of Object.entries(f.sources)) assert.equal(v.erp + v.hand, effectiveCounts(weekCounts(f))[k], k);
  assert.equal(f.byHand.total, 4, 'the duplicate is not one of the rows added by hand that count');
  assert.deepEqual(f.byHand.people, ['Anu', 'Sneha']);
  assert.deepEqual(f.byHand.registers.map((r) => [r.key, r.count]), [['support', 2], ['reviews', 1], ['verification', 1]]);
});

test("a Nizan work added by hand (never in this ERP): one row is one count, completed or booked; Team N's works come from Bookings", () => {
  const add = (cells) => cleanCells('bookings', cells);
  const done = add({ bride: 'No name 1 · week of 23 Nov 2026', owner: 'nizan', workDate: '2026-11-25', workStatus: 'anything' });
  assert.deepEqual(done.cells, { workDate: '2026-11-25', bride: 'No name 1 · week of 23 Nov 2026', owner: 'Nizan', bookedOn: '', startMsgOn: '', workStatus: 'Completed' });
  const booked = add({ bride: 'No name 2 · week of 23 Nov 2026', owner: 'Nizan', bookedOn: '2026-11-26' });
  assert.equal(booked.cells.workStatus, 'Booked');
  assert.match(add({ bride: 'X', owner: 'Team N', workDate: '2026-11-25' }).error, /Only a Nizan work/);
  assert.match(add({ bride: 'X' }).error, /Bookings come from the ERP/);
  assert.match(add({ owner: 'Nizan', workDate: '2026-11-25' }).error, /Bride is needed/);
  assert.match(add({ bride: 'X', owner: 'Nizan' }).error, /the day it was booked/);
  assert.match(add({ bride: 'X', owner: 'Nizan', workDate: '2026-11-25', bookedOn: '2026-11-24' }).error, /One row is one count/);
  assert.match(add({ bride: 'X', owner: 'Nizan', workDate: '2026-11-25', startMsgOn: '2026-11-24' }).error, /One row is one count/);
  // changing one: the same rules, on the whole row
  assert.match(cleanCells('bookings', { owner: 'Team N' }, { existing: done.cells }).error, /Only a Nizan work/);
  assert.equal(cleanCells('bookings', { workDate: '2026-11-24' }, { existing: done.cells }).cells.workDate, '2026-11-24');
  // the day it belongs to
  assert.equal(rowDay('bookings', done.cells), '2026-11-25');
  assert.equal(rowDay('bookings', booked.cells), '2026-11-26');
  // counted: each in its own box, beside the ERP's
  const week = resolvePeriod({ period: 'week', week: '2026-11-23' }, TODAY);
  const auto = [{ refId: 'b1', cells: { workDate: '2026-11-24', bride: 'Meera', owner: 'Nizan', bookedOn: '2026-11-02', startMsgOn: '', workStatus: 'Completed' } }];
  const typed = [done.cells, booked.cells].map((cells, i) => ({ _id: `h${i}`, cells, createdByName: 'Asha', reason: 'Nizan work, not in this ERP' }));
  const f = reportFigures({ rows: { bookings: mergeRows('bookings', auto, [], typed) }, period: week, today: TODAY });
  assert.deepEqual(f.works.completed, { nizan: 2, team: 0, total: 2 });
  assert.deepEqual(f.works.booked, { nizan: 1, team: 0, total: 1 });
  assert.deepEqual(f.works.startingMessages, { nizan: 0, team: 0, total: 0 });
  assert.deepEqual([f.sources.completedNizan, f.sources.bookedNizan, f.sources.completedTotal], [{ erp: 1, hand: 1 }, { erp: 0, hand: 1 }, { erp: 1, hand: 1 }]);
  assert.deepEqual(f.byHand.registers.map((r) => [r.key, r.count, r.people]), [['bookings', 2, ['Asha']]]);
});

test('starting messages typed as a number: one row is one message, Nizan or Team N, and it counts nowhere else', () => {
  const add = (cells) => cleanCells('bookings', cells);
  const nizan = add({ bride: 'No name 1 · week of 23 Nov 2026', owner: 'Nizan', startMsgOn: '2026-11-25' });
  assert.deepEqual(nizan.cells, { workDate: '', bookedOn: '', startMsgOn: '2026-11-25', bride: 'No name 1 · week of 23 Nov 2026', owner: 'Nizan', workStatus: 'Message sent' });
  const team = add({ bride: 'No name 2 · week of 23 Nov 2026', owner: 'team n', startMsgOn: '2026-11-26' });
  assert.equal(team.cells.owner, 'Team N');
  assert.match(add({ bride: 'X', startMsgOn: '2026-11-25' }).error, /Nizan or Team N/);
  assert.match(add({ owner: 'Team N', startMsgOn: '2026-11-25' }).error, /Bride is needed/);
  // a Team N work cannot come in beside a message
  assert.match(add({ bride: 'X', owner: 'Team N', startMsgOn: '2026-11-25', workDate: '2026-11-25' }).error, /Bookings come from the ERP/);
  assert.match(cleanCells('bookings', { bookedOn: '2026-11-25' }, { existing: team.cells }).error, /Bookings come from the ERP/);
  assert.equal(rowDay('bookings', team.cells), '2026-11-26');
  const week = resolvePeriod({ period: 'week', week: '2026-11-23' }, TODAY);
  const auto = [{ refId: 'b1', cells: { workDate: '2026-12-24', bride: 'Meera', owner: 'Team N', bookedOn: '2026-11-02', startMsgOn: '2026-11-24', workStatus: 'Booked' } }];
  const typed = [nizan.cells, team.cells].map((cells, i) => ({ _id: `h${i}`, cells, createdByName: 'Asha', reason: 'Starting messages, typed as a number' }));
  const f = reportFigures({ rows: { bookings: mergeRows('bookings', auto, [], typed) }, period: week, today: TODAY });
  assert.deepEqual(f.works.startingMessages, { nizan: 1, team: 2, total: 3 });
  assert.deepEqual([f.works.completed.total, f.works.booked.total], [0, 0]);
  assert.deepEqual([f.sources.sentNizan, f.sources.sentTeam, f.sources.sentTotal], [{ erp: 0, hand: 1 }, { erp: 1, hand: 1 }, { erp: 1, hand: 2 }]);
});

test('mergeRows: a hand row the ERP also has (same person, same day) is marked; a hand support row takes the ERP\'s client key', () => {
  const auto = [{ refId: 'rv1', cells: { date: '2026-11-24', client: 'Diya  K', stars: 5 } }];
  const typed = [
    { _id: 'h1', cells: { date: '2026-11-24', client: 'diya k', stars: 4 }, createdByName: 'Anu', reason: 'Told on the phone' },
    { _id: 'h2', cells: { date: '2026-11-25', client: 'Diya K', stars: 4 }, createdByName: 'Anu' },
  ];
  const rows = mergeRows('reviews', auto, [], typed);
  const h1 = rows.find((r) => r.id === 'h1');
  assert.deepEqual([h1.dupOf, h1.addedBy, h1.reason], ['rv1', 'Anu', 'Told on the phone']);
  assert.equal(rows.find((r) => r.id === 'h2').dupOf, '', 'another day is another review');
  const support = mergeRows('support', [{ refId: '2026-11-23|p:9', clientKey: 'p:9', cells: { date: '2026-11-23', client: 'Diya', type: 'Follow-up' } }], [], [
    { _id: 's1', cells: { date: '2026-11-26', client: 'DIYA', type: 'New enquiry' } },
  ]);
  assert.equal(support.find((r) => r.id === 's1').clientKey, 'p:9', 'the same client counts once in the period');
  assert.equal(dupKeyOf('verification', { client: 'A', sentOn: '2026-11-24' }), '', 'the ERP has no forms to match');
  assert.equal(dupKeyOf('photos', { bride: ' Zara ', workDate: '2026-11-21' }), 'zara|2026-11-21');
});

test('the plain line: approved by whom and when, handed in, a draft; a month counts its weeks', () => {
  const wk = resolvePeriod({ period: 'week', week: '2026-12-14' }, TODAY);
  assert.deepEqual(reportStatus(wk, [{ status: 'approved', reviewedBy: 'Meera', approvedAt: new Date('2026-12-22T05:00:00Z') }]), {
    level: 'approved',
    line: 'Approved by Meera on 22 Dec 2026',
    approved: 1,
    waiting: 0,
    draft: 0,
  });
  assert.match(reportStatus(wk, [{ status: 'submitted', preparedBy: 'Anu', submittedAt: new Date('2026-12-21T05:00:00Z') }]).line, /^Handed in by Anu on 21 Dec 2026 — waiting/);
  assert.equal(reportStatus(wk, [{ status: 'draft' }]).line, 'Draft — not handed in or checked yet');
  const m = reportStatus(resolvePeriod({ period: 'month', month: '2026-11' }, TODAY), [{ status: 'approved' }, { status: 'approved' }, { status: 'submitted' }, { status: 'draft' }, { status: 'draft' }]);
  assert.deepEqual([m.level, m.line], ['draft', '2 of 5 weeks approved · 1 waiting for approval · 2 still draft']);
  // a week not over yet is not "still draft": it cannot be handed in before its Monday
  const dec = resolvePeriod({ period: 'month', month: '2026-12' }, TODAY);
  const decWeeks = ['2026-11-30', '2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28'].map((monday, i) => ({ monday, status: i === 0 ? 'approved' : 'draft' }));
  assert.deepEqual([reportStatus(dec, decWeeks, '2026-12-16').level, reportStatus(dec, decWeeks, '2026-12-16').line], ['draft', '1 of 2 weeks approved · 1 still draft · 3 not over yet']);
  assert.equal(reportStatus(dec, decWeeks.slice(0, 1), '2026-12-16').level, 'approved');
  assert.equal(reportStatus(dec, decWeeks.slice(3), '2026-12-16').line, 'No week has ended yet');
  assert.equal(reportStatus(wk, [{ monday: '2026-12-14', status: 'draft' }], '2026-12-20').line, 'Draft — the week is not over yet', 'Sunday: still running');
  assert.equal(reportStatus(wk, [{ monday: '2026-12-14', status: 'draft' }], '2026-12-21').line, 'Draft — not handed in or checked yet');
  assert.match(reportStatus(wk, [{ monday: '2026-12-14', status: 'submitted', preparedBy: 'Anu' }], '2026-12-20').line, /^Handed in by Anu/, 'handed in early is still handed in');
  assert.deepEqual(changedSince({ reviewsReceived: 4, newClients: 2 }, { reviewsReceived: 5, newClients: 2 }), [{ key: 'reviewsReceived', label: 'Reviews received', was: 4, now: 5 }]);
});

test('allocatedUpTo: the day before the first work with nobody on it', () => {
  assert.deepEqual(allocatedUpTo([{ day: '2026-12-15', staffed: true }, { day: '2026-12-20', staffed: true }, { day: '2026-12-21', staffed: false }, { day: '2026-12-25', staffed: true }], TODAY), {
    upTo: '2026-12-20',
    daysAhead: 6,
    gapDay: '2026-12-21',
    gapWorks: 1,
  });
  assert.equal(allocatedUpTo([{ day: '2026-12-30', staffed: true }], TODAY).upTo, '2026-12-30');
  assert.equal(allocatedUpTo([], TODAY).upTo, TODAY);
  assert.equal(allocatedUpTo([{ day: '2026-12-14', staffed: false }], TODAY).upTo, TODAY);
});
