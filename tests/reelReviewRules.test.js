// The reel review panel's rules (utils/reelReviewRules.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  avg, blindLookTags, checkHandPicked, cleanPanelReview, cleanSettings, departmentOf, editRefusal, isActiveStaff, linkParts, monthOf, onPanel,
  OWN_WORK_MESSAGE, ownReelRefusal, pausedNow, personStars, pickable, pickReviewers, playRefusal, reelParts, reviewCredits, sameFile,
  senderRefusal, sendOutcome, settingsOf, shuffled, workTeamIds,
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

test('active staff: an active, permanent login whose record is not inactive or gone — never a temporary (outsourced driver) login', () => {
  assert.equal(isActiveStaff({ active: true }, null), true);
  assert.equal(isActiveStaff({ active: false }, null), false);
  assert.equal(isActiveStaff({ active: true, accessExpiresAt: new Date(now.getTime() - 1) }, null), false, 'a temporary login that ended');
  assert.equal(isActiveStaff({ active: true, accessExpiresAt: new Date(Date.now() + 1e9) }, null), false, 'a temporary login, even before it ends (2026-12-17)');
  assert.equal(isActiveStaff({ active: true, accessExpiresAt: null }, null), true, 'a permanent login');
  assert.equal(isActiveStaff({ active: true }, { status: 'inactive' }), false);
  assert.equal(isActiveStaff({ active: true }, { employmentStatus: 'exited' }), false);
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

// ── 2026-12-17: the review panel audit (blind, same-work reviewers, rounds, edits) ──

test('the Creative Director, admin and management (who manage the gallery) are never on the panel — in either mode, even added', () => {
  const cdP = { ...person('cd', 'artist'), managesGallery: true };
  for (const s of [settingsOf({ mode: 'everyone' }), settingsOf({ mode: 'chosen', departments: ['artist'], people: ['cd'] })]) {
    assert.equal(onPanel(cdP, s), false, s.mode);
    assert.equal(onPanel(person('a', 'artist'), s), true, `${s.mode}: anyone else of the department`);
    assert.deepEqual(pickReviewers({ pool: [cdP], settings: s, n: 3, random: () => 0 }), [], `${s.mode}: never picked`);
  }
  const r = checkHandPicked({ ids: ['cd'], pool: [cdP], settings: settingsOf({ mode: 'everyone' }), now });
  assert.deepEqual(r.refused.map((x) => x.why), ['sees who did each reel (manages the gallery)']);
});

test('the work day\'s team: that day\'s artists and the booking\'s drivers — the whole booking when the day is not known', () => {
  const booking = {
    selectedDates: ['2026-12-10', '2026-12-12'],
    driverId: 'drv1',
    assignedStaff: [{ employeeId: 'drv2', roleType: 'driver', artistName: 'D2' }],
    bookingItems: [
      { service: 'Engagement', selectedDates: ['2026-12-10'], assignedStaff: [{ employeeId: 'a1', roleType: 'lead', artistName: 'A1' }, { employeeId: 'h1', roleType: 'assistant', artistName: 'H1' }] },
      { service: 'Wedding', selectedDates: ['2026-12-12'], assignedStaff: [{ employeeId: 'a2', roleType: 'lead', artistName: 'A2' }, { employeeId: 'drv3', roleType: 'driver', artistName: 'D3' }] },
    ],
  };
  assert.deepEqual([...workTeamIds(booking, '2026-12-10')].sort(), ['a1', 'drv1', 'drv2', 'drv3', 'h1'], 'the engagement day: not the wedding\'s artist');
  assert.deepEqual([...workTeamIds(booking, '2026-12-12')].sort(), ['a2', 'drv1', 'drv2', 'drv3']);
  assert.deepEqual([...workTeamIds(booking, '')].sort(), ['a1', 'a2', 'drv1', 'drv2', 'drv3', 'h1'], 'no day: the whole booking');
  assert.deepEqual([...workTeamIds(booking, '2026-12-30')].sort(), ['a1', 'a2', 'drv1', 'drv2', 'drv3', 'h1'], 'not one of its days: the whole booking');
  assert.equal(workTeamIds(null, '2026-12-10').size, 0);
});

test('a "Just my part" video: the hair stylist and the driver of that bride\'s day never review it (only its sender is credited)', () => {
  const s = settingsOf({ mode: 'everyone' });
  const reel = { creditedEmployeeIds: new Set(['eM']), teamEmployeeIds: new Set(['eM', 'eH', 'eD']), addedBy: 'uM' };
  const pool = [person('uH', 'artist', 'eH'), person('uD', 'fleet', 'eD'), person('uS', 'sales', 'eS')];
  assert.equal(ownReelRefusal(pool[0], reel), 'on the work');
  assert.equal(ownReelRefusal(pool[2], reel), '');
  assert.deepEqual(pickReviewers({ pool, settings: s, n: 3, reel, random: () => 0 }).map((p) => p.id), ['uS']);
  const r = checkHandPicked({ ids: ['uH', 'uD', 'uS'], pool, settings: s, reel, now });
  assert.deepEqual(r.ok.map((p) => p.id), ['uS']);
  assert.deepEqual(r.refused.map((x) => x.why), ['worked on this reel\'s day', 'worked on this reel\'s day']);
});

test('sending by hand: never one\'s own reel (credited, or sent in / added by her) — the CD adding a video does not make it hers', () => {
  const item = { artistIds: ['eHead'], credits: [{ employeeId: 'eHead', part: 'makeup' }], addedBy: 'uCD' };
  assert.equal(senderRefusal({ id: 'uHead', employeeId: 'eHead' }, item), OWN_WORK_MESSAGE, 'credited');
  assert.equal(senderRefusal({ id: 'uCD', employeeId: 'eCD', managesGallery: true }, item), '', 'the CD added it: hers to send');
  assert.equal(senderRefusal({ id: 'uX', employeeId: 'eX' }, { ...item, addedBy: 'uX' }), OWN_WORK_MESSAGE, 'a head who added it');
  assert.equal(senderRefusal({ id: 'uA', employeeId: 'eA' }, { ...item, submittedBy: { userId: 'uA' } }), OWN_WORK_MESSAGE, 'she sent it in');
  assert.equal(senderRefusal({ id: 'uO', employeeId: 'eO' }, item), '');
  assert.equal(senderRefusal(null, item), '');
});

test('what a reviewer is told: the looks only (never the district, the place or the month), the month at most', () => {
  assert.deepEqual(blindLookTags(['bridal', 'malappuram', '2026-12', 'main', 'Haldi', 'kozhikode beach', 'bridal']), ['bridal', 'haldi']);
  assert.deepEqual(blindLookTags(undefined), []);
  assert.equal(monthOf('2026-12-13'), '2026-12');
  assert.equal(monthOf(''), '');
});

test('a done review changes only until its due time, for the reel\'s current round and file, while on the panel', () => {
  const due = new Date(now.getTime() + 864e5);
  const task = { status: 'done', round: 2, version: 2, dueAt: due };
  const item = { status: 'published', reviewRound: 2, version: 2 };
  assert.equal(editRefusal({ task, item, now }), null);
  assert.equal(editRefusal({ task, item, onPanelNow: false, now }).status, 403);
  assert.match(editRefusal({ task, item: { ...item, reviewRound: 3 }, now }).message, /sent for review again/);
  assert.equal(editRefusal({ task, item: { ...item, version: 3 }, now }).status, 409, 'a new file');
  assert.match(editRefusal({ task: { ...task, dueAt: new Date(now.getTime() - 1) }, item, now }).message, /time to change/);
  assert.equal(sameFile({ version: null }, { version: 4 }), true, 'one given before the version was kept');
  assert.equal(sameFile({ version: 1 }, {}), true);
});

test('playing her reel: open (the same file), or done and still hers to change — in the gallery and not rejected', () => {
  const item = { status: 'published', reviewRound: 1, version: 1 };
  const open = { status: 'open', round: 1, version: 1, dueAt: new Date(now.getTime() + 864e5) };
  assert.equal(playRefusal({ task: open, item, now }), null);
  assert.equal(playRefusal({ task: open, item: { ...item, status: 'returned' }, now }).status, 409);
  assert.equal(playRefusal({ task: open, item: null, now }).status, 409);
  assert.equal(playRefusal({ task: open, item, hidden: true, now }).status, 409, 'its work rejected');
  assert.equal(playRefusal({ task: open, item: { ...item, version: 2 }, now }).status, 409, 'a new file');
  const done = { ...open, status: 'done' };
  assert.equal(playRefusal({ task: done, item, now }), null);
  assert.equal(playRefusal({ task: done, item, onPanelNow: false, now }).status, 403);
  assert.equal(playRefusal({ task: { ...done, dueAt: new Date(now.getTime() - 1) }, item, now }).status, 409);
  for (const status of ['expired', 'cancelled']) assert.equal(playRefusal({ task: { ...open, status }, item, now }).status, 409, status);
});

test('a review is changed against the credits it was given with — never whoever is credited now', () => {
  const kept = { credits: [{ employeeId: 'anu', part: 'hair' }, { employeeId: 'nih', part: 'makeup' }], parts: [{ part: 'hair', employeeId: 'anu', stars: 2 }], artistIds: ['anu', 'nih'] };
  assert.deepEqual(reviewCredits(kept), [{ employeeId: 'anu', part: 'hair' }, { employeeId: 'nih', part: 'makeup' }]);
  assert.deepEqual(linkParts([{ part: 'hair', stars: 3 }], reviewCredits(kept)), [{ part: 'hair', employeeId: 'anu', stars: 3 }]);
  // an older review (no credits kept): the people of its rated parts, the rest with no part — only its rated parts can be rated again
  const old = { parts: [{ part: 'hair', employeeId: 'anu', stars: 2 }], artistIds: ['anu', 'nih'] };
  assert.deepEqual(reviewCredits(old), [{ employeeId: 'anu', part: 'hair' }, { employeeId: 'nih', part: '' }]);
  assert.deepEqual(reelParts(reviewCredits(old)), ['hair']);
});

test('a send says how many fewer reviewers were found than asked — and why, when nobody', () => {
  assert.deepEqual(sendOutcome({ want: 3, given: 2 }), { ok: true, short: 1 });
  assert.deepEqual(sendOutcome({ want: 3, given: 3 }), { ok: true, short: 0 });
  assert.deepEqual(sendOutcome({ want: 2, given: 1, refused: [{ id: 'x' }], handPicked: true }), { ok: true, short: 0 });
  assert.equal(sendOutcome({ want: 3, given: 0 }).ok, false);
  assert.match(sendOutcome({ want: 3, given: 0 }).reason, /Nobody on the panel/);
  assert.match(sendOutcome({ want: 1, given: 0, refused: [{ id: 'x' }], handPicked: true }).reason, /None of the people chosen/);
});
