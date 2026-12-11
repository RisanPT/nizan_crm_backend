// The reel review panel's rules (utils/reelReviewRules.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  avg, checkHandPicked, cleanPanelReview, cleanSettings, departmentOf, isActiveStaff, linkParts, onPanel, ownReelRefusal, pausedNow, personStars,
  pickable, pickReviewers, reelParts, settingsOf, shuffled,
} from '../utils/reelReviewRules.js';

const now = new Date('2026-12-09T10:00:00Z');
const person = (id, dept, employeeId = `e${id}`) => ({ id, dept, employeeId, name: `P${id}` });
const seq = (...values) => {
  let i = 0;
  return () => values[i++ % values.length];
};

test('a person\'s department: their login\'s, their record\'s, the record\'s name, the role\'s — else what the record says', () => {
  const departments = [
    { _id: 'd1', key: 'sales', name: 'Sales' },
    { _id: 'd2', key: 'hr', name: 'HR' },
    { _id: 'd3', key: 'artist', name: 'Artist' },
  ];
  assert.equal(departmentOf({ user: { departmentId: 'd1', role: 'hr' }, departments }), 'sales', 'the login\'s own');
  assert.equal(departmentOf({ user: { role: 'sales' }, employee: { departmentId: 'd2' }, departments }), 'hr', 'the record\'s');
  assert.equal(departmentOf({ user: { role: 'x' }, employee: { department: 'Artist' }, departments }), 'artist', 'by the record\'s name');
  assert.equal(departmentOf({ user: { role: 'driver' }, employee: { department: '' }, departments }), 'fleet', 'by the role');
  assert.equal(departmentOf({ user: { role: 'odd' }, employee: { department: 'Front Desk' }, departments }), 'front_desk');
  assert.equal(departmentOf({ user: { role: 'odd' }, departments }), 'other');
});

test('active staff: an active login not past its end date, whose record is not inactive or gone', () => {
  assert.equal(isActiveStaff({ active: true }, null, now), true);
  assert.equal(isActiveStaff({ active: false }, null, now), false);
  assert.equal(isActiveStaff({ active: true, accessExpiresAt: new Date(now.getTime() - 1) }, null, now), false, 'a temporary login that ended');
  assert.equal(isActiveStaff({ active: true, accessExpiresAt: new Date(now.getTime() + 1e6) }, null, now), true);
  assert.equal(isActiveStaff({ active: true }, { status: 'inactive' }, now), false);
  assert.equal(isActiveStaff({ active: true }, { employmentStatus: 'exited' }, now), false);
  assert.equal(isActiveStaff(null), false);
});

test('who is on the panel: everyone, or the departments and people chosen — never the left out; the paused are on it, not picked', () => {
  const chosen = settingsOf({ mode: 'chosen', departments: ['Sales'], people: ['u9'], excluded: ['u2'], paused: [{ user: 'u3', until: new Date(now.getTime() + 864e5) }] });
  assert.equal(onPanel(person('u1', 'sales'), chosen), true, 'a whole department added');
  assert.equal(onPanel(person('u2', 'sales'), chosen), false, 'left out wins');
  assert.equal(onPanel(person('u9', 'it'), chosen), true, 'one person added');
  assert.equal(onPanel(person('u4', 'accounts'), chosen), false);
  assert.equal(onPanel(person('u3', 'sales'), chosen), true);
  assert.equal(pausedNow(person('u3', 'sales'), chosen, now), true);
  assert.equal(pickable(person('u3', 'sales'), chosen, now), false);
  assert.equal(pickable(person('u3', 'sales'), chosen, new Date(now.getTime() + 2 * 864e5)), true, 'after the day');
  const everyone = settingsOf({ mode: 'everyone', excluded: ['u2'] });
  for (const d of ['sales', 'accounts', 'fleet', 'artist', 'management']) assert.equal(onPanel(person(`x${d}`, d), everyone), true, d);
  assert.equal(onPanel(person('u2', 'it'), everyone), false);
  const fresh = settingsOf(null);
  assert.deepEqual([fresh.mode, fresh.perReel, fresh.days, fresh.autoSend], ['chosen', 3, 3, true], 'until chosen: nobody');
  assert.equal(onPanel(person('u1', 'sales'), fresh), false);
});

test('nobody reviews a reel they are credited on, or added', () => {
  const reel = { creditedEmployeeIds: new Set(['e1']), addedBy: 'u7' };
  assert.equal(ownReelRefusal(person('u1', 'artist', 'e1'), reel), 'credited');
  assert.equal(ownReelRefusal(person('u7', 'marketing', ''), reel), 'added it');
  assert.equal(ownReelRefusal(person('u5', 'sales', 'e5'), reel), '');
});

test('the picks: at random from the allowed, the least busy first, spread over departments; never the credited, the adder or the asked', () => {
  const s = settingsOf({ mode: 'everyone', excluded: ['x'] });
  const pool = [person('a', 'sales'), person('b', 'sales'), person('c', 'hr'), person('d', 'it', 'eD'), person('x', 'it'), person('u7', 'marketing'), person('c2', 'artist', 'e1')];
  const reel = { creditedEmployeeIds: new Set(['e1']), addedBy: 'u7' };
  const load = new Map([['b', 2]]);
  const picked = pickReviewers({ pool, settings: s, n: 3, reel, already: new Set(['d']), load, random: () => 0 });
  const ids = picked.map((p) => p.id);
  assert.deepEqual([...ids].sort(), ['a', 'b', 'c'], 'never the left out, the adder, the credited or the asked');
  assert.equal(ids[2], 'b', 'the busy one last');
  assert.deepEqual(picked.slice(0, 2).map((p) => p.dept).sort(), ['hr', 'sales'], 'as busy: one per department first');
  // fewer than asked when there are not enough
  assert.equal(pickReviewers({ pool: [person('a', 'sales')], settings: s, n: 3, random: () => 0 }).length, 1);
  // the departments of this send / pickFrom
  assert.deepEqual(pickReviewers({ pool, settings: s, n: 5, reel, departments: ['hr'] }).map((p) => p.id), ['c']);
  const from = settingsOf({ mode: 'everyone', pickFrom: ['sales'] });
  assert.deepEqual(pickReviewers({ pool, settings: from, n: 5, reel, load }).map((p) => p.id), ['a', 'b'], 'the least busy first');
  // random: another source, another order — same people allowed
  const two = pickReviewers({ pool: [person('p', 'sales'), person('q', 'hr')], settings: s, n: 1, random: seq(0.99) });
  const one = pickReviewers({ pool: [person('p', 'sales'), person('q', 'hr')], settings: s, n: 1, random: seq(0) });
  assert.notDeepEqual(two, one, 'random');
});

