// The HR Head dashboard's rules (utils/hrHead.js). Pure: no database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  attendanceToday,
  byDepartment,
  comingUp,
  documentsDue,
  hiringFunnel,
  joinedLeft,
  joinersLeaversTrend,
  joiningSoon,
  lastMonthOf,
  lateOnboardings,
  needsAction,
  onLeaveOn,
  pendingRequests,
  probationDue,
  resolveHrPeriod,
} from '../utils/hrHead.js';

const TODAY = '2026-12-24';
const ist = (day, time = '10:00') => new Date(`${day}T${time}:00+05:30`);

test('period: this month runs to today; a past month is whole; a custom range is cut to today', () => {
  assert.deepEqual(resolveHrPeriod({}, TODAY), { from: '2026-12-01', to: TODAY, month: '2026-12', current: true, custom: false });
  assert.deepEqual(resolveHrPeriod({ month: '2026-11' }, TODAY), { from: '2026-11-01', to: '2026-11-30', month: '2026-11', current: false, custom: false });
  assert.deepEqual(resolveHrPeriod({ month: 'nonsense' }, TODAY).month, '2026-12');
  assert.deepEqual(resolveHrPeriod({ month: '2027-01' }, TODAY), { error: 'future' });
  assert.deepEqual(resolveHrPeriod({ from: '2026-12-10', to: '2027-01-10' }, TODAY), { from: '2026-12-10', to: TODAY, month: '2026-12', current: true, custom: true });
  assert.deepEqual(resolveHrPeriod({ from: '2026-12-25', to: '2026-12-30' }, TODAY), { error: 'future' });
  assert.deepEqual(resolveHrPeriod({ from: '2025-01-01', to: '2026-12-01' }, TODAY), { error: 'long' });
  assert.deepEqual(resolveHrPeriod({ from: '2026-12-10', to: '2026-12-01' }, TODAY), { error: 'days' });
  assert.deepEqual(resolveHrPeriod({ from: '', to: '' }, TODAY), { error: 'days' });
});

test('birthdays and anniversaries in the next 7 days, across the year end, 29 Feb kept on 28 Feb', () => {
  const people = [
    { _id: 'a', name: 'Asha', department: 'HR', dateOfBirth: ist('1995-12-24'), dateOfJoining: ist('2024-12-26') },
    { _id: 'b', name: 'Beena', dateOfBirth: ist('1990-12-30'), dateOfJoining: ist('2026-12-24') }, // joined today: no anniversary
    { _id: 'c', name: 'Chitra', dateOfBirth: ist('1992-12-31'), dateOfJoining: ist('2025-12-31') }, // 31 Dec = 7th day → out
    { _id: 'd', name: 'Divya', dateOfBirth: ist('1993-12-23') }, // yesterday → next year, out
    { _id: 'e', name: 'Esha', dateOfBirth: null },
  ];
  assert.deepEqual(comingUp(people, 'dateOfBirth', TODAY), [
    { id: 'a', name: 'Asha', department: 'HR', day: '2026-12-24', inDays: 0 },
    { id: 'b', name: 'Beena', department: '', day: '2026-12-30', inDays: 6 },
  ]);
  assert.deepEqual(comingUp(people, 'dateOfJoining', TODAY, { years: true }), [
    { id: 'a', name: 'Asha', department: 'HR', day: '2026-12-26', inDays: 2, years: 2 },
  ]);
  // late December: early January birthdays are next year's
  assert.deepEqual(comingUp([{ _id: 'f', name: 'Fathima', dateOfBirth: ist('1991-01-02') }], 'dateOfBirth', '2026-12-28').map((r) => [r.day, r.inDays]), [['2027-01-02', 5]]);
  // 29 Feb in a year without one → 28 Feb
  assert.deepEqual(comingUp([{ _id: 'g', name: 'Gita', dateOfBirth: ist('1996-02-29') }], 'dateOfBirth', '2027-02-25').map((r) => r.day), ['2027-02-28']);
});

