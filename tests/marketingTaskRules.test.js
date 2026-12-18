import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PLAN_FIELDS, changedFields, jobLockedFields, mayDeleteTask, mayPlanTask } from '../utils/marketingTaskRules.js';

const U = 'aaaaaaaaaaaaaaaaaaaaaaaa'; // the asking login
const M = 'bbbbbbbbbbbbbbbbbbbbbbbb'; // their team member
const OTHER = 'cccccccccccccccccccccccc';

test('the giver plans: a member changes title, brief, due date or priority only on a task they made', () => {
  const given = { createdBy: OTHER, assigneeId: M };
  assert.equal(mayPlanTask({ manager: false, userId: U, task: given }), false);
  assert.equal(mayPlanTask({ manager: false, userId: U, task: { createdBy: U, assigneeId: M } }), true, 'their own task');
  assert.equal(mayPlanTask({ manager: true, userId: U, task: given }), true, 'the manager / Creative Director');
  assert.equal(mayPlanTask({ manager: false, userId: U, task: { createdBy: null } }), false, 'a system-made task');
  assert.ok(['title', 'dueDate', 'priority', 'description'].every((f) => PLAN_FIELDS.includes(f)));
  assert.ok(!PLAN_FIELDS.includes('status') && !PLAN_FIELDS.includes('progress') && !PLAN_FIELDS.includes('attachments'), 'the member moves these');
});

test('changedFields compares what was stored with the cleaned value (ids, dates, nulls)', () => {
  const task = { title: 'Reel', dueDate: '2026-12-20', priority: 'high', projectId: { toString: () => 'p1' }, isDeliverable: false, description: '' };
  assert.deepEqual(changedFields(task, { title: 'Reel', dueDate: '2026-12-20', priority: 'high', projectId: 'p1', isDeliverable: false, description: '' }, PLAN_FIELDS), []);
  assert.deepEqual(changedFields(task, { title: 'Reel', dueDate: '2026-12-28', priority: 'low' }, PLAN_FIELDS), ['dueDate', 'priority']);
  assert.deepEqual(changedFields({ dueDate: null }, { dueDate: null }, ['dueDate']), []);
  assert.deepEqual(changedFields({ dueDate: null }, { dueDate: '2026-12-01' }, ['dueDate']), ['dueDate']);
});

test('a job task follows its work: an edit job locks its due day too, footage does not', () => {
  assert.deepEqual(jobLockedFields(null), []);
  assert.deepEqual(jobLockedFields({ lockDue: true }), ['title', 'status', 'progress', 'assigneeId', 'dueDate']);
  assert.deepEqual(jobLockedFields({ lockDue: false }), ['title', 'status', 'progress', 'assigneeId']);
});

test('deleting: never a job task or a request; the manager; or the maker while the task is still theirs', () => {
  const mine = { createdBy: U, assigneeId: M };
  assert.equal(mayDeleteTask({ manager: false, userId: U, ownId: M, task: mine }), true);
  assert.equal(mayDeleteTask({ manager: false, userId: U, ownId: M, task: { createdBy: U, assigneeId: OTHER } }), false, 'since given to someone else');
  assert.equal(mayDeleteTask({ manager: false, userId: U, ownId: M, task: { createdBy: OTHER, assigneeId: M } }), false, 'given to them by someone');
  assert.equal(mayDeleteTask({ manager: true, userId: U, ownId: '', task: { createdBy: OTHER, assigneeId: OTHER } }), true);
  assert.equal(mayDeleteTask({ manager: true, userId: U, ownId: '', task: mine, job: { kind: 'edit' } }), false, 'a job task, even for the manager');
  assert.equal(mayDeleteTask({ manager: true, userId: U, ownId: '', task: { source: 'request' } }), false);
});
