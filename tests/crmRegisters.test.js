import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bookingRows,
  changeRows,
  cleanCells,
  mergeRows,
  outsourceRows,
  photoRows,
  reviewRows,
  supportRows,
  trialRows,
  workStatusOf,
} from '../utils/crmRegisters.js';
import {
  allocatedUpTo,
  cleanWeekInput,
  countProblems,
  effectiveCounts,
  isoWeekOf,
  missingForSubmit,
  reportFigures,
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

test('weekly form: counts from the registers, typed over, Auto totals; the build rules stop the hand-in', () => {
  const rows = sampleRows();
  for (const list of Object.values(rows)) for (const r of list) r.day = r.cells.date ?? r.cells.trialDate ?? r.cells.sentOn ?? r.cells.workDate ?? r.cells.appliedOn ?? r.cells.changedOn ?? r.cells.raisedOn ?? '';
  const week = resolvePeriod({ period: 'week', week: '2026-11-23' }, TODAY);
  const f = reportFigures({ rows, period: week, today: TODAY });
  const records = weekCounts(f);
  const e = effectiveCounts(records, { newClients: 4, formsFilled: null });
  assert.equal(e.clientsTotal, 4 + records.followUpClients + records.supportClients);
  assert.equal(e.formsPending, records.formsSent - records.formsFilled);
  assert.equal(countProblems(effectiveCounts(records, { formsFilled: 9 })), 'Forms filled is more than forms sent.');
  const missing = missingForSubmit({ rows, period: week, typed: {}, effective: e });
  assert.equal(missing.length, 4, missing.join(' | '));
  assert.match(missing.join(' '), /unfilled forms \(C4\)/);
  assert.match(missing.join(' '), /1 or 2 star review needs a team member and action \(C6\)/);
  assert.match(missing.join(' '), /Partial outsource work needs the part given/);
  assert.match(missing.join(' '), /brides who have not sent photos \(B7\)/);
  // the typed reasons cover the forms and the photos
  assert.equal(missingForSubmit({ rows, period: week, typed: { notes: { formsPendingReason: 'Awaiting reply', photosPendingDetails: 'Travelling' } }, effective: e }).length, 2);
  assert.ok(cleanWeekInput({ overrides: { nope: 1 } }).error);
  assert.ok(cleanWeekInput({ overrides: { newClients: -1 } }).error);
  assert.deepEqual(cleanWeekInput({ overrides: { newClients: '3', formsSent: null }, notes: { remarks: ' ok ' } }).typed, { overrides: { newClients: 3, formsSent: null }, notes: { remarks: 'ok' } });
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