test('joined and left in the period are staff only (associates apart), by IST day', () => {
  const emps = [
    { _id: '1', name: 'A', dateOfJoining: ist('2026-12-01', '00:10') },
    { _id: '2', name: 'B', dateOfJoining: ist('2026-11-30', '23:50') },
    { _id: '3', name: 'C', dateOfJoining: ist('2026-12-05'), isAssociate: true },
    { _id: '4', name: 'D', dateOfJoining: ist('2025-01-05'), exitDate: ist('2026-12-20') },
  ];
  const r = joinedLeft(emps, '2026-12-01', TODAY);
  assert.deepEqual(r.joined.map((e) => e.name), ['A']);
  assert.deepEqual(r.left.map((e) => [e.name, e.day]), [['D', '2026-12-20']]);
  const trend = joinersLeaversTrend(emps, '2026-12', 3);
  assert.deepEqual(trend, [
    { month: '2026-10', label: 'Oct 26', joined: 0, left: 0 },
    { month: '2026-11', label: 'Nov 26', joined: 1, left: 0 },
    { month: '2026-12', label: 'Dec 26', joined: 1, left: 1 },
  ]);
});

test('department headcount: active staff, biggest first, blank = Unassigned', () => {
  const emps = [
    { status: 'active', department: 'Makeup' },
    { status: 'active', department: 'Makeup' },
    { status: 'active', department: '' },
    { status: 'inactive', department: 'Sales' },
    { status: 'active', department: 'Makeup', isAssociate: true },
  ];
  assert.deepEqual(byDepartment(emps), [{ department: 'Makeup', count: 2 }, { department: 'Unassigned', count: 1 }]);
});

test('hiring funnel counts the furthest stage each candidate reached; rejected counted apart', () => {
  const c = [
    { appliedOn: ist('2026-12-02'), stage: 'applied' },
    { appliedOn: ist('2026-12-03'), stage: 'rejected', stageHistory: [{ stage: 'screening' }, { stage: 'interview' }, { stage: 'rejected' }] },
    { appliedOn: ist('2026-12-04'), stage: 'hired', stageHistory: [{ stage: 'offer' }] },
    { appliedOn: ist('2026-11-29'), stage: 'hired' }, // before the period
  ];
  assert.deepEqual(hiringFunnel(c, '2026-12-01', TODAY), {
    stages: [
      { stage: 'applied', label: 'Applied', count: 3 },
      { stage: 'screening', label: 'Screening', count: 2 },
      { stage: 'interview', label: 'Interview', count: 2 },
      { stage: 'offer', label: 'Offer', count: 1 },
      { stage: 'hired', label: 'Hired', count: 1 },
    ],
    rejected: 1,
  });
});

test('pending requests: oldest wait, past the time limit from when the live step began, per kind', () => {
  const now = ist(TODAY, '12:00').getTime();
  const rows = [
    { module: 'leave', createdAt: ist('2026-12-20', '12:00'), slaHours: 24, currentLevel: 0, chain: [] }, // 4 days, overdue
    { module: 'leave', createdAt: ist('2026-12-24', '09:00'), slaHours: 24, currentLevel: 0, chain: [] },
    // made 3 days ago, but its second step began 2 hours ago: not overdue
    { module: 'reimbursement', createdAt: ist('2026-12-21', '12:00'), slaHours: 24, currentLevel: 1, chain: [{ decidedAt: ist(TODAY, '10:00') }, {}] },
  ];
  assert.deepEqual(pendingRequests(rows, now), {
    total: 3,
    oldestDays: 4,
    overdue: 1,
    byModule: [
      { module: 'leave', label: 'Leave', count: 2 },
      { module: 'reimbursement', label: 'Expense claims', count: 1 },
    ],
  });
  assert.deepEqual(pendingRequests([], now), { total: 0, oldestDays: null, overdue: 0, byModule: [] });
});

test("today's attendance: checked in, on leave, not checked in (no lateness judged)", () => {
  const leaves = [
    { employeeId: 'b', fromDate: ist('2026-12-23', '00:00'), toDate: ist('2026-12-26', '00:00') },
    { employeeId: 'x', fromDate: ist('2026-12-25', '00:00'), toDate: ist('2026-12-25', '00:00') },
  ];
  assert.deepEqual(onLeaveOn(leaves, TODAY).map((l) => l.employeeId), ['b']);
  const staff = [
    { _id: 'a', name: 'Asha', department: 'HR', timeboxEmployeeId: 1 },
    { _id: 'b', name: 'Beena', department: 'HR', timeboxEmployeeId: 2 },
    { _id: 'c', name: 'Chitra', department: 'Accounts', timeboxEmployeeId: 3 },
  ];
  const rows = [{ employee: { id: 1 }, date: TODAY }];
  assert.deepEqual(attendanceToday(staff, rows, ['b']), {
    expected: 3,
    checkedIn: 1,
    onLeave: 1,
    notCheckedIn: 1,
    notIn: [{ id: 'c', name: 'Chitra', department: 'Accounts' }],
  });
});