test('hand-picked reviewers: each checked — on the panel, not paused, not credited, not the adder, not asked already', () => {
  const s = settingsOf({ mode: 'chosen', departments: ['sales'], paused: [{ user: 'p', until: new Date(now.getTime() + 864e5) }] });
  const pool = [person('a', 'sales'), person('p', 'sales'), person('h', 'hr'), person('c', 'sales', 'e1'), person('u7', 'sales'), person('z', 'sales')];
  const r = checkHandPicked({ ids: ['a', 'p', 'h', 'c', 'u7', 'z', 'gone', 'a'], pool, settings: s, reel: { creditedEmployeeIds: new Set(['e1']), addedBy: 'u7' }, already: new Set(['z']), now });
  assert.deepEqual(r.ok.map((p) => p.id), ['a']);
  assert.deepEqual(Object.fromEntries(r.refused.map((x) => [x.id, x.why])), {
    p: 'paused',
    h: 'not one of the reviewers',
    c: 'credited on this reel',
    u7: 'added this reel',
    z: 'already asked about it',
    gone: 'not active staff',
  });
});

test('a review: overall needed; only the parts on the reel, once each, 1–5; a comment kept short', () => {
  const parts = reelParts([{ part: 'hair' }, { part: 'makeup' }, { part: '' }, { part: 'makeup' }]);
  assert.deepEqual(parts, ['makeup', 'hair'], 'in order, the unset left out');
  assert.equal(cleanPanelReview({}, parts).ok, false);
  assert.equal(cleanPanelReview({ overall: 6 }, parts).ok, false);
  assert.equal(cleanPanelReview({ overall: 4, parts: [{ part: 'draping', stars: 4 }] }, parts).message, 'That part is not on this reel.');
  assert.equal(cleanPanelReview({ overall: 4, parts: [{ part: 'hair', stars: 4 }, { part: 'hair', stars: 3 }] }, parts).message, 'Each part once.');
  assert.equal(cleanPanelReview({ overall: 4, parts: [{ part: 'hair', stars: 0 }] }, parts).ok, false);
  assert.equal(cleanPanelReview({ overall: 4, comment: 'x'.repeat(1001) }, parts).ok, false);
  assert.deepEqual(cleanPanelReview({ overall: '4', parts: [{ part: 'Hair', stars: 5 }], comment: '  lovely  ' }, parts), { ok: true, value: { overall: 4, parts: [{ part: 'hair', stars: 5 }], comment: 'lovely' } });
});

test('each part\'s stars go to whoever did it — two on one part both; one on two parts averaged; none: the overall', () => {
  const credits = [{ employeeId: 'a', part: 'makeup' }, { employeeId: 'b', part: 'hair' }, { employeeId: 'c', part: 'hair' }, { employeeId: 'a', part: 'draping' }, { employeeId: 'd', part: '' }];
  const parts = linkParts([{ part: 'makeup', stars: 5 }, { part: 'hair', stars: 3 }, { part: 'draping', stars: 4 }], credits);
  assert.deepEqual(parts.map((p) => `${p.employeeId}:${p.part}:${p.stars}`), ['a:makeup:5', 'b:hair:3', 'c:hair:3', 'a:draping:4']);
  const review = { overall: 2, parts };
  assert.equal(personStars(review, 'a'), 4.5);
  assert.equal(personStars(review, 'b'), 3);
  assert.equal(personStars(review, 'd'), 2, 'part not set: the overall');
  assert.equal(avg([4, 5, null, 0]), 4.5);
  assert.equal(avg([]), null);
});

test('the settings the Creative Director sends: checked one by one; only what was sent', () => {
  const keys = ['sales', 'hr', 'artist'];
  assert.deepEqual(cleanSettings({ mode: 'everyone' }, keys), { ok: true, value: { mode: 'everyone' } });
  assert.equal(cleanSettings({ mode: 'all' }, keys).ok, false);
  assert.deepEqual(cleanSettings({ departments: ['Sales', 'hr', 'sales'], pickFrom: [] }, keys).value, { departments: ['sales', 'hr'], pickFrom: [] });
  assert.match(cleanSettings({ departments: ['sales', 'moon'] }, keys).message, /moon/);
  assert.equal(cleanSettings({ perReel: 0 }, keys).ok, false);
  assert.equal(cleanSettings({ perReel: 8 }, keys).ok, false);
  assert.equal(cleanSettings({ days: 15 }, keys).ok, false);
  assert.equal(cleanSettings({ autoSend: 'yes' }, keys).ok, false);
  assert.deepEqual(cleanSettings({ perReel: 5, days: 7, autoSend: false }, keys).value, { perReel: 5, days: 7, autoSend: false });
  assert.deepEqual(shuffled([1, 2, 3], () => 0), [2, 3, 1]);
});
