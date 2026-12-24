import test from 'node:test';
import assert from 'node:assert/strict';
import { isCameraRole, cameramanKey, cameramenOf, cameramanPeople, pickCameramen, MAX_CAMERAMEN } from '../utils/cameramen.js';
import { foodLimitChecks } from '../utils/foodLimits.js';

const RULES = [
  { meal: 'lunch', amountPerHead: 250, active: true },
  { meal: 'full_day', amountPerHead: 780, active: true },
];

test('camera roles: videographers, photographers, cameramen; not the editing head', () => {
  for (const r of ['Editor cum Videographer', 'Videographer and Photographer', 'Cameraman', 'Cinematographer', 'DOP']) assert.equal(isCameraRole(r), true, r);
  for (const r of ['Video Editing Head', 'Marketing Manager', 'Marketing Intern', '', null]) assert.equal(isCameraRole(r), false, String(r));
});

test('a cameraman is keyed by his Employee id when HR has him, else by his Marketing member id', () => {
  assert.equal(cameramanKey({ memberId: 'm1', employeeId: 'e1' }), 'e1');
  assert.equal(cameramanKey({ memberId: 'm1', employeeId: null }), 'm:m1');
  assert.equal(cameramanKey({}), '');
  assert.deepEqual(cameramenOf({ cameramen: [{ memberId: 'm1' }, {}] }).length, 1);
  assert.deepEqual(cameramenOf({}), []);
});

test('cameramanPeople: each once, named, marked', () => {
  const people = cameramanPeople([{ memberId: 'm1', name: 'Shahada' }, { memberId: 'm1', name: 'Shahada' }, { memberId: 'm2', employeeId: 'e2', name: '' }]);
  assert.deepEqual(people.map((p) => [p.id, p.name, p.cameraman]), [['m:m1', 'Shahada', true], ['e2', 'Cameraman', true]]);
});

test('pickCameramen: only from the list, only on food, at most a few', () => {
  const list = [{ memberId: 'm1', employeeId: 'e1', name: 'Faies' }, { memberId: 'm2', employeeId: null, name: 'Shahada' }];
  assert.deepEqual(pickCameramen(['m2', 'm1', 'm2'], list, 'food'), {
    cameramen: [{ memberId: 'm2', employeeId: null, name: 'Shahada' }, { memberId: 'm1', employeeId: 'e1', name: 'Faies' }],
  });
  assert.deepEqual(pickCameramen(['m1'], list, 'fuel'), { cameramen: [] });
  assert.deepEqual(pickCameramen([], list, 'food'), { cameramen: [] });
  assert.ok(pickCameramen(['nobody'], list, 'food').error);
  assert.ok(pickCameramen(Array.from({ length: MAX_CAMERAMEN + 1 }, (_, i) => `x${i}`), list, 'food').error);
});

test('a cameraman on the bill is a head: 3 artists + him → lunch limit 4 × ₹250, his own day share, team of 4', () => {
  const people = [
    { id: 'a1', name: 'Anu', lead: true },
    { id: 'a2', name: 'Bini', lead: false },
    { id: 'a3', name: 'Chinnu', lead: false },
  ];
  const lunch = { expenseId: 'x1', employeeId: 'a1', name: 'Anu', dayKey: '2026-12-20', meals: ['lunch'], amount: 950, total: 950, workDayKey: 'w|2026-12-20' };
  const day = (extra) => ({ key: 'w|2026-12-20', workId: 'w', dayKey: '2026-12-20', serviceStart: null, people: [...people, ...extra] });

  // without him: 3 × 250 = 750 → ₹200 over
  const without = foodLimitChecks({ rules: RULES, workDays: [day([])], lines: [lunch] });
  assert.equal(without.entries.get('x1').meal.over, 200);

  // with him: 4 × 250 = 1000 → within; each of the 4 carries ₹237.50; the team-day limit is 4 × 780
  const crew = cameramanPeople([{ memberId: 'm1', name: 'Shahada' }]);
  const withHim = foodLimitChecks({ rules: RULES, workDays: [day(crew)], lines: [lunch] });
  const e = withHim.entries.get('x1');
  assert.equal(e.meal.heads, 4);
  assert.equal(e.meal.status, 'within');
  assert.equal(e.teamDay.heads, 4);
  assert.equal(e.teamDay.limit, 3120);
  const him = withHim.personDays.find((p) => p.employeeId === 'm:m1');
  assert.equal(him.share, 237.5);
  assert.equal(him.limit, 780);
  assert.equal(him.name, 'Shahada');
});
