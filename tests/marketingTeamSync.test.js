import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planTeamSync, shortNameFor } from '../utils/marketingTeamSync.js';

const now = new Date('2026-12-17T06:00:00Z');
const person = (id, name, extra = {}) => ({ id, name, active: true, joinedAt: new Date('2026-12-01T00:00:00Z'), userId: '', ...extra });
const member = (id, name, extra = {}) => ({ id, name, shortName: name.split(' ')[0], userId: null, employeeId: null, source: 'manual', isActive: true, ...extra });

test('someone in HR\'s Marketing department with no member is added — from the day they joined, with their login', () => {
  const plan = planTeamSync({ staff: [person('e1', 'Rizwana K', { userId: 'u1' })], members: [member('m1', 'Shahala')], now });
  assert.deepEqual(plan.create, [{ employeeId: 'e1', userId: 'u1', name: 'Rizwana K', shortName: 'Rizwana', activeFrom: new Date('2026-12-01T00:00:00Z') }]);
  assert.deepEqual([plan.link, plan.retire, plan.revive], [[], [], []]);
});

test('a member found by HR record, then login, then the one exact name: only what is empty is filled in, never changed', () => {
  const members = [member('m1', 'Shahala', { employeeId: 'e1' }), member('m2', 'Muhammed Faies', { userId: 'u2' }), member('m3', '  saeeda ')];
  const staff = [person('e1', 'Shahala', { userId: 'u1' }), person('e2', 'Faies M', { userId: 'u2' }), person('e3', 'Saeeda')];
  const plan = planTeamSync({ staff, members, now });
  assert.deepEqual(plan.create, []);
  assert.deepEqual(plan.link, [
    { memberId: 'm1', set: { userId: 'u1' } },
    { memberId: 'm2', set: { employeeId: 'e2' } },
    { memberId: 'm3', set: { employeeId: 'e3' } },
  ]);
});

test('two members of the same name: not guessed — and not added a third time', () => {
  const plan = planTeamSync({ staff: [person('e1', 'Anu')], members: [member('m1', 'Anu'), member('m2', 'Anu')], now });
  assert.deepEqual([plan.create, plan.link], [[], []]);
});

test('HR has two records of one person (the Timebox import made one): one member, not two', () => {
  const staff = [person('e1', 'Shahada', { userId: 'u1' }), person('e9', 'Shahada')];
  const plan = planTeamSync({ staff, members: [member('m1', 'Shahada', { userId: 'u1' })], now });
  assert.deepEqual(plan.create, []);
  assert.deepEqual(plan.link, [{ memberId: 'm1', set: { employeeId: 'e1' } }]);
});

test('a login already on another member is not given twice', () => {
  // the member with that login is already Shahala's (by her HR record): the newcomer is added, without the login
  const staff = [person('e1', 'Shahala'), person('e5', 'New Person', { userId: 'u1' })];
  const plan = planTeamSync({ staff, members: [member('m1', 'Shahala', { userId: 'u1', employeeId: 'e1' })], now });
  assert.equal(plan.create.length, 1);
  assert.equal(plan.create[0].userId, '');
});

test('left the department (exited, inactive, moved): a member added from HR is taken off; one added by hand never', () => {
  const members = [member('m1', 'Gone One', { employeeId: 'e1', source: 'hr' }), member('m2', 'Hand Added', { employeeId: 'e2' }), member('m3', 'Moved', { employeeId: 'e3', source: 'hr' })];
  const staff = [person('e1', 'Gone One', { active: false, leftAt: new Date('2026-12-10T00:00:00Z') }), person('e2', 'Hand Added', { active: false })];
  const plan = planTeamSync({ staff, members, now });
  assert.deepEqual(plan.retire, [{ memberId: 'm1', at: new Date('2026-12-10T00:00:00Z') }, { memberId: 'm3', at: now }], 'HR\'s last working day, else today');
  assert.deepEqual(plan.create, []);
});

test('back in the department: the member added from HR before comes back', () => {
  const plan = planTeamSync({ staff: [person('e1', 'Back Again')], members: [member('m1', 'Back Again', { employeeId: 'e1', source: 'hr', isActive: false })], now });
  assert.deepEqual([plan.revive, plan.create, plan.retire], [['m1'], [], []]);
});

test('the tab label: the first name, longer when another member has it', () => {
  assert.equal(shortNameFor('Muhammed Ashique B', new Set()), 'Muhammed');
  assert.equal(shortNameFor('Muhammed Ashique B', new Set(['muhammed'])), 'Muhammed Ashique');
  assert.equal(shortNameFor('Anu', new Set(['anu'])), 'Anu');
  const plan = planTeamSync({ staff: [person('e1', 'Muhammed Rafi'), person('e2', 'Muhammed Nihal')], members: [member('m1', 'Muhammed Faies', { shortName: 'Faies' })], now });
  assert.deepEqual(plan.create.map((c) => c.shortName), ['Muhammed', 'Muhammed Nihal']);
});