test('probation, documents, late onboardings and joinings', () => {
  const emps = [
    { _id: '1', name: 'A', status: 'active', employmentStatus: 'probation', probationEndDate: ist('2026-12-20') },
    { _id: '2', name: 'B', status: 'active', employmentStatus: 'probation', probationEndDate: ist('2027-01-23') }, // day 30 → in
    { _id: '3', name: 'C', status: 'active', employmentStatus: 'probation', probationEndDate: ist('2027-01-24') }, // day 31 → out
    { _id: '4', name: 'D', status: 'active', employmentStatus: 'confirmed', probationEndDate: ist('2026-12-01') },
    { _id: '5', name: 'E', status: 'inactive', employmentStatus: 'probation', probationEndDate: ist('2026-12-01') },
  ];
  const p = probationDue(emps, TODAY);
  assert.equal(p.overdue, 1);
  assert.equal(p.soon, 1);
  assert.deepEqual(p.rows.map((r) => r.name), ['A', 'B']);

  assert.deepEqual(documentsDue([{ expiresOn: ist('2026-12-23') }, { expiresOn: ist(TODAY) }, { expiresOn: ist('2027-02-01') }], TODAY), { expired: 1, soon: 1 });

  const onb = [
    { employeeId: 'e1', employeeName: 'New One', department: 'Sales', joiningDate: ist('2026-12-26'), tasks: [{ done: false, dueDate: ist('2026-12-22') }] },
    { employeeId: 'e2', employeeName: 'New Two', joiningDate: ist('2026-12-31'), tasks: [{ done: true, dueDate: ist('2026-12-01') }] }, // 8th day → out
  ];
  assert.equal(lateOnboardings(onb, TODAY).length, 1);
  assert.deepEqual(joiningSoon(onb, TODAY), [{ id: 'e1', name: 'New One', department: 'Sales', role: '', day: '2026-12-26' }]);
  assert.equal(lastMonthOf(TODAY), '2026-11');
  assert.equal(lastMonthOf('2027-01-03'), '2026-12');
});

test('needs action: only what has something to do, high first, each with its screen', () => {
  const rows = needsAction({
    requestsOverdue: 0,
    leavePending: 5,
    leavePayReview: 0,
    probationOverdue: 1,
    probationSoon: 2,
    docsExpired: 0,
    docsSoon: 3,
    offersWaiting: 1,
    onboardingLate: 0,
    joiningSoon: 2,
    exitsPast: 0,
    exitsOpen: 1,
    payrollMonth: '2026-11',
    payrollMade: 12,
    payrollDrafts: 12,
    evaluationMonth: '2026-11',
    evaluationsMissing: 9,
    grievancesOpen: 2,
  });
  assert.deepEqual(rows.map((r) => [r.key, r.severity, r.label, r.link]), [
    ['probation_overdue', 'high', '1 probation past the end date', '/staff'],
    ['payroll_drafts', 'high', '12 November 2026 salaries not approved', '/hr/salaries'],
    ['leave_pending', 'medium', '5 leave requests waiting', '/hr/leave'],
    ['probation_soon', 'medium', '2 probations end in 30 days', '/staff'],
    ['docs_soon', 'medium', '3 documents expire in 30 days', '/hr/files'],
    ['offers_waiting', 'medium', '1 offer not answered', '/hr/recruitment'],
    ['grievances', 'medium', '2 open grievances', '/hr/grievance'],
    ['joining_soon', 'low', '2 joinings in the next 7 days', '/hr/onboarding'],
    ['exits_open', 'low', '1 exit in progress', '/hr/offboarding'],
    ['evaluations', 'low', '9 evaluations not done for November 2026', '/hr/evaluation'],
  ]);
  // no salaries at all for last month → one "not made yet" row
  const none = needsAction({ payrollMonth: '2026-11', payrollMade: 0, payrollDrafts: 0 });
  assert.deepEqual(none.map((r) => [r.key, r.label]), [['payroll_missing', 'November 2026 salaries not made yet']]);
  assert.deepEqual(needsAction({}), []);
});
