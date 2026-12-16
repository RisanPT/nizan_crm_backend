// Leave roles (CRM report "Other points" item 4, confirmed by the owner 2026-12-14): artists apply for and see their own leave; ONLY HR
// decides it (and the admin owner login). A department head, a manager or a reporting manager named in an old chain cannot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isLeaveDeskUser, LEAVE_DESK_ROLES } from '../utils/leaveDesk.js';
import { canActOnApproval } from '../services/approvals.js';

const id = (n) => `64b0000000000000000000${String(n).padStart(2, '0')}`;
const user = (role, n, extra = {}) => ({ _id: id(n), role, employeeId: id(50 + n), ...extra });
const leaveApproval = (step, requesterEmp = id(99)) => ({
  status: 'pending',
  module: 'leave',
  refModel: 'LeaveRequest',
  currentLevel: 0,
  chain: [step],
  requesterEmployeeId: requesterEmp,
  subjectEmployeeId: requesterEmp,
});
const act = (a, u) => canActOnApproval(a, u, { leaveDesk: isLeaveDeskUser(u) });

test('the leave desk is HR and admin, nobody else', () => {
  assert.deepEqual(LEAVE_DESK_ROLES, ['admin', 'hr']);
  assert.equal(isLeaveDeskUser(user('hr', 1)), true);
  assert.equal(isLeaveDeskUser(user(' HR ', 1)), true, 'role spelling is forgiven');
  assert.equal(isLeaveDeskUser(user('admin', 2)), true);
  for (const role of ['manager', 'crm', 'crm_manager', 'artist', 'artist_head', 'employee', 'accounts', '']) {
    assert.equal(isLeaveDeskUser(user(role, 3)), false, role || '(no role)');
  }
  assert.equal(isLeaveDeskUser(user('employee', 4, { isDepartmentHead: true })), false, 'a department head is not on the desk');
});

test('HR decides a leave straight away — no department head step first', () => {
  const a = leaveApproval({ label: 'HR', approverRole: 'admin' });
  assert.equal(act(a, user('hr', 1)), true);
  assert.equal(act(a, user('admin', 2)), true);
});

test('a department head, a manager or the artist herself cannot decide it', () => {
  const head = user('employee', 4, { isDepartmentHead: true });
  const a = leaveApproval({ label: 'HR', approverRole: 'admin' });
  assert.equal(act(a, head), false);
  assert.equal(act(a, user('manager', 5)), false);
  assert.equal(act(a, user('artist', 6)), false);
  // an older leave approval whose chain still names her reporting manager / department head
  const old = leaveApproval({ label: 'Reporting manager', approverUserId: head._id });
  assert.equal(act(old, head), false);
  assert.equal(act(old, user('hr', 1)), true);
});

test('HR never decides her own leave; the admin owner login may', () => {
  const hr = user('hr', 1);
  assert.equal(act(leaveApproval({ label: 'HR', approverRole: 'admin' }, hr.employeeId), hr), false);
  const admin = user('admin', 2);
  assert.equal(act(leaveApproval({ label: 'HR', approverRole: 'admin' }, admin.employeeId), admin), true);
});
